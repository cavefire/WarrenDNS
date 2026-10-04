---
sidebar_position: 1
title: Docker
---

# Docker

## Prerequisites

- A Linux host with Docker Engine. Host networking (`--network host`) is needed for DNS and only works like this on Linux, not in Docker Desktop on macOS or Windows.
- One of these platforms, the image is published for all of them:

  | Platform        | For example                                    |
  | --------------- | ---------------------------------------------- |
  | `linux/amd64`   | PCs and servers, 64-bit                        |
  | `linux/386`     | old PCs, 32-bit x86                            |
  | `linux/arm64`   | Raspberry Pi 3, 4 and 5 with a 64-bit OS, ARM servers |
  | `linux/arm/v7`  | Raspberry Pi 2, 3, 4 with a 32-bit OS          |
  | `linux/arm/v6`  | Raspberry Pi Zero and 1                        |

  Docker picks the right one by itself.
- Ports 53 UDP/TCP, 8443 TCP and 9153 TCP free on the host, and 853 TCP if the host serves [DNS over TLS](../guides/dns-over-tls.md). On Ubuntu and Fedora systemd-resolved already listens on `127.0.0.53:53`, see below.
- A fixed IP address, because clients and the DHCP server point at it.

## Running it

The image is `ghcr.io/cavefire/warrendns`. Every release is tagged with its version (`0.1.0`) and the minor version (`0.1`), the newest one also as `latest`. Run one container per physical host with host networking, so port 53 binds directly on the host's address and there's no docker proxy in the DNS path:

```sh
docker run -d --name warrendns --restart unless-stopped \
  --network host \
  -v warrendns-data:/data \
  ghcr.io/cavefire/warrendns
```

Everything the server keeps (database, downloaded lists, certificates) is in `/data` inside the container, so keep that volume. The container runs as an unprivileged user (uid 10001), so if you bind-mount a host directory instead of a named volume, that user needs to be able to write to it.

A fresh host doesn't have a role yet and only serves the [setup wizard](../setup-wizard.md) at `https://<host>:8443`.

It runs as an unprivileged user but may bind ports 53 and 853. These are the ports it uses:

| Port       | Used for                                                          |
| ---------- | ----------------------------------------------------------------- |
| 53 UDP/TCP | DNS                                                               |
| 853 TCP    | DNS over TLS, when turned on                                      |
| 8443 TCP   | HTTPS: setup wizard; on the controller the web interface, API and cluster traffic; on nodes the redirect to the controller |
| 9153 TCP   | Prometheus `/metrics` and `/healthz`                              |

All of them can be changed with [environment variables](../configuration.md), pass them with `-e`. With host networking there is nothing to publish with `-p`, but a firewall on the host has to allow these ports, 853 too once you turn on DNS over TLS.

Without host networking you have to publish the ports yourself. Port 853 is only needed for DNS over TLS:

```sh
docker run -d --name warrendns --restart unless-stopped \
  -p 53:53/udp -p 53:53/tcp -p 853:853/tcp -p 8443:8443 -p 9153:9153 \
  -v warrendns-data:/data \
  ghcr.io/cavefire/warrendns
```

DNS then goes through Docker's proxy, and the query log and client rules may see the Docker gateway instead of the real client address. Use this for testing only.

If systemd-resolved is running, port 53 on `127.0.0.53` is already taken. Set `WARREN_DNS_LISTEN` to the LAN address instead, e.g. `-e WARREN_DNS_LISTEN=10.0.0.2:53`.

To build the image yourself, run `docker build -t warrendns .` in the repository. The Dockerfile is multi-arch:

```sh
docker buildx build --platform linux/amd64,linux/arm64 -t warrendns .
```

## Updating

The web interface shows when there is a new release, but a container can't update its own image. Pull the new image, then remove the container and start it again with the same command:

```sh
docker pull ghcr.io/cavefire/warrendns:latest
```

The data stays in the volume. See [Updates](../updates.md).
