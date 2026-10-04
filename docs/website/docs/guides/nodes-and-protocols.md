---
title: Nodes and protocols
sidebar_label: Nodes
---

# Nodes and protocols

The _Nodes_ page shows every host of the cluster: the controller and its nodes. Here you add and remove nodes, choose which hosts answer plain DNS and DNS over TLS, and update them. Every node answers DNS on its own and keeps working from its last configuration when the controller is unreachable. How the cluster works is described in [Clustering](../clustering.md).

![Nodes](/img/nodes.png)

## Cluster members

_Cluster members_ lists every host with its version, how long it has been running and its operating system. The _Status_ column shows one of:

| Status | Meaning |
| --- | --- |
| _Healthy_ | online and running the current configuration |
| _Syncing_ | online, but not yet on the current configuration |
| _Offline_ | no contact for 20 seconds |
| _Never connected_ | admitted, but it hasn't reported yet |

_Config_ is the configuration version the host runs; the current one is in the card's description. _Code_ is the start of the host's certificate fingerprint, the same code the host shows when it joins. _Queries/s_, _Total_ and _Cache_ are its query rate, its query count and the answers in its cache. _List rules_ is how many blocklist rules it has loaded, with a mark if a list failed to download there; point at the number for the lists.

A host that can update itself gets an update button when the controller runs a newer version, see [Updates](../updates.md).

## Adding a node

To add a node:

1. Start WarrenDNS on the new server, see [Installation](../installation/docker.md), and open `https://<server>:8443` in a browser.
2. Choose _Join an existing cluster_ and enter the address of the controller.
3. The browser is sent to the join request on the controller. Compare the code there with the code on the new server's screen, and click _Approve node_ if they match.

The _Add a node_ card on the _Nodes_ page shows these steps with your controller's address and code.

For automated deployments, configure the node with environment variables and the join token instead; it is admitted without approval. The card shows the variables, see also [Clustering](../clustering.md) and [Configuration](../configuration.md).

### Join requests

Pending requests are listed under _Join requests_ at the top of the _Nodes_ page, with the server's name, address and code. Click the name for the full request, or use _Approve_ and _Reject_ right there. Approve a server only if its code matches the one on its own screen: different codes mean the request didn't come from that server, or didn't reach the controller directly. A request expires after one hour.

A server that asks for the name of an existing node but has another certificate, usually because that node was reinstalled, is marked _Replaces the node …_. It always needs your approval, even with the join token. Approving it replaces the old node: the old server is no longer admitted, and its TLS certificate is removed and revoked as when you [remove a node](#removing-a-node). Approve it only if the node was really reinstalled.

## Protocols and web port

_Protocols & web port_ sets for every host whether it answers plain DNS (port 53, UDP and TCP) and [DNS over TLS](dns-over-tls.md) (port 853), and what a browser gets on a node's web port.

The _Default_ row applies to every host without its own setting and to nodes that join later. Out of the box it is plain DNS on, DoT off and _Redirect to controller_. Changing a toggle in a host's row gives the host its own setting, marked by the missing _Default_ badge. _Use default_ sets the host back to the default row.

To change the protocols, set the toggles and click _Save_. _Discard_ drops unsaved changes. Hosts open and close the ports within seconds. If a host would end up with neither DNS nor DoT, the card warns you; such a host still replicates the configuration and reports to the controller.

_DNS status_ and _DoT status_ show what each host actually does: the addresses it listens on, _Off_, an error such as a port that is already in use, _Not reporting_ while the host is offline, or _Needs an update_ when its version is too old to report it.

Nodes have no web interface of their own. The _Web port_ column sets what a browser gets there:

| Setting | What happens |
| --- | --- |
| _Redirect to controller_ | The browser goes straight to the same page on the controller. |
| _Notice, then redirect_ | A short page says that this host is a node and goes on to the controller after a few seconds. |
| _Off (port closed)_ | The node doesn't listen on its web port at all. |

The controller always serves the web interface. Nodes redirect to the address they joined with, or to _Controller address for browsers_ under [TLS certificates](dns-over-tls.md#web-interface) if one is set.

## Removing a node

To remove a node, click the trash button on its row under _Cluster members_ and confirm with _Remove_. The controller can't be removed.

What happens then:

- The controller stops accepting the node's certificate right away, so it gets no more configuration.
- The server keeps answering DNS with its last configuration. If it contacts the controller again, it shows up as a new join request.
- Its TLS certificate is removed. A certificate from Let's Encrypt is revoked; one from your own CA you have to revoke there, and a message tells you which. The same goes for the shared certificate of older versions if it is still in use. See [DNS over TLS](dns-over-tls.md#removing-a-node).

Every removal is in the audit log.

The [API](../api.md#protocols-per-host) sets protocols per host too.
