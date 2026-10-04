---
title: Override zones
sidebar_label: Override zones
---

# Override zones

A zone normally answers its whole domain: a name without records in the zone doesn't exist. That is what you want for `home.lan`, but not for a public domain whose DNS is hosted elsewhere, for example at Cloudflare, where only some names should lead to addresses in your LAN.

A zone in override mode only answers what it has records for. Everything else is looked up as if the zone didn't exist:

| Query | Answered from |
| --- | --- |
| a name and type with records in the zone, wildcards included | the zone |
| a name without records in the zone | the upstreams, or a forwarder |
| another type of a name in the zone, e.g. MX or TXT when the zone only has an A record | the upstreams |
| the zone's SOA and NS | the upstreams |
| a CNAME in the zone that leads to a name the zone doesn't answer | the CNAME from the zone, the rest of the chain from upstream |

![An override zone](/img/override-zone.png)

## Setting up an override zone

To add one, click _Add zone_ on _Zones & records_, enter the domain and choose _Override: only some names_ as _Mode_. To switch an existing zone, change _Mode_ on its _Zone settings_ tab. Zones in override mode are marked _Override_ in the zone list and on the zone page. Reverse zones are always authoritative.

Then add records for the names that should lead into your LAN, as in any [zone](zones-and-records.md).

## Example

`example.com` is hosted at Cloudflare. In the LAN, the domain itself and all its subdomains should lead to the reverse proxy at `10.0.0.20`, except `mail`, and the mail records should stay as they are:

| Name | Type | Content |
| --- | --- | --- |
| `@` | A | `10.0.0.20` |
| `*` | A | `10.0.0.20` |
| `mail` | CNAME | `webmail.other.net` |

- `example.com`, `www.example.com` and every other name: A `10.0.0.20` from the zone.
- `mail.example.com`: CNAME `webmail.other.net` from the zone, its address from upstream.
- MX, TXT (SPF, DMARC, verification records) and `_dmarc.example.com`: from Cloudflare, because the zone has no records of those types.
- AAAA: from Cloudflare. If the domain has public IPv6 addresses, add AAAA records to the zone too, otherwise clients may prefer the public IPv6 address.

A wildcard answers every name that has no records of its own in the zone. So a name that Cloudflare points somewhere else, such as another server or an external service, has to be excluded with an [UPSTREAM record](#upstream-records). Without the wildcard, only the names you add are overridden and all others resolve as they do on the internet.

To keep the reverse lookup of the LAN address as it is, turn off _Answer PTR automatically_ on these records.

## UPSTREAM records

An UPSTREAM record has no content. It says that a name is always looked up by the forwarders and upstreams, in either zone mode. It wins over a wildcard and over the zone's other records, so the name resolves as it does on the internet without copying its address into the zone.

To add one, click _Add record_, choose the type _UPSTREAM_ and enter the name.

| Name | Type |
| --- | --- |
| `*` | A `10.0.0.20` |
| `vpn` | UPSTREAM |
| `*.cdn` | UPSTREAM |

- `vpn.example.com`: every type from Cloudflare, even though `*` would answer it.
- `x.cdn.example.com`, `y.cdn.example.com`: from Cloudflare. A wildcard UPSTREAM sends every name below it upstream that has no records of its own; `cdn.example.com` itself still follows the zone.
- A CNAME in the zone that points to an UPSTREAM name is answered from the zone, the rest of the chain from upstream.

In an authoritative zone this keeps a single name out of your local zone, for example a public service under `home.example.com`. An UPSTREAM record can't share its name with other records. Zone exports list it as a comment, since zone files have no such type.

## Forwarders inside a zone

A [conditional forwarder](upstreams-and-forwarding.md#conditional-forwarding) for a subdomain wins over the zone. With a forwarder for `ad.example.com`, names under it go to the domain controllers even though the zone has a wildcard.
