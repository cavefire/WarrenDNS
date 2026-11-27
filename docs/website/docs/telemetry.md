---
title: Usage statistics
---

# Usage statistics

WarrenDNS sends anonymous usage statistics, so we know which versions, operating systems and cluster sizes are in use. It sends no names, addresses, configuration or queries. You can turn it off on the _Settings_ page or with an environment variable.

## What is sent

Only the controller sends usage statistics. Nodes send nothing themselves and need no internet access for it. There are three events:

| Event | When | Hosts |
| --- | --- | --- |
| `hello` | About 10 seconds after the controller starts | One event for every host the controller knows, including nodes that haven't reported since the restart |
| `heartbeat` | Once a day after that | One event for every host that is online (the controller and every node that reported in the last minute) |
| `bye` | When the controller stops | One event for the controller |

If `hello` or `heartbeat` fails, the controller tries again an hour later. `bye` gets 5 seconds and isn't sent again, so a controller that is killed or crashes sends none.

So that `hello` can include the nodes right after a restart, the controller keeps each host's name, role, version and system information in its database. It updates that list at every heartbeat and on shutdown. The list stays on the controller, and only the fields below are sent.

`hello` and `heartbeat` hold exactly these fields:

| Field | Example | Meaning |
| --- | --- | --- |
| `role` | `controller` | `controller` or `node` |
| `version` | `1.4.0` | WarrenDNS version of that host |
| `cluster` | `3f9c2a71d04be8e5` | Anonymous id of the cluster, the same for the controller and all its nodes |
| `host` | `b71e04c9a2d35f80` | Anonymous id of this host, the same in every report |
| `os` | `Debian GNU/Linux` | Operating system name (in Docker the image's, e.g. `Alpine Linux`) |
| `os_version` | `12` | Operating system version |
| `kernel` | `Linux 6.1.0-28-amd64` | Kernel name and release (in Docker the host's) |
| `nodes` | `3` | Number of hosts in the report |
| `debug` | `false` | `true` only for development builds |

`bye` holds only `uptime_secs`: how many seconds the controller ran.

Every event also carries a `profileId`, which is the same value as `host`. The random id behind `cluster` and `host` is created on the first start and never leaves the controller. `cluster` is a hash of that id, and `host` a hash of the id and the host's name. Both stay the same, so the hosts of one cluster can be grouped and one host can be followed over time, but neither can be turned back into the random id or the name. Fields a host couldn't read are sent as `unknown`.

The CPU, memory, install type, host uptime, the number of zones, records or upstreams, host names, IP addresses, zone names, record contents, user names, e-mail addresses, the query log and the configuration itself are never sent.

The _Settings_ page shows exactly what will be sent under _Show what is sent_. This example is from a cluster with a controller and one node:

```json
[
  {
    "type": "track",
    "payload": {
      "name": "hello",
      "profileId": "b71e04c9a2d35f80",
      "properties": {
        "cluster": "3f9c2a71d04be8e5",
        "debug": false,
        "host": "b71e04c9a2d35f80",
        "kernel": "Linux 6.1.0-28-amd64",
        "nodes": 2,
        "os": "Debian GNU/Linux",
        "os_version": "12",
        "role": "controller",
        "version": "1.4.0"
      }
    }
  },
  {
    "type": "track",
    "payload": {
      "name": "heartbeat",
      "profileId": "5c93ad17e8f20b46",
      "properties": {
        "cluster": "3f9c2a71d04be8e5",
        "debug": false,
        "host": "5c93ad17e8f20b46",
        "kernel": "Linux 6.1.0-28-amd64",
        "nodes": 2,
        "os": "Debian GNU/Linux",
        "os_version": "12",
        "role": "node",
        "version": "1.4.0"
      }
    }
  },
  {
    "type": "track",
    "payload": {
      "name": "bye",
      "profileId": "b71e04c9a2d35f80",
      "properties": {
        "uptime_secs": 86400
      }
    }
  }
]
```

## Where it goes

The events go to our own [OpenPanel](https://openpanel.dev) server at `https://opapi.cavefire.net` over HTTPS (`POST /track`), one request per event. Like any web server it sees the IP address the request comes from. OpenPanel derives the country, region, city and approximate coordinates and an anonymous device id from it, and stores those but not the address. Events are kept for 5 years.

The privacy policy for the usage statistics is built into WarrenDNS: _Settings_ → _Usage statistics_ → _Privacy policy_. It works without internet access.

If the server can't be reached, nothing happens: the error is logged at debug level and shown on the _Settings_ page, the controller tries again an hour later, and DNS is never affected.

## Turning it off

On the _Settings_ page, turn off _Send anonymous usage statistics_ under _Usage statistics_. The setting applies to the whole cluster, and the change is recorded in the audit log.

`WARREN_TELEMETRY=off` on the controller turns it off regardless of the setting (`false`, `0` and `no` work too). The switch on the _Settings_ page then shows it as off. Nodes ignore the variable because they never send anything.

```yaml
environment:
  WARREN_TELEMETRY: "off"
```

## System information on the Nodes page

Every host also reports its OS and version, kernel, CPU architecture and count, memory, uptime and install type to the controller. The _Nodes_ page shows them below each host's name. This stays inside your cluster and is the same whether usage statistics are on or off.
