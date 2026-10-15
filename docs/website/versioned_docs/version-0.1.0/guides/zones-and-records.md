---
title: Zones and records
sidebar_label: Zones & records
---

# Zones and records

A zone holds the records of one domain, for example `home.lan`. Every node answers the zones itself, and a change reaches all nodes within a second. Zones are on the _Zones & records_ page; select a zone to see its records.

![A zone with its records](/img/zone.png)

## Adding a zone

To add a zone, click _Add zone_ on _Zones & records_, enter the _Domain_ (e.g. `home.lan`, `lab.example.com` or `corp.internal`) and choose the _Mode_:

- _Authoritative: the whole domain_ answers every name in the domain. A name without records in the zone doesn't exist. This is the default and what you want for a local domain.
- _Override: only some names_ answers only the names and types you add and looks up everything else as if the zone didn't exist. Use it to point single names of a public domain at addresses in your LAN, see [Override zones](override-zones.md).

You can change the mode later on the zone's _Zone settings_ tab.

## Adding records

To add a record, open the zone, click _Add record_, choose the _Type_ and fill in _Name_ and the content. _Name_ is relative to the zone: `nas` in `home.lan` is `nas.home.lan`, and `@` (or an empty name) is the zone itself. Save with _Save_ or Enter.

| Type | Content |
| --- | --- |
| A | _IPv4 address_ |
| AAAA | _IPv6 address_ |
| CNAME | _Target_, a name. Not allowed at `@`. |
| MX | _Mail server_ and _Priority_ |
| TXT | _Content_, up to 4000 characters |
| SRV | _Priority_, _Weight_, _Port_ and _Target_. The name looks like `_ldap._tcp`. |
| NS | _Nameserver_ |
| PTR | _Domain name_ |
| CAA | _Flags_, _Tag_ (`issue`, `issuewild` or `iodef`) and _Value_ |
| UPSTREAM | none: the name is always looked up upstream, see [UPSTREAM records](override-zones.md#upstream-records) |

The type of a saved record can't be changed; delete it and add a new one instead.

### Names as targets

For CNAME, MX, SRV, NS and PTR the content is a name. A single label without a dot is a name in the zone, like in a zone file: `nas` as the target of a CNAME in `home.lan` means `nas.home.lan`. A name with a dot is used as it is, with or without a trailing dot. To point at a single-label name outside the zone, add the trailing dot (`nas.`). `@` means the zone itself.

### Wildcards

A name like `*` or `*.dev` answers every name below it that has no records of its own, e.g. `*.dev` answers `app.dev.home.lan`. The `*` has to be the first label; `a.*.dev` is refused.

### Rules for a name

A name can have one CNAME, and a CNAME can't share its name with other records. An UPSTREAM record can't share its name with other records either. The same record twice is refused.

### TTL

_TTL_ is how long clients may cache the answer. _Auto_ uses _Default record TTL_ under _Settings → Resolver_ (5 minutes unless you change it), so you can change it for all records at once. The API also takes any value from 30 to 604800 seconds.

_Comment (optional)_ is shown in the table and never served in DNS.

## Editing and deleting records

To change a record, click _Edit_ on its row. The editor also has _Delete_.

To delete several records at once, select them with the checkboxes and click _Delete_ with the number of records. Clients stop getting the answer once their cached copy expires.

Use the search field (name, content or comment) and the type filter to find records in a large zone.

## Reverse lookups

WarrenDNS answers PTR queries for the addresses of your A and AAAA records by itself, so `192.168.1.10` resolves back to `nas.home.lan` without a reverse zone. The _Reverse_ column shows _Auto PTR_ for these records. To leave out an address, turn off _Answer PTR automatically_ in the record editor; the column then shows _Off_. Wildcard records get no PTR.

You only need a reverse zone to add PTR records by hand or to answer a whole reverse range. To add one, click _Add zone_, choose _Reverse zone_ and enter the _Network_: an IPv4 network with /8, /16 or /24, or an IPv6 prefix whose length is a multiple of 4. `192.168.1.0/24` creates `1.168.192.in-addr.arpa`. Inside a reverse zone, a PTR or CNAME you add wins over the automatic PTR for that address, and an address that several records share gets the automatic PTR of only one of them.

Reverse zones are always authoritative.

## Zone settings

The _Zone settings_ tab has the _Mode_ (not for reverse zones), a _Comment_ and the start of authority (SOA):

| Field | New zones get |
| --- | --- |
| _Primary nameserver_ | `ns1.<zone>` |
| _Responsible person (e-mail)_ | `hostmaster.<zone>` |
| _Refresh_ | 3600 seconds |
| _Retry_ | 600 seconds |
| _Expire_ | 604800 seconds |
| _Negative TTL_ | 300 seconds, how long a "name does not exist" answer is cached |

The serial increases with every change by itself.

To delete a zone with all its records, click _Delete zone_ at the bottom of the tab. The audit log keeps a copy.

## Importing and exporting

The _Import & export_ tab moves records in and out of a zone. Imported records that already exist in the zone are skipped.

### From another DNS server

To copy a zone from the server that hosts it today, enter the _DNS server_ (a name or IP address, optionally with `:port`) under _Import from a DNS server_, choose the _Method_ and click _Read records_:

- _Zone transfer, else scan common names_ tries a zone transfer (AXFR) first, which returns every record. Most providers refuse it; then it scans.
- _Zone transfer (AXFR) only_
- _Scan common names only_ asks for the zone itself and about 150 common names: mail, autodiscover, DKIM selectors, DMARC, SRV records and more. It detects wildcards, so a wildcard isn't imported once for every name.

You see the records before anything is saved. Records of types WarrenDNS doesn't support are left out, and records that are already in the zone are marked _Already in zone_. Select the ones you want and click _Import … records_.

### Zone files

To import a zone file, paste it under _Import a zone file_ or load it with _Choose file_, then click _Import records_. Relative names are read against the zone, and SOA records are ignored.

To export, click _Export zone file_. You get a standard BIND zone file. UPSTREAM records are written as comments, since zone files have no such type.

The [API](../api.md#zones-and-records) does all of this too.
