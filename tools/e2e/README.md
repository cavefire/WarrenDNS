# End-to-end smoke test

Starts a fresh WarrenDNS from the release binary and clicks through the web UI with headless Chrome. Takes about 30 seconds.

```sh
cd tools/e2e
npm ci
npm run build   # web UI + cargo build --release, skip it if target/release/warrendns is current
npm test
```

What it covers, in this order (one instance, every step builds on the one before):

1. the setup wizard creates a cluster (including the password mismatch error), sign in (including a wrong password)
2. every page of the sidebar loads
3. upstream resolvers: adds a fake upstream that the test runs itself and turns off Cloudflare and Quad9, so nothing goes to the internet
4. creates a zone, adds A, CNAME and UPSTREAM records, checks the record list and asks the DNS port over UDP (A, CNAME chain, UPSTREAM goes to the fake upstream, NXDOMAIN, automatic PTR)
5. switches the zone to override mode: names without records now come from upstream, and the record list says so
6. Nodes, _Protocols & web port_: turns DoT on in the default and checks that the port opens
7. TLS certificates: sets the names, downloads the controller's signing request, signs it with a throwaway CA made with openssl, uploads the chain (no key), checks the details and that DoT serves it, removes it again
8. Settings: changes a value, saves, reloads
9. Users & groups: creates a token with the Zone admin permission, uses it against the REST API (read and write), revokes it
10. Your account: a wrong current password is refused, the password changes and back again
11. signs out

The instance listens on 127.0.0.1 only: web 27443, DNS 27353, DoT 27853, metrics 27153, plus the fake upstream on UDP 27354. The data directory is a new temp directory that is deleted afterwards, the shell's `WARREN_*` variables are not passed on. The update check and the usage statistics are off.

Text is matched case-insensitively and fields are found through their labels, so small copy changes don't break the test.

The first failing step stops the run. It prints what it waited for, saves a screenshot to `out/failure-<step>.png` and shows the end of the server log (`out/warrendns.log`). An uncaught error in the page or a 5xx answer fails the step too.

You need Node 20 or newer, Google Chrome (set `CHROME` if it is not at the usual place) and openssl. Other settings:

|                     |                                                   |
| ------------------- | ------------------------------------------------- |
| `WARREN_BIN`        | binary to test, default `target/release/warrendns` |
| `E2E_HEADFUL=1`     | show the browser                                  |
| `E2E_SLOWMO=100`    | milliseconds between browser actions              |
| `E2E_TIMEOUT_MS`    | how long to wait for an element, default 10000    |

## Known bugs

Checks for known bugs run at the end and are reported as `SKIPPED, known bug` without failing the run. When one passes, the bug is fixed: make the check a normal step and remove it here (BUG-1, BUG-2 and BUG-3 went that way).

None at the moment. BUG-1 (a CNAME target without a dot) and BUG-3 (an empty error toast) were fixed and are normal steps now.

## CI

`.github/workflows/e2e.yml` runs it on pushes and pull requests to `main` and uploads `out/` when it fails.
