---
sidebar_position: 3
title: .deb and .rpm packages
---

# .deb and .rpm packages

## Prerequisites

- A Linux distribution with systemd 235 or newer (the service uses a dynamic user). For apt: Debian 10, Ubuntu 18.04, Raspberry Pi OS or newer. For dnf: Fedora, RHEL 8, Rocky Linux, AlmaLinux or newer.
- One of these architectures:

  | Architecture | .deb    | .rpm      | For example                                          |
  | ------------ | ------- | --------- | ---------------------------------------------------- |
  | x86, 64-bit  | `amd64` | `x86_64`  | PCs and servers                                      |
  | x86, 32-bit  | `i386`  | `i386`    | old PCs                                              |
  | ARM, 64-bit  | `arm64` | `aarch64` | Raspberry Pi 3, 4 and 5 with a 64-bit OS, ARM servers |
  | ARM, 32-bit  | `armhf` | `armv7hl` | every Raspberry Pi with a 32-bit OS, Zero and 1 included |

  apt and dnf pick the right package by themselves. `dpkg --print-architecture` shows what your system uses.
- Ports 53 UDP/TCP, 8443 TCP and 9153 TCP free on the host, and 853 TCP if the host serves [DNS over TLS](../guides/dns-over-tls.md). On Ubuntu and Fedora systemd-resolved already listens on `127.0.0.53:53`, see [Port 53 is already in use](../troubleshooting.md#port-53-is-already-in-use).
- A fixed IP address, because clients and the DHCP server point at it.

## Installing

Add the package repository, then `apt upgrade` and `dnf upgrade` keep WarrenDNS up to date with everything else. The web interface can also update it, see [Updates](../updates.md).

### Debian, Ubuntu

```sh
sudo install -d /etc/apt/keyrings
sudo curl -fsSL -o /etc/apt/keyrings/public.creg.top.asc https://deb.public.creg.top/key.asc
echo "deb [signed-by=/etc/apt/keyrings/public.creg.top.asc] https://deb.public.creg.top stable main" \
  | sudo tee /etc/apt/sources.list.d/public.creg.top.list
sudo apt update
sudo apt install warrendns
```

### Fedora, RHEL

```sh
sudo tee /etc/yum.repos.d/public.creg.top.repo <<'REPO'
[public.creg.top]
name=public.creg.top
baseurl=https://yum.public.creg.top/
enabled=1
repo_gpgcheck=1
gpgcheck=0
gpgkey=https://yum.public.creg.top/key.asc
REPO
sudo dnf install warrendns
```

The repository metadata is signed with the key `11CF 3015 96E5 1825 7E60  3EFE 4EE3 CC20 0582 645E` (public.creg.top packages).

### Pre-releases

Release candidates and betas go to separate repositories that also get every release. Use `https://deb.public.creg.top/testing testing main` for apt or `baseurl=https://yum.public.creg.top/testing/` for dnf instead.

### Without a repository

Every [release on GitHub](https://github.com/cavefire/WarrenDNS/releases) has the packages as files too (`warrendns_0.1.0_amd64.deb`, `warrendns-0.1.0-1.x86_64.rpm` and so on):

```sh
sudo apt install ./warrendns_*.deb
sudo dnf install ./warrendns-*.rpm
```

The package installs:

| Path                                        | What                                           |
| ------------------------------------------- | ---------------------------------------------- |
| `/usr/bin/warrendns`                        | The binary                                     |
| `/usr/lib/systemd/system/warrendns.service` | systemd unit                                   |
| `/etc/warrendns/warrendns.env`              | Settings, kept on upgrades                     |
| `/usr/lib/systemd/system/warrendns-update.*` `/usr/lib/warrendns/update.sh` | Updates from the web interface, see [Updates](../updates.md) |
| `/var/lib/warrendns`                        | Data directory (database, lists, certificates) |

A fresh install enables and starts the service. Check it with:

```sh
systemctl status warrendns
```

Without `WARREN_ROLE` in the settings file it starts the [setup wizard](../setup-wizard.md) on `https://<host>:8443`. Upgrading the package restarts the service if it was running and leaves it alone if you stopped or disabled it. Without a repository the web interface can't update it, apt and dnf find no newer version.

## Environment file

`/etc/warrendns/warrendns.env` takes the same variables as the container, see [Configuration](../configuration.md). Everything in it is commented out by default:

```ini
#WARREN_ROLE=controller
#WARREN_NODE_NAME=dns1
#WARREN_ADMIN_PASSWORD=

# Ubuntu and Fedora run systemd-resolved on 127.0.0.53:53. Either disable
# its stub listener or listen on the LAN address only:
#WARREN_DNS_LISTEN=192.168.1.2:53

# DNS over TLS (when turned on in the web UI) listens on the addresses of
# WARREN_DNS_LISTEN with port 853, or here (comma-separated):
#WARREN_DOT_LISTEN=192.168.1.2:853
```

Restart the service after changing it:

```sh
sudo systemctl restart warrendns
```

The unit runs the server as a dynamic, unprivileged user whose only privilege is binding ports below 1024 (53 and 853). Logs go to the journal: `journalctl -u warrendns -f`.

## Firewall

The package doesn't open any ports. If the host runs a firewall, allow 53 UDP/TCP for clients, 8443 TCP on the controller for browsers and nodes, and 853 TCP on hosts that serve DNS over TLS. With firewalld:

```sh
sudo firewall-cmd --permanent --add-service=dns --add-service=dns-over-tls --add-port=8443/tcp
sudo firewall-cmd --reload
```

With ufw: `sudo ufw allow 53 && sudo ufw allow 853/tcp && sudo ufw allow 8443/tcp`. Add 9153 TCP if Prometheus scrapes the host. [Clustering](../clustering.md#ports) lists which host needs which port.
