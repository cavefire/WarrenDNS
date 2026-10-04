---
sidebar_position: 4
title: Building from source
---

# Building from source

## Prerequisites

- Rust 1.85 or newer (the code uses the 2024 edition), install it with [rustup](https://rustup.rs)
- Node.js 20.19 or 22.12 or newer, for the web UI
- A C compiler (`gcc` or `clang`), for the bundled SQLite and the crypto library
- Any Linux, 32 or 64-bit, x86 or ARM. To build for another architecture, the release workflow uses [cargo-zigbuild](https://github.com/rust-cross/cargo-zigbuild), e.g. `cargo zigbuild --release --target arm-unknown-linux-musleabihf` for a 32-bit Raspberry Pi.

## Building

You need Node.js and a Rust toolchain. Build the web UI first, it gets embedded into the binary:

```sh
cd web && npm ci && npm run build && cd ..
cargo build --release
```

You get a single static binary at `target/release/warrendns` that behaves the same as the container: it starts the [setup wizard](../setup-wizard.md), or uses the [environment variables](../configuration.md) if you set them.

Outside Docker the data directory defaults to `./data`, relative to where you start it. Set `WARREN_DATA_DIR` to put it somewhere else.

Ports 53 and 853 (DNS over TLS) need root or the `CAP_NET_BIND_SERVICE` capability:

```sh
sudo setcap 'cap_net_bind_service=+ep' target/release/warrendns
```
