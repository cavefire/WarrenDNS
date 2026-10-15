---
title: Usage statistics
---

# Usage statistics

WarrenDNS sends anonymous usage statistics, so we know which versions, operating systems and cluster sizes are in use. It sends no names, addresses, configuration or queries. You can turn it off on the _Settings_ page or with an environment variable.

## What is sent

About a minute after the controller starts, and then once a day, the controller sends one `heartbeat` event for every host that is online (itself and every node that reported in the last minute). If a report fails, it tries again an hour later. Nodes send nothing themselves and need no internet access for it.

Each event holds exactly these fields:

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

Aptabase also needs a few fixed fields in every event: the OS name and version and the WarrenDNS version again, `locale` (always `en`), `isDebug` and the SDK name, plus a session id. The session id is a hash of a random id of your cluster, the host's name and the date. The random id is created on the first start and never leaves the controller, so the hosts of one cluster can be told apart without their names. `cluster` is a different hash of the same random id, and `host` a hash of the random id and the host's name. Both stay the same, so the hosts of one cluster can be grouped and one host can be followed over time, but neither can be turned back into the random id, the name or the session ids. The session id changes every day. Fields a host couldn't read are sent as `unknown`.

The CPU, memory, install type, uptime, the number of zones, records or upstreams, host names, IP addresses, zone names, record contents, user names, e-mail addresses, the query log and the configuration itself are never sent.

The _Settings_ page shows exactly what the next report will send under _Show what is sent_. This example is from a cluster with a controller and one node:

```json
[
  {
    "timestamp": "2026-10-03T18:29:35.132Z",
    "sessionId": "9f6a546f-5877-a4bb-5053-89d00ba2d33c",
    "eventName": "heartbeat",
    "systemProps": {
      "isDebug": false,
      "locale": "en",
      "osName": "Debian GNU/Linux",
      "osVersion": "12",
      "appVersion": "1.4.0",
      "sdkVersion": "warrendns@1.4.0"
    },
    "props": {
      "cluster": "3f9c2a71d04be8e5",
      "host": "b71e04c9a2d35f80",
      "kernel": "Linux 6.1.0-28-amd64",
      "nodes": 2,
      "os": "Debian GNU/Linux",
      "os_version": "12",
      "role": "controller",
      "version": "1.4.0"
    }
  },
  {
    "timestamp": "2026-10-03T18:29:35.132Z",
    "sessionId": "bf7a606a-88fb-ae65-f2da-eb670d270f1b",
    "eventName": "heartbeat",
    "systemProps": {
      "isDebug": false,
      "locale": "en",
      "osName": "Debian GNU/Linux",
      "osVersion": "12",
      "appVersion": "1.4.0",
      "sdkVersion": "warrendns@1.4.0"
    },
    "props": {
      "cluster": "3f9c2a71d04be8e5",
      "host": "5c93ad17e8f20b46",
      "kernel": "Linux 6.1.0-28-amd64",
      "nodes": 2,
      "os": "Debian GNU/Linux",
      "os_version": "12",
      "role": "node",
      "version": "1.4.0"
    }
  }
]
```

## Where it goes

The events go to our own [Aptabase](https://aptabase.com) server at `https://tele.warrendns.net` over HTTPS (`POST /api/v0/events`). Like any web server it sees the IP address the request comes from. Aptabase derives the country and region and an anonymous user id from it, and stores those but not the address. Events are kept for 5 years.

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
