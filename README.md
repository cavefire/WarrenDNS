<p align="center">
  <img src="docs/images/banner.png" alt="WarrenDNS" width="100%">
</p>

WarrenDNS is a DNS server for home labs and small offices. It blocks ads and trackers, hosts your own zones, forwards company or Active Directory domains to the servers that own them, and runs on several machines as one cluster. You manage everything in one web interface, and every host answers with the same configuration, so clients keep resolving when one host goes down. It is a single static binary for Linux on x86 and ARM, released under the MIT license.

**Documentation: <https://docs.warrendns.net>**

![Overview with queries, blocked queries and node status](docs/images/dashboard.png)

## Features

- **Blocking:** hosts, Adblock-style and domain lists, your own allow and block rules, and different policies per network or device. [Filtering](https://docs.warrendns.net/docs/guides/filtering)
- **Local zones:** all common record types, automatic PTR answers, zone file import and export, and import from another DNS server. [Zones & records](https://docs.warrendns.net/docs/guides/zones-and-records)
- **Split DNS:** override zones answer some names of a public domain locally and resolve the rest upstream. [Override zones](https://docs.warrendns.net/docs/guides/override-zones)
- **Forwarding:** upstreams over DNS over HTTPS, DNS over TLS, UDP and TCP, and conditional forwarding, e.g. for Active Directory. [Upstreams & forwarding](https://docs.warrendns.net/docs/guides/upstreams-and-forwarding)
- **DNS over TLS for clients:** every host has its own key and certificate, from Let's Encrypt or your own CA. [DNS over TLS](https://docs.warrendns.net/docs/guides/dns-over-tls)
- **Cluster:** one controller, any number of nodes, mutual TLS between them. Nodes keep answering when the controller is down. [Clustering](https://docs.warrendns.net/docs/clustering)
- **Operations:** query log and lookup tool, users with OpenID Connect, API tokens, audit log, backups, a built-in updater and Prometheus metrics. [Users & access](https://docs.warrendns.net/docs/users-and-access), [Updates](https://docs.warrendns.net/docs/updates)

## Quick start

On every host, with Docker Compose:

```sh
docker compose -f deploy/compose.yml up -d
```

Open `https://<host>:8443`. On the first host choose _Create a new cluster_, on every other host _Join an existing cluster_. Then give your clients the addresses of all hosts as DNS servers. The [first steps](https://docs.warrendns.net/docs/first-steps) walk you through it.

Other ways to install: [.deb and .rpm packages](https://docs.warrendns.net/docs/installation/packages), [Docker](https://docs.warrendns.net/docs/installation/docker), [from source](https://docs.warrendns.net/docs/installation/from-source).

To try it on one machine, `docker compose up -d --build` in this repository starts a controller and a node, see [Docker Compose](https://docs.warrendns.net/docs/installation/docker-compose).

## Documentation

- [Introduction](https://docs.warrendns.net/docs/intro): how WarrenDNS works
- [Configuration](https://docs.warrendns.net/docs/configuration): environment variables
- [API](https://docs.warrendns.net/docs/api): everything the web interface does, over REST
- [Troubleshooting](https://docs.warrendns.net/docs/troubleshooting)
- [Usage statistics](https://docs.warrendns.net/docs/telemetry): what is sent, and how to turn it off with `WARREN_TELEMETRY=off`

## Development

```sh
cargo test
cd web && npm ci && npm run build && cd .. && cargo build --release
```

Running a development instance, the end-to-end tests and the screenshot tool are described in [Development](https://docs.warrendns.net/docs/development). The logo and banners are drawn in Adobe Illustrator, the sources (`.ai`) are in [docs/design](docs/design).

## Use of AI

The core of WarrenDNS is hand-written. AI was used for:

- most of the documentation, including this README
- cleaning up code and adjusting comments
- designing the web interface and the documentation website
- writing most of the tests

Every AI-assisted change was reviewed on its own before it was merged.

## License

MIT, see [LICENSE](LICENSE).
