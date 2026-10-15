---
title: Query log and lookup tool
sidebar_label: Query log & lookup
---

# Query log and lookup tool

The query log shows what your clients asked and how every node answered. The lookup tool resolves a name step by step and says why the answer is what it is.

## Query log

_Query log_ lists the recent queries of all nodes, newest first. Every node sends its queries to the controller every 5 seconds. The controller keeps the last 100,000 entries and every node its own last 20,000; `WARREN_QUERY_LOG_SIZE` changes that, see [Configuration](../configuration.md).

![Query log](/img/querylog.png)

Each row has the time, the domain, the record type, the client, the result, the answer, the node and how long the answer took. The result is one of:

| Result | Meaning |
| --- | --- |
| _Local_ | answered from a local zone |
| _Blocked_ | blocked by a list or a rule |
| _Cached_ | answered from the node's cache |
| _Forwarded_ | answered by a conditional forwarder |
| _Upstream_ | answered by an upstream resolver |
| _Refused_ | the client isn't in the allowed networks (_Settings → Access_) |
| _Error_ | no upstream or forwarder could answer, the client got SERVFAIL |

Click a row for the details: the response code, which upstream or forwarder answered, and for blocked queries which list or rule blocked it. _Trace this lookup_ opens the lookup tool for the same name, type and client. For a blocked query, _Add an allow rule_ opens _Allow & block rules_.

### Live updates

The log updates every 3 seconds while _Updating every 3 seconds_ shows next to the title. Click _Pause_ to keep the rows still while you read, and _Resume_ to continue.

### Filters

To narrow the log, use the fields above the table:

- The search field finds a text in the domain, the client or the answer.
- _Client IP_ shows one client.
- _All types_, _All results_ and _All nodes_ narrow it to one record type, result or node.

The log shows the newest 300 entries that match. The top lists on the _Overview_ (_Top domains_, _Top blocked domains_, _Top clients_) open the query log with the matching filter.

## Lookup tool

The _Lookup tool_ resolves a name the way it would be answered for a client and shows every step: the allowed networks, local zones, the client's blocking policy, blocking, forwarders, the cache and the upstreams. Use it to find out why a name is blocked, which zone or forwarder answers it, or why a client gets no answer.

![Lookup tool](/img/lookup.png)

To look up a name, enter the _Name_, choose the _Type_ and optionally the client in _As client_, then click _Look up_. Without a client, the lookup runs as `127.0.0.1`. Enter a client's address to see what that client gets, including its [client rule](filtering.md#client-rules).

The result shows how the name was answered (e.g. _Answered from a local zone_ or _Blocked_), the response code, and whether the answer is authoritative or DNSSEC validated. Below are the steps and the records of the answer.

The lookup runs on the controller with the same configuration as every node. It doesn't show up in the query log.
