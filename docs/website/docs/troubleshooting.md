---
title: Troubleshooting
---

# Troubleshooting

## Where to look

Most problems show up on the _Nodes_ page: the _Status_ of every host, and under _Protocols & web port_ the _DNS status_ and _DoT status_ of every host, with the error if a port couldn't be opened. Certificate problems are on _TLS certificates_.

The log has the details:

| Installed as | Log |
| --- | --- |
| deb or rpm package | `journalctl -u warrendns -f` |
| Docker | `docker logs -f warrendns` |
| Docker Compose | `docker compose logs -f` |
| binary | standard output |

`WARREN_LOG=debug` logs more, see [Configuration](./configuration.md).

## Port 53 is already in use

The log says `DNS: binding UDP 0.0.0.0:53: Address already in use` and the _DNS status_ shows the same. On Ubuntu, Fedora and other distributions with systemd-resolved, its stub resolver listens on `127.0.0.53:53`. Either listen on the LAN address only:

```sh
WARREN_DNS_LISTEN=10.0.0.2:53
```

or turn off the stub resolver with `DNSStubListener=no` in `/etc/systemd/resolved.conf` and `sudo systemctl restart systemd-resolved`. Other DNS servers (dnsmasq, Pi-hole, bind) have to be stopped. `sudo ss -lunp 'sport = :53'` shows what listens on the port.

WarrenDNS tries again every minute and when the configuration changes, so it starts answering once the port is free.

`Permission denied` instead means the process may not bind ports below 1024. The packages and the Docker image allow it; for a binary you built yourself, see [Building from source](./installation/from-source.md).

## Clients get no answer or REFUSED

- The client isn't in an allowed network. Only private networks are allowed by default; add yours under _Settings → Allowed networks_. The _Lookup tool_ with the client's address shows it in the ACL step: `... is not in an allowed network: REFUSED`.
- The client sends more than the rate limit (_Settings → Rate limit_, 100 queries per second with a burst of 300 by default). Over UDP its queries are dropped, over TCP they get REFUSED.
- A firewall on the host blocks port 53. See [Packages](./installation/packages.md#firewall).
- The host doesn't answer plain DNS: check _Nodes → Protocols & web port_.

## A node can't reach the controller

The node logs `cannot reach controller: ... (serving DNS from the last known configuration)` and is _Offline_ on the _Nodes_ page. It keeps answering with its last configuration. Check that it can open `https://<controller>:8443` (firewall, address in `WARREN_CONTROLLER_URL` or the one it joined with). The controller never connects to the nodes, so only the controller's port has to be reachable.

`controller certificate ... does not match the pinned ...` means the controller now has another host certificate, usually because it was reinstalled. If that is expected, set `WARREN_CONTROLLER_FINGERPRINT` on the node to the new fingerprint, shown under _Nodes → Add a node_ on the controller. The node then has to be admitted again. See [Moving to a new controller](./backup-and-restore.md#moving-to-a-new-controller).

## A node waits for approval

The node logs `waiting for approval: open https://<controller>/nodes/join/<id> and approve code <code>`. Approve it under _Nodes → Join requests_ on the controller, after checking that the code matches the one in the node's log or setup wizard.

A node with the join token is admitted without approval, except when another node already has its name: replacing a node always needs an admin. The request says which node it replaces. If the token is wrong, the node waits for approval like one without a token.

The controller refuses a node with its own name (`"dns1" is the controller's name, give the node another one (WARREN_NODE_NAME)`) and names with other characters than letters, digits, dots, dashes and underscores. Set `WARREN_NODE_NAME` on the node, or choose another name in the wizard.

## Lost admin password

Set `WARREN_ADMIN_PASSWORD` on the controller and restart it. See [The admin account](./users-and-access.md#the-admin-account). If password sign-in is turned off, also set `WARREN_LOCAL_LOGIN=on`, see below.

## Locked out

**"Too many failed sign-ins"**: after repeated wrong passwords, sign-ins from your address or for that user name are blocked for a while, at most 15 minutes. The message says how long. Wait, then sign in with the right password. Restarting the controller clears the blocks. See [Sign-in limits](./users-and-access.md#sign-in-limits).

**Single sign-on doesn't work and password sign-in is off**: the sign-in page only shows _Sign in with …_ and the provider is down, its address changed or the client secret expired.

1. Set `WARREN_LOCAL_LOGIN=on` on the controller and restart it. In Docker Compose, add it under `environment:`; in the packages, add it to `/etc/warrendns/warrendns.env`. The log says `WARREN_LOCAL_LOGIN=on: password sign-in works whatever the single sign-on settings say`.
2. Sign in as `admin` with its password. If you don't know it, set `WARREN_ADMIN_PASSWORD` too, see [Lost admin password](#lost-admin-password).
3. Fix the settings under _Users & groups → Single sign-on_, or turn single sign-on off.
4. Remove `WARREN_LOCAL_LOGIN` and restart the controller.

**"not in an allowed group"**: the provider signed you in, but none of your groups gives a permission or is in a WarrenDNS group. Check the group names and the _Groups claim_ on the _Single sign-on_ card, and that the provider puts the groups into the ID token (the `groups` scope).

## Browsers warn about the certificate

Every host starts with a self-signed certificate. Give the hosts certificates on _TLS certificates_, turn on _Use each host's certificate for the web interface_ and open the interface through a name in the controller's certificate. See [DNS over TLS](./guides/dns-over-tls.md). Or set `WARREN_TLS_CERT` and `WARREN_TLS_KEY` to your own certificate.

## No certificate from Let's Encrypt

The _Status_ column on _TLS certificates_ says what a host is waiting for or why the last attempt failed:

- `No names`: add a name under _Names_.
- `waiting for the host's signing request`: the host is offline or runs an older version. It sends one within seconds once it is online.
- `no Cloudflare zone for ... that this API token can access`: the token needs _Zone → DNS → Edit_ and _Zone → Zone → Read_ for the zone of that name.
- `Let's Encrypt couldn't validate the TXT records`: the name isn't in a zone served by Cloudflare, or Cloudflare's nameservers didn't answer in time.

After a failed attempt the controller waits 6 hours before it tries that host again, so you don't run into Let's Encrypt's limit on failed validations. The renew button on the host's row (_Request a new certificate from Let's Encrypt_) tries again right away. Let's Encrypt also allows only 5 new certificates per week for exactly the same set of names. Test with _Use the Let's Encrypt test server_, which is much less strict, and give every host a name of its own.

A host that comes back with a new key gets a certificate for it at most once a day; the _Status_ column says from when. The renew button requests it right away.

## DNS over TLS clients refuse to connect

- The host serves its self-signed certificate (_Self-signed_ in the _DNS over TLS_ card). Clients such as Android's _Private DNS_ refuse it. Get a certificate first.
- The client uses a name that isn't in the host's certificate. Use a name from _On every host_ or the host's own names.
- The name doesn't resolve to the host. Add A records for it, e.g. in an [override zone](./guides/override-zones.md).
- Port 853 is closed: DoT is off for that host under _Nodes → Protocols & web port_, or a firewall blocks it.
- _Needs an update_: the host runs a version without DoT.

Test with `openssl s_client -connect 10.0.0.2:853 -servername dns.example.com`.

## An update failed

The _Nodes_ page shows why. For the deb and rpm packages the update service writes the reason to `/run/warrendns-update/failed` and logs to `journalctl -u warrendns-update`. Usually the package repository doesn't have the new version yet, or no repository is configured. A standalone binary needs write access to its own directory, and can't update itself if it has capabilities set with `setcap` and doesn't run as root. Containers are updated by pulling the new image. See [Updates](./updates.md).

`update check: ...` in the controller's log means it couldn't reach GitHub. That only affects the update notice.

## Usage statistics can't be sent

Nothing breaks. The controller logs the error at debug level and tries again an hour later. Block `opapi.cavefire.net` or turn the statistics off, see [Usage statistics](./telemetry.md).

## The container is unhealthy

The Docker health check asks `/healthz` on the metrics port (9153). With `WARREN_METRICS_LISTEN=off` it checks that the web, DNS or DoT port takes connections. If it fails, look at the log: usually a port couldn't be opened.
