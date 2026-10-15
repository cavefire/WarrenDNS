---
title: Development
---

# Development

You need Rust (stable), Node 22 and npm. The UI and this site use npm, the lockfiles are `web/package-lock.json`, `docs/website/package-lock.json` and the ones under `tools/`. Don't commit lockfiles of other package managers such as `pnpm-lock.yaml`.

## Building

The binary embeds the web UI from `web/dist` (with `rust-embed`), so build the UI first:

```sh
cd web && npm ci && npm run build && cd ..
cargo build --release          # target/release/warrendns
```

Without `web/dist` the binary still builds, but the web port has no UI.

## Running a dev instance

Run it on high ports with its own data directory, so it doesn't need root and doesn't touch a real installation:

```sh
WARREN_DATA_DIR=/tmp/warrendns-dev \
WARREN_HTTP_LISTEN=127.0.0.1:8443 \
WARREN_DNS_LISTEN=127.0.0.1:5354 \
WARREN_DOT_LISTEN=127.0.0.1:8853 \
WARREN_METRICS_LISTEN=127.0.0.1:9154 \
WARREN_UPDATE_CHECK=off \
WARREN_TELEMETRY=off \
cargo run
```

It starts with the [setup wizard](setup-wizard.md) on https://127.0.0.1:8443. Add `WARREN_ROLE=controller WARREN_ADMIN_PASSWORD=dev-password-1` to skip it. All variables are listed under [Configuration](configuration.md). Delete the data directory to start over.

```sh
dig @127.0.0.1 -p 5354 nas.home.lan
```

For work on the UI, start the Vite dev server next to it. It reloads on every change and proxies `/api` to the instance (`WARREN_API` changes where to):

```sh
cd web
npm ci
npm run dev                    # http://localhost:5173
```

For a cluster on one machine, start a second instance with its own data directory and ports, `WARREN_ROLE=node`, `WARREN_CONTROLLER_URL=https://127.0.0.1:8443` and the controller's join token (`WARREN_JOIN_TOKEN`, or the file `join.token` in the controller's data directory).

## Tests

```sh
cargo fmt --check
cargo clippy --all-targets --locked -- -D warnings
cargo test --locked
```

Clippy warnings fail CI, so run the same commands before you push.

### End-to-end test

`tools/e2e` starts a fresh instance from the release binary on high localhost ports and clicks through the UI with headless Chrome: the setup wizard, zones and records with DNS queries over UDP, override mode, protocols, TLS certificates, settings, API tokens and sign out. It takes about 30 seconds and needs Google Chrome and openssl.

```sh
cd tools/e2e
npm ci
npm run build                  # web UI + release binary, skip if they are current
npm test
```

A failing step saves a screenshot and the server log in `tools/e2e/out/`. See [tools/e2e](https://github.com/cavefire/WarrenDNS/tree/main/tools/e2e) for the options and the list of known bugs it checks.

### Screenshots

The screenshots in the README (`docs/images`) and on this site (`docs/website/static/img`) are made by `tools/screenshots`. It starts a demo cluster of a controller, a node and a host that is not set up from the release binary on 127.0.0.1, seeds it through the API with zones, lists, rules, accounts and certificates from a local test CA, makes up a day of traffic and takes the pictures with headless Chrome. It needs Google Chrome and openssl, and takes about a minute:

```sh
cd tools/screenshots
./run.sh                       # builds web UI and binary first if target/release/warrendns is missing
./run.sh --only nodes,tls      # only these pictures
```

`node compare.mjs [dir]` puts back every picture that only differs in noise from the committed one. See [tools/screenshots](https://github.com/cavefire/WarrenDNS/tree/main/tools/screenshots). The logo and banners are drawn in Adobe Illustrator, the sources (`.ai`) are in [docs/design](https://github.com/cavefire/WarrenDNS/tree/main/docs/design).

## CI

The workflows in `.github/workflows`:

| Workflow | When | What it does |
| --- | --- | --- |
| `ci.yml` | push to `main`, pull requests | Builds the UI, then `cargo fmt --check`, clippy and `cargo test` |
| `e2e.yml` | push to `main`, pull requests to `main` | Builds the release binary and runs `tools/e2e`; uploads the screenshots and server log when it fails |
| `screenshots.yml` | push to `main` that changes `web/` or `tools/screenshots/`, by hand | Takes the screenshots again and commits the ones that changed |
| `draft-release.yml` | push to `main` | Updates the draft release for the next version (see [Releases](#releases)) |
| `release.yml` | a release is published | Builds the binaries, packages and image, uploads them and adds a version of the docs |
| `docs-main.yml` | push to `main` that changes `docs/website/` | Deploys the preview of `main` |
| `docs-preview.yml` | pull requests that change `docs/website/` | Deploys a preview per pull request and removes it when it is closed |

## Code layout

Rust, in `src/`:

| Module | What is in it |
| --- | --- |
| `main.rs` | Start-up: reads the environment, runs the setup wizard or starts as controller or node |
| `setup.rs` | Setup wizard for the first start, and the web port of nodes (redirect or notice) |
| `api.rs` | REST API and the embedded UI (controller only) |
| `auth.rs` | Local and OIDC sign-in, sessions, API tokens, audit log (controller only, not replicated) |
| `model.rs` | The replicated configuration: zones, records, lists, settings, and its validation. No secrets in here, it goes to every node. |
| `store.rs` | Config store: saves to the database and notifies the DNS engine and the nodes on every change |
| `db.rs` | SQLite database (`warren.db`) |
| `cluster.rs` | Replication: nodes long-poll the controller for the configuration and report status, query log and counters |
| `tls.rs` | Host certificates and mutual TLS between cluster members |
| `certs.rs` | The hosts' certificates for DNS over TLS and the web port: names, signing requests, uploads |
| `acme.rs` | Let's Encrypt with Cloudflare DNS-01 for the hosts' certificates |
| `blocking.rs` | Blocklists, allow and block rules and the matcher |
| `telemetry.rs` | Query log, statistics and Prometheus metrics |
| `analytics.rs` | Anonymous usage statistics (controller only), see [Telemetry](telemetry.md) |
| `system.rs` | What a host runs on (OS, kernel, CPU, memory, uptime), reported with its status |
| `update.rs` | Looks for new releases and updates hosts, see [Updates](updates.md) |
| `dns/mod.rs` | DNS engine: UDP, TCP and DoT listeners and how a query is answered |
| `dns/zones.rs` | Read-only index of the local zones, rebuilt on every config change |
| `dns/upstream.rs` | Upstreams (UDP, TCP, DoT, DoH) and conditional forwarders, with failover |
| `dns/cache.rs` | Response cache |
| `dns/transfer.rs` | Reading a zone from another DNS server (AXFR or scan) |

Everything else:

| Directory | What is in it |
| --- | --- |
| `web/` | The UI: React, Vite and Tailwind. `src/pages/` has one file per page, `src/components/` the shared parts, `src/api.ts` the API client and types. |
| `docs/website/` | This site (Docusaurus) |
| `docs/images/`, `docs/design/` | README images and the sources of the logo and banners |
| `packaging/` | deb and rpm packages (nfpm), systemd units, the release Dockerfile |
| `deploy/` | Example Docker Compose files for a controller and a node |
| `tools/e2e/` | End-to-end test |
| `tools/screenshots/` | Screenshot tool |

## Conventions

- Commit subjects are short sentences in the imperative, sentence case, no period at the end: `Add an end-to-end smoke test for zones and records`, `Show the DoT status per host`. The release notes sort subjects like `feat: ...` or `fix(api): ...` ([Conventional Commits](https://www.conventionalcommits.org)) into sections, everything else goes under _Changes_.
- Small commits that each do one thing, and that build and pass the tests on their own.
- Format the Rust code with `cargo fmt`; CI checks it.
- Comments say why, not what. Docs and UI texts use plain words and short sentences.

## This site

The docs live in `docs/website/` and are built with Docusaurus:

```sh
cd docs/website
npm ci
npm start        # dev server with live reload
npm run build    # static site in docs/website/build
```

Where it is published:

- [docs.warrendns.net](https://docs.warrendns.net) only changes with a release. For every tag the release workflow copies the docs of that tag to `versioned_docs/` and commits them, so every release has its own version in the version menu. The newest stable release is the default, pre-releases are marked as such.
- [preview.docs.warrendns.net](https://preview.docs.warrendns.net) shows the `main` branch, updated with every push that changes the docs.
- A pull request that changes the docs gets its own preview at `preview-<number>.docs.warrendns.net`, removed again when the pull request is closed.

Locally (and in the previews) the docs of the branch are the default version. `DOCS_CHANNEL=release npm run build` builds the site like docs.warrendns.net, with only the released versions.

## Releases

Every push to `main` updates a draft release on GitHub for the next version, with the commits since the last release as its notes. The version is the one in `Cargo.toml`, or the next one if that is released already (`1.2.0` is followed by `1.2.1`, `1.2.0-rc.1` by `1.2.0-rc.2`). For a minor or major version, or a first pre-release, bump `Cargo.toml` and `Cargo.lock` (or change the tag of the draft).

Publishing the draft creates the tag and starts the release workflow. The tag decides what it is:

| Tag | What it is |
| --- | --- |
| `v1.2.0` | release |
| `v1.2.0-alpha.1` | early pre-release, features may still change |
| `v1.2.0-beta.1` | feature complete, for testing |
| `v1.2.0-rc.1` | release candidate, becomes `v1.2.0` if nothing comes up |

Other tags (`v1.2`, `1.2.0`, `v1.2.0-test`) fail the release workflow before anything is built. The number after `alpha`, `beta` and `rc` starts at 1 and counts up, so they sort correctly (`rc.2` after `rc.1`). The binaries get the version of the tag, even if `Cargo.toml` says something else.

The workflow builds everything, pushes the image and the packages, and attaches the files to the release, `SHA256SUMS` last. Servers only offer an update to a release that has `SHA256SUMS`, so they don't try to update while it is still being built (see [Updates](updates.md)).

Pre-releases are published like releases, with these differences:

- the GitHub release is marked as a pre-release
- the image only gets its own tag (`ghcr.io/cavefire/warrendns:1.2.0-rc.1`), `latest` and `1.2` stay on the last release
- the packages are versioned `1.2.0~rc.1`, so apt and dnf see `1.2.0` as the newer version and upgrade to it. They only go to the `testing` package repositories, releases go to both, see [Packages](installation/packages.md).
- the docs get a version marked as pre-release. The default version stays the newest release, and once `v1.2.0` is out its pre-releases are removed from the docs again.
