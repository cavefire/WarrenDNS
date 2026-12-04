# Screenshots

Makes the screenshots of the web UI in `docs/images` (README) and `docs/website/public/img` (docs site).

```sh
./run.sh           # uses target/release/warrendns, builds it first if it is missing
./run.sh --build   # builds the web UI and the binary first
```

What it does (`shoot.mjs`):

1. starts a small cluster from the release binary (`stack.mjs`), on 127.0.0.1 only, each host with a temp data directory that is deleted afterwards: the controller `dns1` (web 28443, DNS 28353, DoT 28853), the node `dns2` (28444, 28354, 28854) that joins with the join token, and `dns3` (28445) that is not set up yet, for the wizard. Usage statistics and the update check are off
2. seeds the controller through the API (`seed.mjs`): zones (one in override mode), forwarders, blocklists, rules, client rules, a user, two tokens, DoT on every host and a certificate per host, signed by a made-up local CA (openssl)
3. fills the dashboard chart with 24 hours of made-up counters and the query log with an hour of made-up queries from LAN devices (`backfill.mjs`, `traffic.mjs`), sent to the controller as reports from dns2. The answers come from the lookup API with each device's address, so status, answer and blocking reason are what the server would really answer
4. logs in with headless Chrome and takes one screenshot after the other. Before every shot the loopback addresses of the demo hosts are replaced by the LAN addresses the demo pretends to have (`REWRITE` in `shoot.mjs`), and the hosts' system information by made-up servers
5. stops the hosts. Their logs stay in `out/`

The blocklists and lookups of public names go to the internet (the lists' URLs and Cloudflare).

| Shot | Page |
| --- | --- |
| dashboard, querylog, lookup | overview, query log with a blocked query opened, lookup of an ad domain as the phone |
| zone, override-zone | records of `home.lan` and of the override zone `example.com` |
| blocklists, rules, clients, upstreams, forwarders | the filtering and DNS lists |
| nodes, tls | cluster members and protocols, per-host certificates |
| access, settings, backup, audit | the manage pages |
| setup | the wizard of the host that is not set up, cut to the card |

`banner.png`, `features.png` and `cluster.png` are drawn, not taken here.

Options for `shoot.mjs` (also work with `run.sh`):

|                          |                                                     |
| ------------------------ | --------------------------------------------------- |
| `--only dashboard,setup` | only these shots                                    |
| `--out /tmp/shots`       | one other output folder instead of the two above    |

You need Node 20 or newer, Google Chrome and openssl. Chrome is found at the usual place, set `CHROME` if it is somewhere else, and `WARREN_BIN` for another binary. On a Mac the UI is rendered with SF Pro, Linux has no SF Pro, so set `SCREENSHOT_FONT` to a font that is installed (the GitHub workflow uses Inter).

## Only committing real changes

`node compare.mjs [dir]` compares the new pictures in `docs/images` (or `dir`) with the committed ones and puts every one back that looks the same (less than 0.1 % of the pixels differ, `SCREENSHOT_THRESHOLD` changes that). The made-up traffic is random, so the dashboard, query log and nodes pictures differ a bit every time.

The GitHub workflow (`.github/workflows/screenshots.yml`) runs on pushes to `main` that touch `web/` or this folder. It first builds the UI and hashes the build together with this folder. If screenshots were already taken for that hash it stops there, otherwise it builds the binary, takes them, runs `compare.mjs` on both folders and commits what is left.
