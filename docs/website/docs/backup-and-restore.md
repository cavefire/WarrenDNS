---
title: Backup and restore
---

# Backup and restore

There are two kinds of backup: the configuration export on the _Backup & restore_ page, and a copy of the controller's data directory. Nodes need neither: they get everything from the controller again.

## Configuration export

Under _Backup & restore_, _Download backup_ saves the whole replicated configuration as one JSON file:

- zones and records
- conditional forwarders and upstream resolvers
- blocklist subscriptions (not the downloaded lists), allow and block rules, client rules
- settings, including the allowed networks, the protocols of every host and the names for the TLS certificates

It doesn't contain users, API tokens, the audit log, the query log and statistics, the join token, the list of admitted nodes, keys and certificates, the Let's Encrypt account or the Cloudflare token. Downloading a backup needs the Cluster admin permission; it is recorded in the audit log.

To keep regular backups, download it with an API token that has Cluster admin:

```sh
curl -fsk -H "Authorization: Bearer $TOKEN" -o warrendns-$(date +%F).json https://dns1:8443/api/backup
```

## Restoring a configuration

_Restore configuration → Choose backup file_ replaces the entire configuration with the contents of the file, after you confirm it. It needs Cluster admin and Zone admin, since a backup holds every zone. The restored configuration gets the next version number and goes to every node within seconds, like any other change. The certificates the hosts have now stay as they are.

The file is checked before anything is replaced: if it isn't valid, you get the error and nothing changes. Override mode in reverse zones from older backups is turned into authoritative.

## A copy of the data directory

To get back a controller with everything, including users, tokens, the audit log, the join token, the admitted nodes and its keys, copy its data directory:

| Installed as | Data directory |
| --- | --- |
| deb or rpm package | `/var/lib/warrendns` |
| Docker | the volume mounted at `/data` |
| binary | `./data`, or `WARREN_DATA_DIR` |

The database `warren.db` is written in WAL mode, so stop WarrenDNS before you copy the directory, or copy the database with `sqlite3 warren.db ".backup '/backup/warren.db'"` while it runs. The directory also holds the host's keys (`tls/`, `tls-key.pem`); keep the copy as safe as the host itself.

A controller restored from its data directory on a new machine keeps its identity: give it the old address and the nodes reconnect by themselves.

## Moving to a new controller

With only a configuration export, set up a new controller in the setup wizard and restore the file there. The new controller has a new host certificate, so every node has to join it again:

1. On each node, set `WARREN_CONTROLLER_URL` to the new controller and `WARREN_CONTROLLER_FINGERPRINT` to its fingerprint (shown under _Nodes → Add a node_), and `WARREN_JOIN_TOKEN` to its join token if you don't want to approve each node.
2. Restart the node. It sends a join request to the new controller and gets the configuration once it is admitted.

Request or upload the TLS certificates again on the new controller, see [DNS over TLS](./guides/dns-over-tls.md).
