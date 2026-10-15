---
title: Clustering
---

# How clustering works

![How the cluster works](/img/cluster.png)

A cluster has one controller and any number of nodes. All of them answer DNS with the same configuration.

The controller keeps the configuration in its database (`warren.db` in the data directory), and every change gets a new version number. Nodes keep a request open to the controller (a long poll) and receive each new version right away. Every 5 seconds they send back their status, counters and query log, which the controller merges into the overview and the query log. If the controller can't be reached, a node keeps up to 20,000 query log entries and sends them later.

Nodes keep the last configuration on disk, so they keep answering when the controller is down or they restart without it. Every host downloads the blocklists itself.

## Security

Each host makes its own key and self-signed certificate on the first start (`tls/` in the data directory). Hosts identify each other by the SHA-256 fingerprint of that certificate. Cluster traffic is mutual TLS on the controller's web port. Nodes mark their connections with their own ALPN protocol, so browsers never get a prompt for a client certificate. The controller only accepts certificates it admitted, and nodes pin the controller's certificate: the fingerprint from the setup wizard or `WARREN_CONTROLLER_FINGERPRINT`, otherwise the first one they see.

Every host needs a name of its own (`WARREN_NODE_NAME`, the hostname by default, or the name from the setup wizard). The controller refuses a node that wants the controller's name. A server that asks for the name of an existing node with another certificate (that node was reinstalled, say) always needs an admin's approval, even with the join token: the request under _Nodes → Join requests_ says which node it replaces. Approving it removes the old node like _Remove from cluster_ does, including its TLS certificate.

The certificates for DNS over TLS and the web port are per host too. Every host makes its own key (`tls-key.pem`), which never leaves it, and only sends a signing request to the controller. There is no key that all hosts share. So removing a node leaves it with nothing that works for the others: its cluster certificate is no longer admitted, and its DoT certificate only has its own key in it. The controller revokes that certificate if it came from Let's Encrypt; an uploaded one you revoke at your CA. See [DNS over TLS](./guides/dns-over-tls.md).

Users, password hashes, API tokens and the single sign-on secret stay on the controller and never go to the nodes.

## Removing a node

_Remove from cluster_ on the _Nodes_ page revokes the node right away: the controller no longer accepts its certificate and removes its TLS certificate. The node keeps answering DNS with its last configuration until you stop it, and its next contact shows up as a new join request. A node that has the join token is admitted again right away, so stop it, or remove `WARREN_JOIN_TOKEN` from it, before you remove it. If you can't, give the controller a new join token (set `WARREN_JOIN_TOKEN`, or delete `join.token` in its data directory, and restart it); the other nodes are already admitted and don't need it.

## Ports

| Port | Where | Direction | Used for |
| --- | --- | --- | --- |
| 53 UDP/TCP (`WARREN_DNS_LISTEN`) | hosts with plain DNS on | clients → host | DNS |
| 853 TCP (`WARREN_DOT_LISTEN`) | hosts with DoT on | clients → host | [DNS over TLS](./guides/dns-over-tls.md) |
| 8443 TCP (`WARREN_HTTP_LISTEN`) | controller | browsers, API clients and nodes → controller | web interface, API, cluster traffic |
| 8443 TCP | nodes | browsers → node | redirect to the controller |
| 9153 TCP (`WARREN_METRICS_LISTEN`) | every host | Prometheus → host | metrics |

The controller never connects to a node. A firewall only has to let the nodes reach the controller's web port.

Which hosts answer plain DNS or DNS over TLS, and what a browser gets on a node's web port, is set per host under _Nodes → Protocols & web port_. See [Nodes and protocols](./guides/nodes-and-protocols.md).

## When the controller is down

DNS keeps working on every node, but you can't change the configuration, approve nodes or start updates. Usually you just bring the controller back, from its data directory if the machine is lost (see [Backup and restore](./backup-and-restore.md)).

If the controller is gone for good, you can make a node the new controller. It already has the whole replicated configuration, but not what stays on the controller: users, API tokens, the audit log, the list of admitted nodes, the join token and the Let's Encrypt settings.

1. Restart the node with `WARREN_ROLE=controller`. Set `WARREN_ADMIN_PASSWORD` too, otherwise `admin` gets a random password that is written to the log once.
2. On each other node, set `WARREN_CONTROLLER_URL` to the new controller and `WARREN_CONTROLLER_FINGERPRINT` to its fingerprint (shown under _Nodes → Add a node_), and `WARREN_JOIN_TOKEN` to its join token if you don't want to approve each node. Restart the nodes.
3. Add users and tokens again, and set up the TLS certificates on _TLS certificates_.
