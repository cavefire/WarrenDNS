---
title: First steps
---

# First steps

This walkthrough assumes you have installed WarrenDNS and created a cluster in the [setup wizard](./setup-wizard.md). Sign in on the controller at `https://<controller>:8443` as `admin`.

Out of the box the cluster already resolves names: it sends queries to Cloudflare (DNS over HTTPS) and Quad9 (DNS over TLS), and blocking is on but has no lists yet. Answers go only to clients in private networks (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10`, `fc00::/7`, `fe80::/10` and loopback). Change that under _Settings → Allowed networks_ if your clients use other addresses.

## Create a zone

1. Open _Zones & records_ and click _Add zone_.
2. Enter the domain, for example `home.lan`, and leave _Mode_ at _Authoritative: the whole domain_. Click _Add zone_.

An authoritative zone answers every name in the domain: names you don't add don't exist. To answer only some names of a domain that is hosted elsewhere, use an [override zone](./guides/override-zones.md) instead.

## Add records

1. Open the zone and click _Add record_.
2. Choose the type, e.g. `A`, enter the name (`nas`, or `@` for the domain itself) and the IPv4 address. Click _Save_.

`nas.home.lan` now resolves to that address on every host, and the reverse lookup of the address answers `nas.home.lan`, because _Answer PTR automatically_ is on for A and AAAA records. Try it with `dig @<host> nas.home.lan`, or under _Lookup tool_.

For CNAME, MX, SRV, NS and PTR targets, a single name like `nas` is read as a name in the zone (`nas.home.lan`); a name with a dot is used as it is. See [Zones and records](./guides/zones-and-records.md) for all record types and for importing existing zones.

## Point clients at the cluster

Give your clients the addresses of the hosts as DNS servers, usually through DHCP (option 6). List every host that answers DNS, so clients can switch to another one when one is down. Clients with a static configuration need the addresses entered by hand.

To check that a client uses the cluster, open _Query log_: its queries show up there within a few seconds, with the client address and the host that answered in the _Node_ column.

## Add a node

A second host keeps DNS working while the first one is down or updating.

1. Install WarrenDNS on the new host and open `https://<new host>:8443`.
2. Choose _Join an existing cluster_, give the host a name of its own and enter the controller's address, e.g. `https://10.0.0.2:8443`.
3. You are sent to the controller. Sign in and approve the request if both screens show the same codes.

The node gets the whole configuration within a few seconds and appears under _Nodes_. Add its address to the DNS servers of your clients. To add nodes without the wizard, use the join token, see [Automated deployments](./setup-wizard.md#automated-deployments).

## Next steps

- Subscribe to blocklists under _Blocklists_, see [Filtering](./guides/filtering.md).
- Send a domain such as your Active Directory domain to its own servers under _Conditional forwarding_, see [Running next to Active Directory](./active-directory.md).
- Choose which hosts answer plain DNS and DNS over TLS, see [Nodes and protocols](./guides/nodes-and-protocols.md).
- Add users for your colleagues, see [Users and access](./users-and-access.md).
