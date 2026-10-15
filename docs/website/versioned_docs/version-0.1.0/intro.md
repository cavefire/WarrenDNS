---
slug: /intro
sidebar_position: 1
title: Introduction
---

# WarrenDNS

WarrenDNS is a DNS server for home labs and small offices. It resolves and caches names for your clients, hosts your own zones, blocks ads and trackers, and forwards domains such as an Active Directory domain to the servers that own them. You run it on one or more hosts as a cluster and manage it in one web interface.

![Overview with queries, blocked queries and the hosts of the cluster](/img/dashboard.png)

## How it works

There is one binary. On every host it is either the controller or a node:

- The controller holds the configuration, runs the web interface and the API, and answers DNS like any other host.
- A node answers DNS with the configuration it gets from the controller. It has no web interface of its own; its web port sends browsers to the controller.

![How the cluster works](/img/cluster.png)

Every change you save on the controller gets a new version number. Nodes keep a request open to the controller and receive each new version within about a second. Every 5 seconds they send back their status, counters and query log, so the overview and the query log show the whole cluster.

Each node keeps the last configuration on disk. When the controller is down, the nodes go on answering DNS with it, and they keep up to 20,000 query log entries until they can send them again. You can't change the configuration until the controller is back. Blocklists are downloaded by every host itself, so they keep being refreshed too.

The nodes connect to the controller, never the other way round, over mutual TLS on the controller's web port. See [Clustering](./clustering.md) for the details.

## What it does

- Your own zones with A, AAAA, CNAME, MX, TXT, SRV, NS, PTR and CAA records, wildcards and automatic PTR answers. Import zone files, or pull a zone from another DNS server. See [Zones and records](./guides/zones-and-records.md).
- [Override zones](./guides/override-zones.md): answer some names of a domain hosted elsewhere with addresses in your LAN, and everything else as on the internet.
- Upstream resolvers over DNS over HTTPS, DNS over TLS, UDP or TCP, and conditional forwarding for single domains. See [Upstreams and forwarding](./guides/upstreams-and-forwarding.md).
- Blocking with hosts files, Adblock-style and plain domain lists, your own allow and block rules, and different rules per network or client. See [Filtering](./guides/filtering.md).
- A query log of the whole cluster, and a lookup tool that shows every step of a query. See [Query log and lookup](./guides/query-log-and-lookup.md).
- [DNS over TLS](./guides/dns-over-tls.md) for your clients, with a certificate for every host from Let's Encrypt or your own CA.
- Local users and single sign-on with OpenID Connect, API tokens, an audit log, backups, Prometheus metrics on every host, and updates from the web interface.

## Where to start

1. Install WarrenDNS on every host: as a [deb or rpm package](./installation/packages.md), with [Docker](./installation/docker.md) or [Docker Compose](./installation/docker-compose.md), or [built from source](./installation/from-source.md).
2. Go through the [setup wizard](./setup-wizard.md) on the first host to create the cluster, then on every other host to join it.
3. Follow [First steps](./first-steps.md) to add a zone and point your clients at the cluster.
