#!/usr/bin/env bash
# packages.sh <version> <dir with .deb/.rpm>
# rpm uploads go to the *-hosted repos, the yum groups sign the metadata
set -euo pipefail
version=$1 dir=$2

# /testing gets every tag, root only releases
repos=(/testing)
[[ "$version" == *-* ]] || repos+=("")

upload() {
  # creds via stdin so they don't show up in ps
  printf 'user = "%s:%s"\n' "$PACKAGES_USER" "$PACKAGES_PASSWORD" |
    curl -sS --fail-with-body --retry 3 -K - -o /dev/null -w "%{http_code} $1\n" "${@:2}"
}

shopt -s nullglob
debs=("$dir"/*.deb) rpms=("$dir"/*.rpm)
[ ${#debs[@]} -gt 0 ] && [ ${#rpms[@]} -gt 0 ] || { echo "::error::no packages in $dir"; exit 1; }

for repo in "${repos[@]}"; do
  for f in "${debs[@]}"; do
    upload "deb.public.creg.top$repo/${f##*/}" -H 'Content-Type: multipart/form-data' --data-binary "@$f" \
      "https://deb.public.creg.top$repo/"
  done
  for f in "${rpms[@]}"; do
    upload "yum.public.creg.top$repo/${f##*/}" --upload-file "$f" "https://yum.public.creg.top$repo/${f##*/}"
  done
done
