use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct SystemInfo {
    pub os_name: String,
    pub os_version: String,
    pub kernel: String,
    pub arch: String,
    pub cpus: usize,
    pub memory_bytes: u64,
    pub uptime_secs: u64,
    pub install: String,
}

pub struct Host {
    info: SystemInfo,
    // unix secs
    booted_at: Option<i64>,
}

impl Host {
    pub fn read(install: &str) -> Host {
        let (os_name, os_version) = os();
        Host {
            info: SystemInfo {
                os_name,
                os_version,
                kernel: kernel(),
                arch: std::env::consts::ARCH.into(),
                cpus: std::thread::available_parallelism().map_or(1, |n| n.get()),
                memory_bytes: memory().unwrap_or(0),
                uptime_secs: 0,
                install: install.into(),
            },
            booted_at: booted_at(),
        }
    }

    pub fn info(&self) -> SystemInfo {
        let now = chrono::Utc::now().timestamp();
        SystemInfo {
            uptime_secs: self
                .booted_at
                .map_or(0, |b| u64::try_from(now - b).unwrap_or(0)),
            ..self.info.clone()
        }
    }
}

pub fn install_type(m: crate::update::Method) -> &'static str {
    use crate::update::Method;
    match m {
        Method::Apt | Method::Dnf => "package",
        Method::Docker => "docker",
        Method::Binary => "binary",
        Method::Manual => "manual",
    }
}

#[cfg(any(target_os = "linux", test))]
fn parse_os_release(text: &str) -> (String, String) {
    let mut name = String::new();
    let mut version = String::new();
    for line in text.lines() {
        let Some((k, v)) = line.split_once('=') else {
            continue;
        };
        let v = v.trim().trim_matches('"').to_string();
        match k.trim() {
            "NAME" => name = v,
            "VERSION_ID" => version = v,
            _ => {}
        }
    }
    (name, version)
}

#[cfg(target_os = "linux")]
fn os() -> (String, String) {
    let text = std::fs::read_to_string("/etc/os-release")
        .or_else(|_| std::fs::read_to_string("/usr/lib/os-release"))
        .unwrap_or_default();
    let (name, version) = parse_os_release(&text);
    if name.is_empty() {
        ("Linux".into(), version)
    } else {
        (name, version)
    }
}

#[cfg(target_os = "macos")]
fn os() -> (String, String) {
    (
        "macOS".into(),
        sysctl_string("kern.osproductversion").unwrap_or_default(),
    )
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn os() -> (String, String) {
    (std::env::consts::OS.into(), String::new())
}

#[cfg(unix)]
fn kernel() -> String {
    // SAFETY: uname fills the zeroed struct, fields are NUL-terminated
    unsafe {
        let mut u: libc::utsname = std::mem::zeroed();
        if libc::uname(&mut u) != 0 {
            return String::new();
        }
        let s = |f: &[libc::c_char]| {
            std::ffi::CStr::from_ptr(f.as_ptr())
                .to_string_lossy()
                .into_owned()
        };
        format!("{} {}", s(&u.sysname), s(&u.release))
    }
}

#[cfg(not(unix))]
fn kernel() -> String {
    String::new()
}

#[cfg(target_os = "linux")]
fn memory() -> Option<u64> {
    parse_meminfo(&std::fs::read_to_string("/proc/meminfo").ok()?)
}

#[cfg(target_os = "linux")]
fn booted_at() -> Option<i64> {
    let up = parse_uptime(&std::fs::read_to_string("/proc/uptime").ok()?)?;
    Some(chrono::Utc::now().timestamp() - up as i64)
}

#[cfg(any(target_os = "linux", test))]
fn parse_meminfo(text: &str) -> Option<u64> {
    let line = text.lines().find(|l| l.starts_with("MemTotal:"))?;
    let kb: u64 = line.split_whitespace().nth(1)?.parse().ok()?;
    Some(kb * 1024)
}

#[cfg(any(target_os = "linux", test))]
fn parse_uptime(text: &str) -> Option<f64> {
    text.split_whitespace().next()?.parse().ok()
}

#[cfg(target_os = "macos")]
fn memory() -> Option<u64> {
    sysctl::<u64>("hw.memsize")
}

#[cfg(target_os = "macos")]
fn booted_at() -> Option<i64> {
    sysctl::<libc::timeval>("kern.boottime").map(|t| t.tv_sec)
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn memory() -> Option<u64> {
    None
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
fn booted_at() -> Option<i64> {
    None
}

#[cfg(target_os = "macos")]
fn sysctl<T: Copy>(name: &str) -> Option<T> {
    let name = std::ffi::CString::new(name).ok()?;
    let mut v = std::mem::MaybeUninit::<T>::uninit();
    let mut len = std::mem::size_of::<T>();
    // SAFETY: buffer is exactly len bytes, only read back if sysctl filled all of it
    unsafe {
        let r = libc::sysctlbyname(
            name.as_ptr(),
            v.as_mut_ptr().cast(),
            &mut len,
            std::ptr::null_mut(),
            0,
        );
        (r == 0 && len == std::mem::size_of::<T>()).then(|| v.assume_init())
    }
}

#[cfg(target_os = "macos")]
fn sysctl_string(name: &str) -> Option<String> {
    let name = std::ffi::CString::new(name).ok()?;
    let mut buf = [0u8; 128];
    let mut len = buf.len();
    // SAFETY: sysctl writes at most len bytes into buf
    let r = unsafe {
        libc::sysctlbyname(
            name.as_ptr(),
            buf.as_mut_ptr().cast(),
            &mut len,
            std::ptr::null_mut(),
            0,
        )
    };
    if r != 0 {
        return None;
    }
    let s = std::ffi::CStr::from_bytes_until_nul(&buf[..len]).ok()?;
    Some(s.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_os_release() {
        let text = "PRETTY_NAME=\"Debian GNU/Linux 12 (bookworm)\"\nNAME=\"Debian GNU/Linux\"\nVERSION_ID=\"12\"\nID=debian\n";
        assert_eq!(
            parse_os_release(text),
            ("Debian GNU/Linux".into(), "12".into())
        );
        assert_eq!(
            parse_os_release("NAME=Alpine Linux\nVERSION_ID=3.22.1\n"),
            ("Alpine Linux".into(), "3.22.1".into())
        );
    }

    #[test]
    fn reads_proc_files() {
        let meminfo = "MemTotal:        8029148 kB\nMemFree:          123456 kB\n";
        assert_eq!(parse_meminfo(meminfo), Some(8029148 * 1024));
        assert_eq!(parse_meminfo("MemFree: 1 kB\n"), None);
        assert_eq!(parse_uptime("350735.47 234388.90\n"), Some(350735.47));
        assert_eq!(parse_uptime(""), None);
    }

    #[test]
    fn reads_this_host() {
        let info = Host::read("binary").info();
        assert!(!info.os_name.is_empty());
        assert!(!info.arch.is_empty());
        assert!(info.cpus >= 1);
        assert_eq!(info.install, "binary");
        #[cfg(any(target_os = "linux", target_os = "macos"))]
        {
            assert!(info.memory_bytes > 0);
            assert!(info.uptime_secs > 0);
            assert!(!info.kernel.is_empty());
        }
    }

    #[test]
    fn old_reports_without_fields_still_parse() {
        let info: SystemInfo = serde_json::from_str("{\"arch\":\"x86_64\"}").unwrap();
        assert_eq!(info.arch, "x86_64");
        assert_eq!(info.cpus, 0);
    }
}
