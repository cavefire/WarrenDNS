#!/bin/sh
# runs as root. don't write into /run/warrendns, the service user owns that
# and the request file there is only a trigger, never read
set -u
umask 022
rm -f /run/warrendns/update
status=${RUNTIME_DIRECTORY:-/run/warrendns-update}
mkdir -p "$status"
rm -f "$status/failed" "$status/failed.tmp"

fail() {
    echo "$1" >&2
    if [ -d "$status" ] && [ ! -L "$status" ]; then
        rm -f "$status/failed.tmp"
        printf '%s\n' "$1" > "$status/failed.tmp" && mv -f "$status/failed.tmp" "$status/failed"
    fi
    exit 1
}

tail_of() { printf '%s' "$1" | tail -n 3 | tr '\n' ' '; }

if command -v dpkg-query >/dev/null 2>&1 && dpkg-query -W warrendns >/dev/null 2>&1; then
    version() { dpkg-query -W -f '${Version}' warrendns; }
    before=$(version)
    export DEBIAN_FRONTEND=noninteractive
    warning=
    out=$(apt-get update -q 2>&1) || warning=" (apt-get update failed: $(tail_of "$out"))"
    out=$(apt-get install -y -q --only-upgrade -o Dpkg::Options::=--force-confold warrendns 2>&1) \
        || fail "apt-get install failed: $(tail_of "$out")$warning"
    candidate=$(apt-cache policy warrendns 2>/dev/null | awk '/Candidate:/ { print $2 }')
    [ "$candidate" != "$before" ] || warning="$warning (apt knows no newer version: is https://deb.public.creg.top in the apt sources?)"
elif command -v rpm >/dev/null 2>&1 && rpm -q warrendns >/dev/null 2>&1; then
    version() { rpm -q --qf '%{VERSION}-%{RELEASE}' warrendns; }
    before=$(version)
    if command -v dnf >/dev/null 2>&1; then pm=dnf; else pm=yum; fi
    out=$($pm -y -q --refresh upgrade warrendns 2>&1) || fail "$pm upgrade failed: $(tail_of "$out")"
else
    fail "warrendns is not installed as a deb or rpm package"
fi

after=$(version)
echo "warrendns $before -> $after"
[ "$before" != "$after" ] || fail "no newer version of warrendns in the package repository yet ($before is installed)${warning:-}"
