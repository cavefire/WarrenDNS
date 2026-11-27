---
title: API
---

# API

The UI uses the same REST API, so anything you can click is available under `/api/`. The API runs on the controller only, on its web port.

```sh
TOKEN=wdns_3q2F...                      # created under Users & groups
API=https://dns1.example.lan:8443

curl -k -H "Authorization: Bearer $TOKEN" $API/api/zones
curl -k -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"name":"printer","type":"A","content":"192.168.1.50"}' $API/api/zones/<zone-id>/records
```

`-k` is there because of the self-signed certificate. Leave it out once the web port serves a trusted certificate: the [host's certificate](guides/dns-over-tls.md#web-interface), or your own with `WARREN_TLS_CERT` and `WARREN_TLS_KEY`.

## Authentication

There are two ways to authenticate:

- **API tokens**: `Authorization: Bearer wdns_...`. Create them under _Users & groups_ or with `POST /api/tokens`. The secret is shown once; the controller only keeps its hash. Each token has permissions and groups like a user, and records when it was last used.
- **Session cookie**: what the browser uses. `POST /api/auth/login` sets the `warrendns_session` cookie (HttpOnly, Secure, SameSite=Lax, valid for 12 hours). Requests with the cookie that change something (anything but `GET`) also need an `X-Requested-With` header with any value. A cross-site page can't send that header, so this protects against CSRF. Token requests don't need it.

```sh
curl -k -c cookies.txt -H 'content-type: application/json' -H 'X-Requested-With: curl' \
  -d '{"username":"admin","password":"..."}' $API/api/auth/login
curl -k -b cookies.txt $API/api/auth/me
```

| Method and path | Auth | What it does |
| --- | --- | --- |
| `GET /api/auth/config` | none | What the sign-in page shows: `{"oidc": true, "provider_name": "Authentik", "local_login": false}`. `oidc` is true while single sign-on is on, `local_login` while password sign-in works. |
| `POST /api/auth/login` | none | `{"username", "password"}`. Sets the session cookie and answers the caller like `GET /api/auth/me`. 401 for a wrong password, 403 while password sign-in is turned off, 429 after too many failures (see below). |
| `POST /api/auth/logout` | cookie | Ends the session, clears the cookie, 204. Needs the `X-Requested-With` header like other cookie requests. |
| `GET /api/auth/me` | any | The caller: `{"name": "tom", "via": "local", "permissions": ["cluster_viewer"], "zones": {"77b03520c94049ea": "manage"}}`. `via` is `local`, `oidc` or `token`. `zones` has the levels the caller's groups give, by zone id. |
| `GET /api/auth/account` | any | The caller's own details: `name`, `via`, `created_at` (local users), `permissions`, `groups` (each with `id`, `name`, `description` and `zones` as `{"id", "name", "level"}`), `sso_groups` (what the provider sent) and `can_change_password` |
| `PUT /api/auth/password` | local user | `{"current_password": "...", "new_password": "..."}`: change your own password. 204 with a new session cookie; other sessions of the user end. 400 for a wrong current password (counted like a failed sign-in) or a too short one, 403 for single sign-on users, tokens and while password sign-in is turned off. |
| `GET /api/auth/oidc/login` | none | Redirects to the identity provider |
| `GET /api/auth/oidc/callback` | none | Where the provider sends the browser back. Sets the session cookie and redirects to `/`, or to `/login?error=...` |
| `GET /api/auth/oidc` | user admin | The single sign-on settings, see below |
| `PUT /api/auth/oidc` | user admin | Change the single sign-on settings, see below |

Failed sign-ins are limited per client address and per user name: 5 within 15 minutes are free, then each failure blocks further attempts for 30 seconds, doubling up to 15 minutes. A blocked attempt gets 429 with a `Retry-After` header (seconds) and `{"error": "too many failed sign-ins, try again in 30 seconds"}`. Failed single sign-on callbacks count for the address.

### Single sign-on settings

`GET /api/auth/oidc` answers:

```json
{
  "enabled": true,
  "provider_name": "Authentik",
  "issuer": "https://auth.example.com/application/o/warrendns/",
  "client_id": "warrendns",
  "client_secret_set": true,
  "redirect_url": "https://dns1.example.lan:8443/api/auth/oidc/callback",
  "suggested_redirect_url": "https://dns1.example.lan:8443/api/auth/oidc/callback",
  "groups_claim": "groups",
  "permission_groups": {
    "cluster_admin": ["dns-admins"],
    "user_admin": ["dns-admins"],
    "zone_admin": ["dns-admins"],
    "cluster_viewer": ["it-staff"]
  },
  "everyone_viewer": false,
  "local_login": true,
  "local_login_forced": false
}
```

The client secret itself is never returned, `client_secret_set` says whether one is stored. `suggested_redirect_url` is built from the controller address for browsers or the address of the request. `local_login_forced` is true while `WARREN_LOCAL_LOGIN=on` is set.

`PUT /api/auth/oidc` takes the same fields without the read-only ones (`client_secret_set`, `suggested_redirect_url`, `local_login_forced`), plus `client_secret`. Leave `client_secret` out, `null` or empty to keep the stored one. Fields you leave out get their defaults. Before it saves, the controller reads the provider's discovery document; if that fails, the answer is 400 and nothing is saved, except that password sign-in is turned back on if it was off. Turning password sign-in off (`local_login` from `true` to `false`) is only allowed for a user admin signed in through single sign-on, not with a password or a token. With `"enabled": false` single sign-on is turned off and password sign-in on. The answer is the same as for `GET`. Changes are in the audit log without the secret. `admin_groups` and `viewer_groups` of older versions are still accepted and turned into `permission_groups`.

```sh
curl -k -X PUT -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"enabled":true,"provider_name":"Authentik","issuer":"https://auth.example.com/application/o/warrendns/","client_id":"warrendns","client_secret":"...","redirect_url":"https://dns1.example.lan:8443/api/auth/oidc/callback","permission_groups":{"cluster_admin":["dns-admins"],"user_admin":["dns-admins"],"zone_admin":["dns-admins"]},"local_login":true}' \
  $API/api/auth/oidc
```

## Permissions

Users and tokens have the permissions `cluster_admin`, `cluster_viewer`, `user_admin` and `zone_admin`; groups give zone levels `view`, `edit` and `manage`. See [Users and access](./users-and-access.md#permissions-and-groups) for what each means.

| Endpoints | Read | Change |
| --- | --- | --- |
| Settings, forwarders, upstreams, blocklists, rules, client rules, TLS, listeners, nodes, updates, join requests | `cluster_viewer` | `cluster_admin` |
| Query log, statistics, lookup | `cluster_viewer` | |
| Signing requests of the hosts (`GET /api/tls/hosts/{host}/csr`), backup (`GET /api/backup`) | `cluster_admin` | |
| Restore (`POST /api/restore`) | | `cluster_admin` and `zone_admin` |
| `GET /api/zones` | any, lists the zones the caller can see | |
| `POST /api/zones` | | `zone_admin` |
| A zone, its records, export | level `view` | records and import: `edit`; zone settings and delete: `manage` |
| Users, tokens, groups, single sign-on | `user_admin` | `user_admin` |
| Audit log | `cluster_viewer` or `user_admin` | |

`cluster_admin` includes `cluster_viewer`. `cluster_viewer` gives `view` and `zone_admin` gives `manage` on every zone. A caller without the permission gets 403 with the permission it needs, e.g. `{"error": "this needs the Cluster admin permission"}`. A zone the caller can't see answers 404, one with too low a level 403.

## Errors and status codes

Errors have a 4xx or 5xx status and a JSON body:

```json
{ "error": "zone example.com already exists" }
```

This also goes for requests the server can't read at all: a body that isn't JSON (400), a missing `content-type: application/json` (415), or a field with the wrong type or a number that doesn't fit (422).

| Status | When |
| --- | --- |
| 200 | OK, with a JSON body (the created or changed object for most `POST` and `PUT`) |
| 202 | Accepted, runs in the background (blocklist refresh, update of a host) |
| 204 | OK, no body (deletes, logout, user update) |
| 400 | The request was understood but refused: validation errors |
| 401 | Not signed in, wrong password, invalid token |
| 403 | Missing permission or zone level, a cookie request without `X-Requested-With`, or a password sign-in or password change while password sign-in is turned off |
| 404 | Object not found, also for an id in the path that doesn't exist |
| 415 | JSON body without `content-type: application/json` |
| 422 | Body doesn't match the expected shape |
| 429 | Too many failed sign-ins, see `Retry-After` |
| 500 | Saving failed on the server; the details are in its log, not in the answer |
| 502 | `POST /api/zones/{id}/fetch`: the other DNS server failed |

## Zones and records

| Method and path | Needs | What it does |
| --- | --- | --- |
| `GET /api/zones` | any | The zones the caller can see: `id`, `name`, `comment`, `records` (count), `serial`, `reverse`, `mode`, `updated_at` |
| `POST /api/zones` | zone admin | `{"name": "home.lan", "comment": "", "mode": "authoritative"}`, answers the zone |
| `GET /api/zones/{id}` | zone: view | The zone with its SOA values and all `records` |
| `PATCH /api/zones/{id}` | zone: manage | Change any of `comment`, `primary_ns`, `admin_email`, `refresh`, `retry`, `expire`, `minimum_ttl`, `mode`. Fields you leave out stay. |
| `DELETE /api/zones/{id}` | zone: manage | Delete the zone and its records, 204 |
| `POST /api/zones/{id}/records` | zone: edit | Add a record, answers it with its `id` |
| `PUT /api/zones/{id}/records/{rid}` | zone: edit | Replace a record |
| `DELETE /api/zones/{id}/records/{rid}` | zone: edit | Delete a record, 204 |
| `POST /api/zones/{id}/records/bulk-delete` | zone: edit | `{"ids": ["...", "..."]}`, answers `{"deleted": 2}` |
| `POST /api/zones/{id}/records/batch` | zone: edit | `{"records": [...], "source": "my script"}`: add many records at once (up to 50,000), duplicates are skipped. Answers `{"added", "duplicates"}`. |
| `GET /api/zones/{id}/export` | zone: view | The zone as a zone file (`text/plain`) |
| `POST /api/zones/{id}/import` | zone: edit | Body: a zone file with `content-type: text/plain`, or JSON `{"text": "..."}`; other content types get 415. Answers `{"added", "duplicates", "skipped"}` (`skipped`: record types WarrenDNS doesn't support). SOA is ignored. |
| `POST /api/zones/{id}/fetch` | zone: edit | `{"server": "ns1.provider.net", "method": "auto"}`: read the zone from another server (`axfr`, `scan` or `auto` = transfer, else scan). Saves nothing: answers `method`, `server`, `note`, `skipped` and `records` (each with `exists`) to review and send to `/records/batch`. See [Importing zones](guides/zones-and-records.md#importing-and-exporting). |

A record:

```json
{
  "name": "nas",
  "type": "A",
  "content": "192.168.1.10",
  "ttl": 0,
  "comment": "Synology",
  "no_ptr": false
}
```

`name` is relative to the zone, `@` is the zone itself. `type` is one of `A`, `AAAA`, `CNAME`, `MX`, `TXT`, `SRV`, `NS`, `PTR`, `CAA` and `UPSTREAM`. `ttl` 0 means the default record TTL from the settings. `priority` is used by MX and SRV, `weight` and `port` by SRV, `flags` and `tag` (`issue`, `issuewild`, `iodef`) by CAA. `no_ptr` turns off the automatic PTR answer of an A or AAAA record. Every field has a default, so you only send the ones the type needs.

A zone has a `mode`: `authoritative` (the default) or `override` (see [Override zones](guides/override-zones.md)). Set it when you create the zone or change it later:

```sh
curl -k -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"name":"example.com","mode":"override"}' $API/api/zones
curl -k -X PATCH -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"mode":"authoritative"}' $API/api/zones/<zone-id>
```

Reverse zones (`in-addr.arpa`, `ip6.arpa`) are always `authoritative`: `override` is rejected for them.

Targets of CNAME, MX, SRV, NS and PTR records: a single name without a dot is a name in the zone (`www` in `example.com` means `www.example.com`), `@` is the zone itself, and anything with a dot is used as it is (`www.example.com`, `server.other.net`). End a single name with a dot to point outside the zone (`nas.`). The record editor works the same way. Zone file imports read relative names against the zone as usual, so `www.example.com` without a trailing dot means `www.example.com.example.com` there.

Records with type `UPSTREAM` have no content and no TTL. Content and TTL you send are ignored:

```json
{ "name": "vpn", "type": "UPSTREAM" }
```

## Upstreams, forwarders, blocklists, rules, client rules

These five lists work the same way:

| Method and path | Needs | What it does |
| --- | --- | --- |
| `GET /api/<list>` | cluster viewer | All entries |
| `POST /api/<list>` | cluster admin | Add an entry. The `id` is generated, answers the entry. |
| `PUT /api/<list>/{id}` | cluster admin | Change the entry: the fields you send replace the stored ones, the others stay. Answers the entry |
| `DELETE /api/<list>/{id}` | cluster admin | Delete it, 204 |

| List | Fields |
| --- | --- |
| `upstreams` | `name`, `protocol` (`https`, `tls`, `udp`, `tcp`), `address` (DoH URL, or IP with optional port), `server_name` (DoT certificate name), `priority` (lower is tried first), `enabled` |
| `forwarders` | `domain`, `servers` (IPs with optional port), `enabled`, `comment` |
| `blocklists` | `name`, `url`, `enabled` |
| `rules` | `action` (`allow` or `block`), `pattern` (`example.com` with its subdomains, `\|example.com` only that name), `enabled`, `comment` |
| `client-rules` | `name`, `match` (IP or CIDR), `blocking_enabled`, `blocklists` (ids; empty means all), `paused_until`, `comment` |

```sh
curl -k -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"domain":"corp.example.com","servers":["10.0.0.10","10.0.0.11"],"enabled":true}' \
  $API/api/forwarders
```

Blocklists also have:

| Method and path | Needs | What it does |
| --- | --- | --- |
| `GET /api/blocklists/status` | cluster viewer | Per list: `id`, `name`, `rules` (count), `updated_at`, `error` |
| `POST /api/blocklists/refresh` | cluster admin | Download all lists again now, 202 |

## Settings and blocking

| Method and path | Needs | What it does |
| --- | --- | --- |
| `GET /api/settings` | cluster viewer | The cluster settings |
| `PUT /api/settings` | cluster admin | Change the settings you send, answers all of them |
| `POST /api/blocking/pause` | cluster admin | `{"minutes": 10}` pauses blocking on every node, `{"minutes": 0}` resumes. Answers the settings. |

The settings: `allowed_networks`, `rate_limit_qps`, `rate_limit_burst`, `blocking_enabled`, `blocking_paused_until`, `block_mode` (`null` or `nxdomain`), `blocked_ttl`, `blocklist_refresh_hours`, `dnssec`, `cache_size`, `upstream_timeout_ms`, `forwarder_negative_ttl`, `default_ttl` and `telemetry`. `PUT` changes only the fields in the body, e.g. `{"cache_size": 50000}`; the others keep their value. A field is replaced as a whole: `allowed_networks` takes the complete new list. Some values are clamped (`upstream_timeout_ms` 200 to 10000, `blocklist_refresh_hours` 1 to 720).

The settings response also contains the protocol and certificate settings, but `PUT /api/settings` doesn't change those. Use the endpoints below.

## Protocols per host

`GET /api/listeners` (viewer) returns the default and every known host. `PUT /api/listeners` (admin) sets what each host serves, the same as _Nodes → Protocols & web port_:

```json
{
  "default": { "dns": true, "dot": false, "web": "redirect" },
  "hosts": {
    "dns1": { "dns": true, "dot": true, "web": "redirect" },
    "dns2": { "dns": false, "dot": true, "web": "off" }
  }
}
```

`dns` is plain DNS on port 53, `dot` is DNS over TLS on port 853. `web` is what a node's web port does: `redirect`, `warn` (notice, then redirect) or `off`. The controller always serves the web interface and ignores `web`. `hosts` replaces the whole list: a host that isn't in it follows `default`.

In the response every host has `own` (its own setting, or `null`), `effective` (what it should serve), `dns` and `dot` (what it reports it is listening on) and `online`.

## TLS certificates

Every host has its own key and certificate, see [DNS over TLS](guides/dns-over-tls.md#certificates). The API never takes or returns a private key. Reading needs Cluster viewer, everything else Cluster admin.

| Method and path | What it does |
| --- | --- |
| `GET /api/tls` | Everything the _TLS certificates_ page shows: `certificates` (per host: `names`, `own_names`, `certificate` with names, issuer, validity, fingerprint and source or `null`, `csr` with the names of its latest signing request, `serving`, `online` and the Let's Encrypt status in `acme`), `names`, `acme`, `web`, `legacy` (the shared certificate of older versions while it is still around), `listen` (the controller's DoT addresses) and `hosts` like in `/api/listeners`. |
| `PUT /api/tls/names` | `{"shared": ["dns.example.com"], "hosts": {"dns2": ["dns2.example.com"]}}`: the names on every host's certificate and the ones only on a host's. Up to 20 names per certificate, wildcards allowed. |
| `GET /api/tls/hosts/{host}/csr` | The host's certificate signing request (PEM, `application/pkcs10`), to get it signed by your own CA. 404 until the host has names and has sent one. |
| `PUT /api/tls/hosts/{host}/certificate` | `{"chain_pem": "..."}`: the certificate your CA signed from that request, followed by the intermediates. Refused if it isn't for the host's key, isn't valid yet, or has more than 5 certificates or 64 KB. Answers the certificate's details and a `warning` when its names aren't the host's. Let's Encrypt leaves a host with an uploaded certificate alone. |
| `DELETE /api/tls/hosts/{host}/certificate` | Remove the host's certificate, it goes back to its self-signed one (and gets a new one from Let's Encrypt if that is on). 204 |
| `DELETE /api/tls/legacy` | Delete the shared certificate of older versions now instead of waiting until every host has its own. 204 |
| `PUT /api/tls/web` | `{"enabled": true, "url": "https://dns.example.com:8443"}`: serve each host's certificate on its web port too, and the controller address for browsers (empty for none). |
| `PUT /api/tls/acme` | Set up Let's Encrypt and request the certificates right away. |
| `DELETE /api/tls/acme` | Turn off renewal. The certificates and the settings stay. |
| `POST /api/tls/acme/renew` | Request new certificates now, for one host with `?host=dns2`. |

```sh
curl -k -H "Authorization: Bearer $TOKEN" -o dns2.csr $API/api/tls/hosts/dns2/csr
# sign dns2.csr with your CA, then:
jq -Rs '{chain_pem: .}' dns2-chain.pem | curl -k -X PUT -H "Authorization: Bearer $TOKEN" \
  -H 'content-type: application/json' -d @- $API/api/tls/hosts/dns2/certificate
```

Setting up Let's Encrypt, after the names:

```json
{
  "email": "admin@example.com",
  "staging": false,
  "short_lived": true,
  "cloudflare_token": "..."
}
```

`email`, `staging` and `short_lived` (default `true`) are optional. Leave out `cloudflare_token` to keep the saved one. The requests run in the background: `acme.hosts` in `GET /api/tls` tells you per host whether one is `running`, when it last succeeded, the last error and what it is `waiting` for. `acme.revocations` lists certificates that still have to be revoked. The token is never returned, only `token_set`. `PUT`, `DELETE` and `renew` answer the same `acme` object.

## Nodes

| Method and path | Needs | What it does |
| --- | --- | --- |
| `GET /api/nodes` | cluster viewer | `config_version`, the controller's `name`, `fingerprint` and `code`, `target_version`, `nodes` (per host: role, address, versions, `online`, `in_sync`, queries, cache, blocklists, upstreams, update state, `fingerprint`, `code`), `pending` join requests and, for cluster admins, `join_token_source` |
| `DELETE /api/nodes/{name}` | cluster admin | Remove a node from the cluster (see below) |
| `GET /api/nodes/join/{id}` | cluster viewer | A join request with the controller's name and code, for the approval page |
| `POST /api/nodes/join/{id}/approve` | cluster admin | Admit the node. Answers the request and `revoke_at_ca` (a node with the same name that it replaces loses its certificates). |
| `POST /api/nodes/join/{id}/reject` | cluster admin | Reject it |
| `GET /api/setup` | none | `{"setup": false, "role": "controller"}` once the host is set up. While the [setup wizard](setup-wizard.md) runs, the host answers this with the wizard's state instead. |

Removing a node also removes its certificate and the shared certificate of older versions, and revokes them if they came from Let's Encrypt. It answers `{"revoke_at_ca": [...]}`: the removed certificates from your own CA (`fingerprint`, `names`, `issuer`, `shared`), which you have to revoke there. `warnings` lists what didn't work out besides the removal itself, e.g. a certificate that couldn't be removed (the details are in the server log). Approving a join request that replaces a node answers both fields too.

Nodes talk to the controller under `/cluster/v1/` with their host certificates. That is not part of this API.

## Updates

| Method and path | Needs | What it does |
| --- | --- | --- |
| `GET /api/update` | cluster viewer | `current` (the controller's version), `available`, `target_version`, `check` (the newest release found and when) and `local` (how the controller updates itself) |
| `POST /api/update/check` | cluster admin | Look for a new release now, answers like `GET` |
| `POST /api/update` | cluster admin | `{"node": "dns2"}`: update that host to `target_version`. 202, the update runs in the background. 400 if the host is offline, already on that version, already updating or can't update itself. |

The version and update state of every node are in `GET /api/nodes`. See [Updates](updates.md).

## Query log, statistics, lookup

| Method and path | Needs | What it does |
| --- | --- | --- |
| `GET /api/querylog` | cluster viewer | `{"entries": [...]}`, newest first. Query parameters below. |
| `GET /api/stats?hours=24` | cluster viewer | Dashboard numbers for the last 1 to 24 hours (the counters are kept for 24 hours, other values are refused with 400): `series` (per minute), `total`, `blocked`, `block_rate`, `cache_hit_rate`, `qps`, `top_clients`, `top_domains`, `top_blocked`, `upstreams`, counts of zones, records, blocklist rules and nodes |
| `POST /api/lookup` | cluster viewer | `{"name": "ads.example.com", "type": "A", "client": "192.168.1.20"}`: resolve the name like a query from that client and answer every step (`steps`), `status`, `rcode`, `answers` and `authority`. `type` defaults to A, `client` to 127.0.0.1. |

Query log parameters, all optional:

| Parameter | Meaning |
| --- | --- |
| `q` | Text in the name, client or answer |
| `client` | Exactly this client IP |
| `type` | Query type, e.g. `AAAA` |
| `status` | `local`, `blocked`, `cached`, `forwarded`, `upstream`, `refused` or `error` |
| `node` | Only queries answered by this host |
| `before` | Only entries older than this time (RFC 3339), to page back |
| `limit` | Number of entries, default 200, at most 2000 |
| `offset` | Matching entries to skip first, newest first, default 0. With `limit` it pages through the log: `limit=50&offset=50` is the second page of 50. Add the same `before` to every page so that new queries don't shift the pages. |

```sh
curl -k -H "Authorization: Bearer $TOKEN" "$API/api/querylog?status=blocked&client=192.168.1.20&limit=50"
```

Every entry has `time`, `node`, `client`, `name`, `type`, `status`, `rcode`, `answer`, `reason`, `upstream` and `duration_us`.

## Users, tokens and groups

All of these need `user_admin`. `groups` are group ids.

| Method and path | What it does |
| --- | --- |
| `GET /api/users` | Local users: `username`, `permissions`, `groups`, `created_at` |
| `POST /api/users` | `{"username": "maria", "password": "...", "permissions": ["cluster_viewer"], "groups": []}`. Answers the new user like the list does (no password hash). Passwords need at least 10 characters. 403 while password sign-in is turned off. |
| `PUT /api/users/{name}` | `{"permissions": [...], "groups": [...], "password": "..."}`: each field is optional, a missing one stays as it is. 204. Setting a password gets 403 while password sign-in is turned off. The `admin` account always keeps `cluster_admin`, `user_admin` and `zone_admin`. |
| `DELETE /api/users/{name}` | Delete the user and end their sessions, 204. The `admin` account can't be deleted. |
| `GET /api/tokens` | Tokens: `id`, `name`, `permissions`, `groups`, `created_at`, `last_used` (never the secret) |
| `POST /api/tokens` | `{"name": "ansible", "permissions": ["zone_admin"], "groups": []}`: answers the token like the list does, plus `token`, the secret. It is only shown here. |
| `PUT /api/tokens/{id}` | `{"permissions": [...], "groups": [...]}`: answers the changed token |
| `DELETE /api/tokens/{id}` | Revoke the token, 204 |
| `GET /api/groups` | Groups: `id`, `name`, `description`, `sso_groups`, `zones` (`{zone id: level}`), `users`, `tokens`, `created_at` |
| `POST /api/groups` | `{"name": "Web team", "zones": {"d2a816d272fc2ec8": "edit"}, "users": ["lena"], "tokens": [], "sso_groups": ["dns-web"]}`: answers the new group. Names are unique, ignoring case. |
| `PUT /api/groups/{id}` | The same fields, replaces the group |
| `DELETE /api/groups/{id}` | Delete the group, 204. Its members lose its zones at once. |
| `GET /api/groups/zones` | Every zone as `{"id", "name"}`, to pick from: a user admin may not see the zones themselves |

Single sign-on users are not in these lists, they get their permissions and groups from their provider groups.

## Audit log, backup, telemetry

| Method and path | Needs | What it does |
| --- | --- | --- |
| `GET /api/audit?limit=200&offset=0&object=zone` | cluster viewer or user admin | Changes, newest first: `time`, `user`, `action`, `object`, `name`, `before`, `after`. `limit` default 200, at most 5000; `offset` skips that many of the newest matching entries first (default 0), so `limit=50&offset=50` is the second page of 50; `object` filters by type (`zone`, `record`, `user`, `certificate`, ...). |
| `GET /api/backup` | cluster admin | The whole replicated configuration as JSON (a download). Users, tokens, the audit log and private keys are not in it. |
| `POST /api/restore` | cluster admin and zone admin | Body: a backup. Replaces the configuration and answers the new `version`. The certificates of the hosts are kept. |
| `GET /api/telemetry` | cluster viewer | Whether [usage statistics](telemetry.md) are sent (`setting`, `env_off`, `enabled`, `status`) and exactly what the next report contains (`events`) |

```sh
curl -k -H "Authorization: Bearer $TOKEN" -o backup.json $API/api/backup
curl -k -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  --data-binary @backup.json $API/api/restore
```
