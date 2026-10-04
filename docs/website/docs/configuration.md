---
title: Configuration
---

# Configuration

Only a few things are set with environment variables: what a host is, where it listens and stores its data, and the settings that stay on the controller. Everything else (zones, upstreams, lists, rules, allowed networks, rate limits, cache, protocols per host) is set in the web interface and replicated to the nodes.

Where to set them:

| Installed as | Where |
| --- | --- |
| deb or rpm package | `/etc/warrendns/warrendns.env`, then `sudo systemctl restart warrendns` |
| Docker | `-e NAME=value` on `docker run` |
| Docker Compose | `environment:` in the compose file |
| binary | the environment of the process |

## Variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `WARREN_ROLE` | setup wizard | `controller` or `node`; overrides the choice from the wizard |
| `WARREN_NODE_NAME` | hostname | Name shown in the interface and the query log. Each host needs its own, a node can't have the controller's. Letters, digits, dots, dashes and underscores, up to 63 characters |
| `WARREN_DATA_DIR` | `./data` (`/data` in Docker, `/var/lib/warrendns` in the packages) | Database (`warren.db`), keys and certificates, downloaded lists |
| `WARREN_DNS_LISTEN` | `0.0.0.0:53` | Comma-separated addresses for plain DNS (UDP and TCP) |
| `WARREN_DOT_LISTEN` | the addresses of `WARREN_DNS_LISTEN`, port 853 | Comma-separated addresses for [DNS over TLS](./guides/dns-over-tls.md), used while the host has DoT turned on |
| `WARREN_HTTP_LISTEN` | `0.0.0.0:8443` | HTTPS: the setup wizard; on the controller the web interface, API and cluster traffic; on nodes the redirect to the controller |
| `WARREN_METRICS_LISTEN` | `0.0.0.0:9153` | Prometheus `/metrics` and `/healthz`; `off` turns it off (the Docker health check then checks that the web, DNS or DoT port takes connections) |
| `WARREN_JOIN_TOKEN` | made by the controller (`join.token` in the data directory) | Controller: the token that admits nodes without approval. Node: the token it joins with. `_FILE` supported; `WARREN_CLUSTER_TOKEN` is still accepted |
| `WARREN_CONTROLLER_URL` | from the setup wizard | Node: `https://<controller>:8443` |
| `WARREN_CONTROLLER_FINGERPRINT` | from the setup wizard, or the first one seen | Node: SHA-256 of the controller's host certificate (shown under _Nodes → Add a node_) |
| `WARREN_TLS_CERT`, `WARREN_TLS_KEY` | - | Paths to your own certificate chain and key (PEM) for the web port, set both. They win over the host's certificate from _TLS certificates_ on this host; cluster traffic always uses the host certificate |
| `WARREN_TLS_SANS` | - | Comma-separated extra names and IP addresses for the self-signed host certificate. Only read when that certificate is made on the first start |
| `WARREN_ADMIN_PASSWORD` | set in the wizard | Sets the password of the `admin` account at every start (`_FILE` supported) |
| `WARREN_LOCAL_LOGIN` | - | Controller: `on` lets local users sign in with their password even while password sign-in is turned off under _Single sign-on_. For when the provider is down, see [Locked out](./troubleshooting.md#locked-out) |
| `WARREN_QUERY_LOG_SIZE` | 100000 on the controller, 20000 on nodes | Query log entries kept; older ones are deleted from the database too |
| `WARREN_UPDATE_CHECK` | on | Controller: looks for new releases on GitHub every 6 hours; `off` turns it off, see [Updates](./updates.md) |
| `WARREN_TELEMETRY` | on | Controller: `off` stops the anonymous [usage statistics](./telemetry.md), whatever the setting on the _Settings_ page says |
| `WARREN_LOG` | `info` | Log filter, e.g. `debug` |

Variables with `_FILE` support can also be read from a file, e.g. `WARREN_JOIN_TOKEN_FILE=/run/secrets/join` instead of the token itself.

`WARREN_ADMIN_PASSWORD`, `WARREN_LOCAL_LOGIN`, `WARREN_UPDATE_CHECK` and `WARREN_TELEMETRY` only matter on the controller: nodes have no web interface and keep no users. Single sign-on is set up in the web interface, see [Users and access](./users-and-access.md#single-sign-on).

## systemd-resolved

If systemd-resolved is running, port 53 on `127.0.0.53` is already taken. Set `WARREN_DNS_LISTEN` to the LAN address instead, e.g. `10.0.0.2:53`. See [Troubleshooting](./troubleshooting.md#port-53-is-already-in-use).
