//! deb/rpm installs run sandboxed and can't call apt/dnf. touching /run/warrendns/update
//! starts warrendns-update.service as root (packaging/update.sh) which does the upgrade

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use chrono::{DateTime, Utc};
use parking_lot::Mutex;
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const REPO: &str = "cavefire/WarrenDNS";
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
const CHECK_EVERY: Duration = Duration::from_secs(6 * 3600);
const HELPER: &str = "/usr/lib/warrendns/update.sh";
const HELPER_ENABLED: &str = "/etc/systemd/system/paths.target.wants/warrendns-update.path";
// symlink to /dev/null when masked, that's how updates from the web UI get turned off
const HELPER_UNIT: &str = "/etc/systemd/system/warrendns-update.path";
const PACKAGE_EXE: &str = "/usr/bin/warrendns";
const MAX_DOWNLOAD: usize = 200 << 20;
// RuntimeDirectory of warrendns-update.service, root owned, we can only read it
const HELPER_FAILED: &str = "/run/warrendns-update/failed";

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Method {
    Apt,
    Dnf,
    Binary,
    Docker,
    Manual,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Status {
    pub method: Method,
    pub blocked: Option<String>,
    pub state: State,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct State {
    pub phase: String,
    pub version: Option<String>,
    pub error: Option<String>,
    pub since: Option<DateTime<Utc>>,
}

impl State {
    fn idle() -> State {
        State {
            phase: "idle".into(),
            ..Default::default()
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct Release {
    pub version: String,
    pub url: String,
    pub published_at: Option<String>,
}

#[derive(Clone, Debug, Default, Serialize)]
pub struct Check {
    pub enabled: bool,
    pub latest: Option<Release>,
    pub checked_at: Option<DateTime<Utc>>,
    pub error: Option<String>,
}

pub struct Updater {
    method: Method,
    blocked: Option<String>,
    // grab it at start, once replaced /proc/self/exe says "(deleted)"
    exe: PathBuf,
    runtime_dir: PathBuf,
    state: Mutex<State>,
    check: Mutex<Check>,
    http: reqwest::Client,
}

impl Updater {
    pub fn new(check_enabled: bool) -> Arc<Updater> {
        let exe = std::env::current_exe().unwrap_or_default();
        let runtime_dir = std::env::var_os("RUNTIME_DIRECTORY")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("/run/warrendns"));
        let (method, blocked) = detect(&exe, &runtime_dir);
        match &blocked {
            None => tracing::info!("updates: {method:?}, can update itself"),
            Some(why) => tracing::info!("updates: {method:?}, {why}"),
        }
        Arc::new(Updater {
            method,
            blocked,
            exe,
            runtime_dir,
            state: Mutex::new(State::idle()),
            check: Mutex::new(Check {
                enabled: check_enabled,
                ..Default::default()
            }),
            http: reqwest::Client::builder()
                .tls_backend_preconfigured(crate::dns::upstream::tls_client_config(&[
                    b"h2",
                    b"http/1.1",
                ]))
                .timeout(Duration::from_secs(300))
                .user_agent(concat!("warrendns/", env!("CARGO_PKG_VERSION")))
                .build()
                .expect("http client"),
        })
    }

    pub fn status(&self) -> Status {
        Status {
            method: self.method,
            blocked: self.blocked.clone(),
            state: self.state.lock().clone(),
        }
    }

    pub fn check(&self) -> Check {
        self.check.lock().clone()
    }

    pub async fn check_loop(self: Arc<Self>) {
        if !self.check.lock().enabled {
            return;
        }
        tokio::time::sleep(Duration::from_secs(20)).await;
        loop {
            self.check_now().await;
            tokio::time::sleep(CHECK_EVERY).await;
        }
    }

    pub async fn check_now(&self) -> Check {
        let res = self.fetch_latest().await;
        let mut c = self.check.lock();
        c.checked_at = Some(Utc::now());
        match res {
            Ok(latest) => {
                if let Some(r) = latest.as_ref().filter(|r| newer(&r.version)) {
                    tracing::info!("WarrenDNS {} is available ({})", r.version, r.url);
                }
                c.latest = latest;
                c.error = None;
            }
            Err(e) => {
                tracing::warn!("update check: {e}");
                c.error = Some(e);
            }
        }
        c.clone()
    }

    async fn fetch_latest(&self) -> Result<Option<Release>, String> {
        let res = self
            .http
            .get(format!(
                "https://api.github.com/repos/{REPO}/releases?per_page=30"
            ))
            .header("Accept", "application/vnd.github+json")
            .timeout(Duration::from_secs(30))
            .send()
            .await
            .map_err(|e| format!("GitHub: {e}"))?;
        if !res.status().is_success() {
            return Err(format!("GitHub answered {}", res.status()));
        }
        let releases: Vec<GhRelease> = res.json().await.map_err(|e| format!("GitHub: {e}"))?;
        Ok(pick_latest(
            &releases,
            &Version::parse(VERSION).expect("own version"),
        ))
    }

    pub fn start(self: &Arc<Self>, version: &str) -> Result<(), String> {
        if let Some(why) = &self.blocked {
            return Err(why.clone());
        }
        let v = Version::parse(version).map_err(|_| format!("invalid version {version}"))?;
        if !newer(version) {
            return Err(format!("{version} isn't newer than {VERSION}"));
        }
        {
            let mut st = self.state.lock();
            if st.phase == "running" {
                return Err("an update is already running".into());
            }
            *st = State {
                phase: "running".into(),
                version: Some(v.to_string()),
                error: None,
                since: Some(Utc::now()),
            };
        }
        tracing::info!("updating to {v} ({:?})", self.method);
        let this = self.clone();
        tokio::spawn(async move {
            let res = match this.method {
                Method::Apt | Method::Dnf => this.run_package().await,
                Method::Binary => this.run_binary(&v).await,
                Method::Docker | Method::Manual => Err("can't update itself".into()),
            };
            if let Err(e) = res {
                tracing::error!("update to {v} failed: {e}");
                *this.state.lock() = State {
                    phase: "failed".into(),
                    version: Some(v.to_string()),
                    error: Some(e),
                    since: Some(Utc::now()),
                };
            }
        });
        Ok(())
    }

    async fn run_package(&self) -> Result<(), String> {
        // helper removes an old answer when it starts. only one written after this request counts
        let asked = std::time::SystemTime::now();
        std::fs::write(self.runtime_dir.join("update"), b"")
            .map_err(|e| format!("can't ask warrendns-update.service: {e}"))?;
        let failed = Path::new(HELPER_FAILED);
        for _ in 0..(20 * 60 / 2) {
            tokio::time::sleep(Duration::from_secs(2)).await;
            let fresh = std::fs::metadata(failed)
                .and_then(|m| m.modified())
                .is_ok_and(|t| t >= asked);
            if fresh && let Ok(why) = std::fs::read_to_string(failed) {
                return Err(why.trim().to_string());
            }
        }
        Err("no answer from warrendns-update.service after 20 minutes, see: journalctl -u warrendns-update".into())
    }

    async fn run_binary(&self, v: &Version) -> Result<(), String> {
        let arch = asset_arch().ok_or("no release builds for this architecture")?;
        let base = format!("https://github.com/{REPO}/releases/download/v{v}");
        let name = format!("warrendns-{v}-linux-{arch}.tar.gz");
        let sums = self.download(&format!("{base}/SHA256SUMS")).await?;
        let want = expected_sum(&String::from_utf8_lossy(&sums), &name)
            .ok_or_else(|| format!("{name} is not in the release's SHA256SUMS"))?;
        let tgz = self.download(&format!("{base}/{name}")).await?;
        let got = hex::encode(Sha256::digest(&tgz));
        if got != want {
            return Err(format!("checksum of {name} doesn't match SHA256SUMS"));
        }
        let exe = self.exe.clone();
        tokio::task::spawn_blocking(move || install(&tgz, &exe))
            .await
            .map_err(|e| e.to_string())??;
        tracing::info!("installed {v} as {}, restarting", self.exe.display());
        tokio::time::sleep(Duration::from_secs(1)).await;
        Err(format!(
            "{v} is installed, but restarting failed: {}. Restart WarrenDNS by hand.",
            restart(&self.exe)
        ))
    }

    async fn download(&self, url: &str) -> Result<Vec<u8>, String> {
        let mut res = self
            .http
            .get(url)
            .send()
            .await
            .map_err(|e| format!("downloading {url}: {e}"))?;
        if !res.status().is_success() {
            return Err(format!("downloading {url}: {}", res.status()));
        }
        let too_big = || format!("downloading {url}: larger than {} MB", MAX_DOWNLOAD >> 20);
        if res
            .content_length()
            .is_some_and(|n| n > MAX_DOWNLOAD as u64)
        {
            return Err(too_big());
        }
        let mut buf = Vec::new();
        while let Some(chunk) = res
            .chunk()
            .await
            .map_err(|e| format!("downloading {url}: {e}"))?
        {
            if buf.len() + chunk.len() > MAX_DOWNLOAD {
                return Err(too_big());
            }
            buf.extend_from_slice(&chunk);
        }
        Ok(buf)
    }
}

pub fn newer(version: &str) -> bool {
    match (Version::parse(version), Version::parse(VERSION)) {
        (Ok(v), Ok(own)) => v > own,
        _ => false,
    }
}

fn detect(exe: &Path, runtime_dir: &Path) -> (Method, Option<String>) {
    if !cfg!(target_os = "linux") {
        return (Method::Manual, Some("updates itself only on Linux".into()));
    }
    if Path::new("/.dockerenv").exists() || Path::new("/run/.containerenv").exists() {
        return (
            Method::Docker,
            Some("runs in a container: pull the new image and recreate the container".into()),
        );
    }
    if exe == Path::new(PACKAGE_EXE) && Path::new(HELPER).exists() {
        let method = if Path::new("/var/lib/dpkg/info/warrendns.list").exists() {
            Method::Apt
        } else {
            Method::Dnf
        };
        let masked = std::fs::read_link(HELPER_UNIT).is_ok_and(|t| t == Path::new("/dev/null"));
        let blocked = if masked || !Path::new(HELPER_ENABLED).exists() {
            Some("updates from the web UI are turned off, turn them on with: systemctl unmask warrendns-update.path && systemctl enable --now warrendns-update.path".into())
        } else if !writable(runtime_dir) {
            Some(format!(
                "not started by warrendns.service ({} is missing), update with {}",
                runtime_dir.display(),
                if method == Method::Apt { "apt" } else { "dnf" }
            ))
        } else {
            None
        };
        return (method, blocked);
    }
    let s = exe.to_string_lossy();
    if s.contains("/target/") && (s.contains("/release/") || s.contains("/debug/")) {
        return (
            Method::Manual,
            Some("built from source: pull and build again".into()),
        );
    }
    if asset_arch().is_none() {
        return (
            Method::Manual,
            Some(format!("no release builds for {}", std::env::consts::ARCH)),
        );
    }
    let Some(dir) = exe.parent() else {
        return (Method::Manual, Some("can't find its own executable".into()));
    };
    if !writable(dir) {
        return (
            Method::Binary,
            Some(format!(
                "can't replace {}: no write access to {}",
                exe.display(),
                dir.display()
            )),
        );
    }
    if !is_root() && has_file_caps(exe) {
        return (
            Method::Binary,
            Some(format!(
                "{} has file capabilities (setcap) that a new file wouldn't have: replace it by hand",
                exe.display()
            )),
        );
    }
    (Method::Binary, None)
}

fn writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".warrendns-probe-{}", std::process::id()));
    let ok = std::fs::write(&probe, b"").is_ok();
    let _ = std::fs::remove_file(&probe);
    ok
}

#[cfg(unix)]
fn is_root() -> bool {
    // SAFETY: no args, can't fail
    unsafe { libc::geteuid() == 0 }
}

#[cfg(not(unix))]
fn is_root() -> bool {
    false
}

#[cfg(target_os = "linux")]
fn has_file_caps(exe: &Path) -> bool {
    use std::os::unix::ffi::OsStrExt;
    let Ok(path) = std::ffi::CString::new(exe.as_os_str().as_bytes()) else {
        return false;
    };
    let name = c"security.capability";
    // SAFETY: valid C strings, size 0 just asks for the length
    unsafe { libc::getxattr(path.as_ptr(), name.as_ptr(), std::ptr::null_mut(), 0) > 0 }
}

#[cfg(not(target_os = "linux"))]
fn has_file_caps(_: &Path) -> bool {
    false
}

fn asset_arch() -> Option<&'static str> {
    match std::env::consts::ARCH {
        "x86_64" => Some("amd64"),
        "x86" => Some("386"),
        "aarch64" => Some("arm64"),
        "arm" => Some("armhf"),
        _ => None,
    }
}

#[derive(Deserialize)]
struct GhRelease {
    tag_name: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    html_url: String,
    published_at: Option<String>,
    #[serde(default)]
    assets: Vec<GhAsset>,
}

#[derive(Deserialize)]
struct GhAsset {
    name: String,
}

// pre-releases only if we're one too. no SHA256SUMS yet = still building, skip
fn pick_latest(releases: &[GhRelease], own: &Version) -> Option<Release> {
    let with_pre = !own.pre.is_empty();
    releases
        .iter()
        .filter(|r| !r.draft)
        .filter(|r| r.assets.iter().any(|a| a.name == "SHA256SUMS"))
        .filter_map(|r| {
            let v = Version::parse(r.tag_name.strip_prefix('v')?).ok()?;
            let pre = r.prerelease || !v.pre.is_empty();
            (with_pre || !pre).then_some((v, r))
        })
        .max_by(|a, b| a.0.cmp(&b.0))
        .map(|(v, r)| Release {
            version: v.to_string(),
            url: r.html_url.clone(),
            published_at: r.published_at.clone(),
        })
}

fn expected_sum(sums: &str, name: &str) -> Option<String> {
    sums.lines().find_map(|l| {
        let (hash, file) = l.split_once(char::is_whitespace)?;
        (file.trim().trim_start_matches('*') == name).then(|| hash.to_lowercase())
    })
}

fn install(tgz: &[u8], exe: &Path) -> Result<(), String> {
    use std::io::Read;
    let mut archive = tar::Archive::new(flate2::read::GzDecoder::new(tgz));
    let mut bin = None;
    for entry in archive.entries().map_err(|e| format!("tarball: {e}"))? {
        let mut entry = entry.map_err(|e| format!("tarball: {e}"))?;
        let path = entry.path().map_err(|e| format!("tarball: {e}"))?;
        if path.as_os_str() == "warrendns" || path == Path::new("./warrendns") {
            let mut buf = Vec::new();
            entry
                .read_to_end(&mut buf)
                .map_err(|e| format!("tarball: {e}"))?;
            bin = Some(buf);
            break;
        }
    }
    let bin = bin.ok_or("there is no warrendns in the tarball")?;
    if !bin.starts_with(b"\x7fELF") {
        return Err("warrendns in the tarball is not a Linux executable".into());
    }
    let dir = exe.parent().ok_or("can't find its own directory")?;
    let tmp = dir.join(".warrendns.update");
    let write = || -> std::io::Result<()> {
        use std::io::Write;
        // leftover or planted link gets removed, never written through
        match std::fs::remove_file(&tmp) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
            _ => {}
        }
        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o755).custom_flags(libc::O_NOFOLLOW);
        }
        let mut f = opts.open(&tmp)?;
        #[cfg(unix)]
        {
            // not narrowed by the umask
            use std::os::unix::fs::PermissionsExt;
            f.set_permissions(std::fs::Permissions::from_mode(0o755))?;
        }
        f.write_all(&bin)?;
        f.sync_all()?;
        std::fs::rename(&tmp, exe)
    };
    write().map_err(|e| {
        let _ = std::fs::remove_file(&tmp);
        format!("replacing {}: {e}", exe.display())
    })
}

#[cfg(unix)]
fn restart(exe: &Path) -> std::io::Error {
    use std::os::unix::process::CommandExt;
    std::process::Command::new(exe)
        .args(std::env::args_os().skip(1))
        .exec()
}

#[cfg(not(unix))]
fn restart(_: &Path) -> std::io::Error {
    std::io::Error::other("not supported")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rel(tag: &str, prerelease: bool, done: bool) -> GhRelease {
        GhRelease {
            tag_name: tag.into(),
            draft: false,
            prerelease,
            html_url: format!("https://example/{tag}"),
            published_at: None,
            assets: if done {
                vec![GhAsset {
                    name: "SHA256SUMS".into(),
                }]
            } else {
                vec![]
            },
        }
    }

    #[test]
    fn picks_newest_release() {
        let releases = vec![
            rel("v1.3.0-rc.1", true, true),
            rel("v1.2.1", false, false), // still building
            rel("v1.2.0", false, true),
            rel("v1.10.0-beta.1", true, true),
            rel("nonsense", false, true),
        ];
        let stable = Version::parse("1.1.0").unwrap();
        assert_eq!(pick_latest(&releases, &stable).unwrap().version, "1.2.0");
        let pre = Version::parse("1.3.0-alpha.2").unwrap();
        assert_eq!(
            pick_latest(&releases, &pre).unwrap().version,
            "1.10.0-beta.1"
        );
        assert!(pick_latest(&[], &stable).is_none());
    }

    #[test]
    fn pre_releases_sort_before_the_release() {
        let order = [
            "1.2.0-alpha.1",
            "1.2.0-alpha.2",
            "1.2.0-beta.1",
            "1.2.0-rc.1",
            "1.2.0-rc.10",
            "1.2.0",
        ];
        for w in order.windows(2) {
            assert!(
                Version::parse(w[0]).unwrap() < Version::parse(w[1]).unwrap(),
                "{w:?}"
            );
        }
    }

    #[test]
    fn reads_sha256sums() {
        let sums =
            "abc  warrendns-1.0.0-linux-amd64.tar.gz\nDEF *warrendns-1.0.0-linux-arm64.tar.gz\n";
        assert_eq!(
            expected_sum(sums, "warrendns-1.0.0-linux-amd64.tar.gz").as_deref(),
            Some("abc")
        );
        assert_eq!(
            expected_sum(sums, "warrendns-1.0.0-linux-arm64.tar.gz").as_deref(),
            Some("def")
        );
        assert_eq!(expected_sum(sums, "warrendns-1.0.0-linux-386.tar.gz"), None);
    }

    #[test]
    fn installs_binary_from_tarball() {
        let dir =
            std::env::temp_dir().join(format!("warrendns-update-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("warrendns");
        std::fs::write(&exe, b"old").unwrap();

        let mut tgz = Vec::new();
        {
            let gz = flate2::write::GzEncoder::new(&mut tgz, flate2::Compression::fast());
            let mut b = tar::Builder::new(gz);
            for (name, data) in [("LICENSE", &b"MIT"[..]), ("warrendns", &b"\x7fELFnew"[..])] {
                let mut h = tar::Header::new_gnu();
                h.set_size(data.len() as u64);
                h.set_mode(0o755);
                h.set_cksum();
                b.append_data(&mut h, name, data).unwrap();
            }
            b.into_inner().unwrap().finish().unwrap();
        }
        let victim = dir.join("victim");
        std::fs::write(&victim, b"keep").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&victim, dir.join(".warrendns.update")).unwrap();
        install(&tgz, &exe).unwrap();
        assert_eq!(std::fs::read(&exe).unwrap(), b"\x7fELFnew");
        assert_eq!(std::fs::read(&victim).unwrap(), b"keep");
        assert!(!dir.join(".warrendns.update").exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&exe).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o755);
        }
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
