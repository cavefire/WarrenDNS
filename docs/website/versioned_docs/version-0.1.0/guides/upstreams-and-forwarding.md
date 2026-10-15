---
title: Upstream resolvers and conditional forwarding
sidebar_label: Upstreams & forwarding
---

# Upstream resolvers and conditional forwarding

A node answers a query in this order:

1. Local [zones](zones-and-records.md), including the automatic PTR answers.
2. [Blocking](filtering.md): blocklists and your own rules.
3. Conditional forwarders, for the domains they cover.
4. The cache.
5. The upstream resolvers.

A conditional forwarder for a subdomain of a local zone wins over the zone. Blocking comes before forwarding, so a blocked name stays blocked in a forwarded domain too.

## Upstream resolvers

Upstream resolvers answer everything that isn't local, blocked or forwarded. The enabled upstream with the lowest priority is asked first; when it fails, the next one takes over. A new installation has two:

| Name | Protocol | Address | Priority |
| --- | --- | --- | --- |
| Cloudflare (DoH) | DNS-over-HTTPS | `https://1.1.1.1/dns-query` | 10 |
| Quad9 (DoT) | DNS-over-TLS | `9.9.9.9:853`, server name `dns.quad9.net` | 20 |

![Upstream resolvers](/img/upstreams.png)

### Adding an upstream

To add an upstream, click _Add upstream_ on _Upstream resolvers_ and fill in:

- _Name_, shown in the list and in the query log.
- _Protocol_: _DNS-over-HTTPS_, _DNS-over-TLS_, _Plain DNS (UDP)_ or _Plain DNS (TCP)_.
- _Priority_: lower is tried first.
- _Address_, depending on the protocol:
  - DNS-over-HTTPS: the full URL, e.g. `https://1.1.1.1/dns-query`. With an IP address in the URL, no lookup of the server's name is needed first.
  - DNS-over-TLS: an IP address and port, e.g. `9.9.9.9:853`. Port 853 is used if you leave it out. Also enter the _TLS server name_, the name in the server's certificate, e.g. `dns.quad9.net`.
  - Plain DNS: an IP address, optionally with `:port`, e.g. `192.168.1.1`. A truncated UDP answer is asked again over TCP.

To stop using an upstream without deleting it, turn off its toggle in the list or _Enabled_ in the editor. Without any enabled upstream, only local zones and forwarders answer.

DNS-over-HTTPS and DNS-over-TLS encrypt the queries between your nodes and the upstream. For encrypted DNS between your clients and the nodes, see [DNS over TLS](dns-over-tls.md).

### Failover and health

When an upstream doesn't answer within _Upstream timeout_ (_Settings → Resolver_, 2000 ms by default), the next one is asked. An upstream that failed is skipped for 15 seconds. If every upstream is failing, all of them are tried anyway.

The _Upstream and forwarder health_ card on the _Overview_ shows every upstream and forwarder server as the controller sees it: _Healthy_ or _Failing_, the average latency, and the number of queries and errors. Forwarder servers are listed as `domain -> server`.

### Related settings

Under _Settings → Resolver_:

- _DNSSEC_ asks the upstreams for DNSSEC and passes on their validation result (the AD flag). Use upstreams that validate, such as Cloudflare or Quad9.
- _Cache size_ is the number of answers every node keeps in its cache, 20,000 by default.
- _Upstream timeout_, see above.

## Conditional forwarding

A conditional forwarder sends a domain and all its subdomains to servers of your choice instead of the upstreams, for example an Active Directory domain to its domain controllers, or a lab domain to another DNS server.

To add one, click _Add forwarder_ on _Conditional forwarding_ and fill in:

- _Domain_: all names under it are forwarded, e.g. `corp.example.com`. A reverse zone like `10.in-addr.arpa` works too.
- _Servers_: one IP address per line, optionally with `:port`. They are tried in order; a server that fails is skipped for 15 seconds.
- _Comment_, shown in the list.

![Conditional forwarding](/img/forwarders.png)

_Forwarder negative TTL_ under _Settings → Resolver_ caps how long a "name does not exist" answer from a forwarder is cached, 60 seconds by default. New machines in the forwarded domain then resolve soon after they appear.

### Active Directory

For an Active Directory domain:

1. Add a forwarder for the AD domain (e.g. `corp.example.com`) with the domain controllers as servers.
2. If `_msdcs.corp.example.com` is a separate zone, add a forwarder for it too, and one for each reverse zone of your networks that the domain controllers hold.
3. Set the DNS forwarder of the domain controllers themselves to your WarrenDNS nodes.
4. Give clients the WarrenDNS nodes as DNS servers.

See also [Active Directory](../active-directory.md).

The [API](../api.md) manages upstreams and forwarders too.
