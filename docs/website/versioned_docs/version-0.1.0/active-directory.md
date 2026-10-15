---
title: Active Directory
---

# Running next to Active Directory

Your domain controllers stay authoritative for the AD domain. WarrenDNS answers your clients and sends everything about the AD domain to the domain controllers.

1. Under _Conditional forwarding_, add a forwarder for the AD domain, e.g. `corp.example.com`, with the domain controllers' addresses under _Servers_. It covers every name below the domain, `_msdcs.corp.example.com` and the SRV records included.
2. In a child domain, add a forwarder for `_msdcs.<forest root>` too, which lives in the forest root domain. If the domain controllers hold reverse zones of your networks, add forwarders for them as well, e.g. `1.168.192.in-addr.arpa`.
3. On the domain controllers, set the DNS forwarders to the addresses of your WarrenDNS hosts, so they resolve names outside AD through the cluster.
4. Give your clients the WarrenDNS hosts as DNS servers, the domain-joined ones too.

The domain controllers have to be in an allowed network (_Settings → Allowed networks_) to use the cluster as their forwarder.

A forwarder for a name inside one of your own zones wins over the zone, so an AD domain can be a subdomain of a zone you host in WarrenDNS.

When a machine joins the domain, its name doesn't exist for a moment. WarrenDNS caches such "name does not exist" answers from forwarders for at most 60 seconds, so new machines resolve quickly. Change it under _Settings → Forwarder negative TTL_.

The forwarders are tried in the order you entered them; a server that fails is skipped for 15 seconds. See [Upstreams and forwarding](./guides/upstreams-and-forwarding.md).
