---
title: Filtering
sidebar_label: Filtering
---

# Blocking ads and trackers

WarrenDNS blocks names from blocklists you subscribe to and from your own rules. Client rules change blocking for single networks or devices. Local zones are answered before blocking, so blocking never hides your own records.

For every query that isn't answered from a local zone, the first match wins:

1. Your allow rules.
2. Your block rules.
3. Exceptions in the subscribed lists (`@@||domain^`).
4. Blocked names in the subscribed lists.

A name that matches nothing is resolved normally. If the answer is a CNAME to a blocked name, it is blocked too. This catches trackers that hide behind a name on the site's own domain.

## Blocklists

To subscribe to a list, click _Add blocklist_ on _Blocklists_, enter a _Name_ and the _URL_ and save. The dialog suggests some popular lists: StevenBlack unified hosts, AdGuard DNS filter, OISD small and HaGeZi Multi NORMAL. Click one to fill in name and URL.

![Blocklists](/img/blocklists.png)

These formats are read:

| Format | Example | Blocks |
| --- | --- | --- |
| hosts file | `0.0.0.0 ads.example.com` | the name |
| plain domain list | `ads.example.com` | the name |
| AdGuard/Adblock | `\|\|example.com^` | the domain and all its subdomains |
| AdGuard/Adblock exception | `@@\|\|good.example.com^` | nothing, it allows the domain and its subdomains |

Lines starting with `#`, `!` or `[` are comments. Rules with paths, regular expressions or `$` options are skipped, since they don't apply to DNS.

Every node downloads the lists itself and downloads them again after _List refresh_ (_Settings → Blocking_, 24 hours by default). _Refresh now_ downloads them on the controller right away; nodes keep their schedule. The table shows how many rules each list has and when it was last updated. A list that couldn't be downloaded shows _Error_; point at it to see why. On the _Nodes_ page, _List rules_ shows the rules every node has loaded, with a mark when a list failed there.

To stop using a list for a while, turn off its toggle.

## Allow and block rules

Your own rules win over the lists. Use an allow rule for a name that a list blocks by mistake, and a block rule for a name no list covers.

To add one, click _Add rule_ on _Allow & block rules_, choose the _Action_ (_Block_ or _Allow_) and enter the _Domain_. With _Include all subdomains_ on (the default), the rule covers the domain and every name below it: `example.com` also matches `ads.example.com`. Turn it off to match only the exact name. A leading `*.` is dropped, so `*.example.com` is the same as `example.com` with subdomains.

The list shows each rule with "and subdomains" or "exact name only".

Your rules apply to every client that has blocking on, whichever lists its client rule selects.

The query log helps here: a blocked entry says which list or rule blocked it and links to _Add an allow rule_, see [Query log](query-log-and-lookup.md).

## Client rules

Clients without a client rule are blocked with all enabled lists. A client rule changes that for an IP address or a network, for example no blocking for your servers or only one list for the children's devices.

To add one, click _Add client rule_ on _Client rules_ and fill in:

- _Name_, e.g. `Servers`.
- _IP address or network_, e.g. `10.0.10.0/24` or `192.168.1.50`.
- _Block ads and trackers for these clients_: turn it off for no blocking at all.
- _Lists that apply_: _All enabled lists_, or turn that off and pick lists.
- _Pause blocking_: turns blocking off for these clients for 15 minutes, 1 hour or 8 hours. _Resume now_ ends a pause early.

![Client rules](/img/clients.png)

When several client rules match a client, the most specific one wins: a rule for `192.168.1.50` wins over one for `192.168.1.0/24`.

## Blocked answers

Under _Settings → Blocking_, _Blocked answer_ sets what a client gets for a blocked name:

- _0.0.0.0 / :: (null IP)_, the default: `0.0.0.0` for A queries, `::` for AAAA queries and an empty answer for other types. Clients fail fast and don't try other servers.
- _NXDOMAIN (name does not exist)_.

_Blocked answer TTL_ is how long clients cache a blocked answer, 60 seconds by default.

## Turning blocking off

To pause blocking everywhere for a while, use _Pause blocking_ on the _Overview_: 5 min, 30 min or 1 hour on all nodes. _Resume blocking_ ends the pause early.

To turn blocking off for good, turn off _Ad and tracker blocking_ under _Settings → Blocking_. The _Overview_ then shows _Blocking disabled in settings_.

To turn it off for some clients only, use a [client rule](#client-rules).

The [API](../api.md) manages lists and rules too.
