#!/usr/bin/env bash
# builds first if there's no binary (or --build). rest goes to shoot.mjs, e.g. --only dashboard,nodes
set -euo pipefail
cd "$(dirname "$0")"

bin="${WARREN_BIN:-../../target/release/warrendns}"
if [ "${1:-}" = "--build" ] || [ ! -x "$bin" ]; then
  [ "${1:-}" = "--build" ] && shift
  (cd ../../web && npm ci --no-audit --no-fund && npm run build)
  (cd ../.. && cargo build --release --locked)
fi

[ -d node_modules ] || npm ci --no-fund --no-audit
node --no-warnings shoot.mjs "$@"
