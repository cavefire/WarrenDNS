---
title: DNS over TLS and certificates
sidebar_label: DNS over TLS
---

# DNS over TLS and certificates

Every host can answer DNS over TLS (DoT, RFC 7858) on port 853, so clients such as Android's _Private DNS_ get encrypted DNS inside the LAN too. For that, every host needs a certificate that is valid for the name clients use. The _TLS certificates_ page, under _Cluster_ in the menu, manages these certificates. The same certificates can also secure the [web interface](#web-interface).

![TLS certificates](/img/tls.png)

## Turning on DNS over TLS

1. Under _Nodes → Protocols & web port_, turn on _DoT_ for the hosts that should serve it, or in the _Default_ row for all of them, and click _Save_. See [Nodes](nodes-and-protocols.md#protocols-and-web-port). The _Choose hosts_ button on the _DNS over TLS_ card leads there.
2. Under _TLS certificates → Names_, enter the name clients will use, e.g. `dns.example.com`, and click _Save_.
3. Get a certificate for every host: from [Let's Encrypt](#lets-encrypt) or from [your own CA](#your-own-ca).
4. Make the name resolve to your hosts and [point the clients at it](#pointing-clients-at-it).

The _DNS over TLS_ card shows every host that serves DoT, the addresses it listens on and which certificate it serves: _Own_ when it serves its own certificate, _Self-signed_ until it has one.

## How certificates work {/* #certificates */}

Every host has its own key and its own certificate. The key is made on the host (`data/tls-key.pem`, readable only by WarrenDNS) and never leaves it. To get a certificate, the host makes a signing request (CSR) for its names and sends it to the controller over the authenticated cluster connection. Only signing requests and certificates travel through the cluster, never a key. A host checks that a certificate belongs to its key before it serves it. Without a certificate a host serves its self-signed one, which strict clients refuse.

So a removed node's key is worthless for the rest of the cluster: its certificate only works for itself, and the controller revokes it (see [Removing a node](#removing-a-node)).

The _Certificates_ card lists every host with its names, its certificate (where it came from, the issuer, how long it is valid and how much time is left) and its status:

| Status | Meaning |
| --- | --- |
| _Serving_ | the host serves this certificate |
| _Updating_ | the host hasn't picked up the new certificate yet |
| _Offline_ | the host is offline; it gets the certificate when it's back |
| _Requesting…_ | Let's Encrypt is working on it |
| _None, self-signed_ | no certificate yet |
| _No names_ | the host has no names, so there's nothing to request |

## Names

Under _Names_ you enter what the certificates are valid for, one name per line:

- _On every host_: a name for clients that resolves to all hosts, e.g. `dns.example.com`. It goes on every host's certificate.
- _Only on_ a host: names just for that host, e.g. `dns2.example.com`, or on the controller the name you open the web interface with.

Wildcards like `*.example.com` are allowed, up to 20 names per certificate. When you save, the hosts make new signing requests within seconds and get new certificates for them.

Give each host a name of its own too. Let's Encrypt allows only 5 new certificates per week for exactly the same set of names. Renewals don't count, but several hosts with only the shared name count against that limit when they start.

## Let's Encrypt

WarrenDNS gets certificates from Let's Encrypt with a DNS-01 challenge through Cloudflare. For every host the controller creates the `_acme-challenge` TXT records through the Cloudflare API, waits until Cloudflare's nameservers serve them, has Let's Encrypt sign the host's signing request and removes the records again. Nothing has to be reachable from the internet. The certificate goes to the host with the next configuration update.

To set it up:

1. In Cloudflare, create a token under _My Profile → API Tokens_ with the permissions _Zone → DNS → Edit_ and _Zone → Zone → Read_ for the domain.
2. On the _Let's Encrypt_ card, paste it into _Cloudflare API token_. Optionally enter an _Email_ for messages from Let's Encrypt about your account.
3. Click _Save and request certificates_. It takes up to a few minutes per host.

For a first test, turn on _Use the Let's Encrypt test server_. Let's Encrypt limits how many certificates and failed validations a domain may have per week; the test server is much less strict. Its certificates aren't trusted by clients.

The token stays on the controller. It isn't sent to nodes and isn't in backups. To keep the saved token when you change other settings, leave the field empty.

### Short-lived certificates and renewal

_Short-lived certificates_ (on by default) asks for Let's Encrypt's short-lived profile: certificates valid for about 6 days. A removed host's certificate then dies by itself within days, even without revocation. Where the server doesn't offer that profile, normal 90-day certificates are used. The _Certificates_ card shows how long each certificate is valid, and the _Let's Encrypt_ card says when hosts have long-lived ones.

A certificate is renewed when a third of its lifetime is left: every few days for short-lived ones, 30 days before the end for 90-day ones. The controller checks every minute. After a failed attempt it waits 6 hours before trying that host again; the other hosts go on. Hosts that are offline get their certificate when they're back, since the controller keeps the last signing request of every host.

To renew right away, click _Renew all now_, or the renew button in a host's row. _Turn off renewal_ stops renewing and keeps the current certificates.

## Your own CA

To use a certificate from your own CA:

1. On the _Certificates_ card, click the download button of a host. You get its signing request, `<host>.csr`.
2. Have your CA sign it.
3. Click the upload button of the host and paste the certificate followed by its intermediate certificates (PEM), or load it with _Choose file_. No private key: it stays on the host.
4. Click _Upload certificate_.

The controller refuses a certificate that isn't for the host's key. If the certificate's names differ from the host's names, you get a warning. Let's Encrypt leaves a host with an uploaded certificate alone. You renew it yourself the same way.

To go back to the self-signed certificate, click the remove button of the host. With Let's Encrypt turned on and names set, Let's Encrypt then issues a new one.

## Keys

A host keeps its key across restarts and updates, so its data directory has to be kept; in Docker, give `/data` a volume on nodes too. A host that comes back with a new key gets a Let's Encrypt certificate for it at most once a day (the old one is revoked). The renew button in its row requests it right away.

WarrenDNS never replaces a host's key by itself. To rotate it, stop the host, delete `data/tls-key.pem` and start it again: it makes a new key and signing request. With Let's Encrypt, click the renew button in its row for the new certificate right away; the old one is revoked. With your own CA, download the new signing request and upload the certificate for it. Until then the host serves its self-signed certificate.

Backups don't contain keys or the Cloudflare token. After restoring a backup on a new controller, request or upload the certificates again.

## Removing a node

Removing a node on the _Nodes_ page removes its certificate. A certificate from Let's Encrypt is revoked. If that fails, for example because Let's Encrypt isn't reachable, the controller tries again after a minute, then with pauses that double up to 6 hours, until it works or the certificate has expired. If Let's Encrypt refuses for good, for example because the request isn't authorized, the controller stops trying and the _Let's Encrypt_ card says so. The card also shows revocations that are still waiting. Revocations use the account that issued the certificate, even after you changed the email address or switched to the test server.

A certificate from your own CA you have to revoke there; WarrenDNS can't. Approving a server that replaces a node of the same name does the same as removing the node.

These certificates are revoked the same way:

- a certificate that is replaced by one for a new key,
- a certificate that Let's Encrypt issued but WarrenDNS didn't install, because the host sent a new signing request or the names changed during the request.

Every removal is in the audit log.

## From one shared certificate to one per host

Older versions had one certificate and key for all hosts. After the update, the names of that certificate go into _On every host_ and every host gets its own certificate. Until it has, a host keeps serving the old one, so DoT keeps working. The _Moving to one certificate per host_ card shows this.

When every host that is online serves its own certificate, the controller revokes the old one (if it came from Let's Encrypt) and deletes it, and the nodes delete their copy of the old key. Nodes that were offline delete it when they come back. Update all nodes: a node on an older version doesn't send signing requests, so the old certificate stays until it is updated.

Removing a node ends the old certificate right away, because that node has its key. _Delete it now_ on the card does the same. Hosts without their own certificate then go back to their self-signed one until they get it. If the old certificate came from your own CA, revoke it there.

## Pointing clients at it

The shared name has to resolve to your hosts. For `dns.example.com`, add an A record for each host to a local zone, e.g. in an [override zone](override-zones.md) for `example.com`:

| Name | Type | Content |
| --- | --- | --- |
| `dns` | A | `10.0.0.2` |
| `dns` | A | `10.0.0.3` |

Then set _Private DNS_ on Android to `dns.example.com`, or for systemd-resolved:

```ini
[Resolve]
DNS=10.0.0.2#dns.example.com 10.0.0.3#dns.example.com
DNSOverTLS=yes
```

To test, run `kdig -d @10.0.0.2 +tls-ca +tls-host=dns.example.com example.com` or `openssl s_client -connect 10.0.0.2:853 -servername dns.example.com`.

## Web interface

The host certificates can secure the web port too. To use them, turn on _Use each host's certificate for the web interface and the redirect page of nodes_ on the _Web interface_ card and click _Save_. The controller then serves its certificate for the web interface, and every node its own for its redirect page.

Browsers trust the interface when you open it by a name on the controller's certificate, e.g. `https://dns.example.com:8443`, not by IP address. That name has to resolve to the controller. A name that resolves to all hosts works too, since nodes send the browser on to the controller.

Nodes redirect to the address they joined with, usually an IP address the certificate isn't valid for. Enter _Controller address for browsers (optional)_, e.g. `https://warrendns.example.com:8443`, and they redirect there instead. It has to be an `https://` address with only a name and an optional port: no path, query, `#` part or user name. How nodes connect to the controller doesn't change.

The cluster connection between nodes and controller always uses the self-signed host certificates. A host with its own certificate file (`WARREN_TLS_CERT`, see [Configuration](../configuration.md)) keeps using that file for the web port; the card says so for the controller.

## Ports

DoT listens on the addresses of `WARREN_DNS_LISTEN` with port 853. Set `WARREN_DOT_LISTEN` (comma-separated) to use other addresses or ports. The allowed networks and rate limits under _Settings → Access_ apply to DoT as to plain DNS.

With Docker's host networking the port needs no extra setting. A firewall on the host has to allow port 853 TCP from your clients, see [Packages](../installation/packages.md#firewall) for firewalld and ufw.

## Connection limits

DNS over TCP and DoT share these limits on every host. They are fixed:

| Limit | Value |
| --- | --- |
| open connections per host | 256 |
| open connections per client address | 16 |
| idle time before the next query | 10 seconds |
| time to answer one query, sending included | 30 seconds |
| lifetime of a connection | 5 minutes, then the client reconnects |

A connection over a limit is closed right away. Connections from clients outside the allowed networks are closed before the TLS handshake.

The [API](../api.md#tls-certificates) manages names and certificates too.
