#!/usr/bin/env bash
#   coolify.sh deploy <commit>
#   coolify.sh preview <pr> <commit> <pr-url>
#   coolify.sh delete-preview <pr>
# token needs read, write, deploy, delete
set -euo pipefail

api() {
  local method=$1 path=$2
  shift 2
  curl -sS --fail-with-body -X "$method" \
    -H "Authorization: Bearer $COOLIFY_TOKEN" \
    -H 'Accept: application/json' \
    -H 'Content-Type: application/json' \
    "$COOLIFY_URL/api/v1$path" "$@"
}

wait_for() {
  local uuid=$1 status
  echo "deployment $uuid"
  for _ in $(seq 1 120); do
    status=$(api GET "/deployments/$uuid" | jq -r .status)
    case "$status" in
      finished) echo "finished"; return 0 ;;
      failed | cancelled*) echo "::error::deployment $uuid: $status"; return 1 ;;
    esac
    sleep 10
  done
  echo "::error::deployment $uuid still $status after 20 minutes"
  return 1
}

case "${1:-}" in
  deploy)
    commit=$2
    api PATCH "/applications/$COOLIFY_APP" -d "$(jq -n --arg c "$commit" '{git_commit_sha: $c}')" >/dev/null
    uuid=$(api POST "/deploy?uuid=$COOLIFY_APP&cancel_previous=queued" | jq -r '.deployments[0].deployment_uuid')
    wait_for "$uuid"
    ;;
  preview)
    pr=$2 commit=$3 url=$4
    body=$(jq -n --argjson pr "$pr" --arg c "$commit" --arg u "$url" \
      '{pull_request_id: $pr, pull_request_html_url: $u, git_type: "github", commit: $c, instant_deploy: false}')
    api POST "/applications/$COOLIFY_APP/previews" -d "$body" >/dev/null
    # app also has warrendns.net (redirect), preview only needs the docs name
    api PATCH "/applications/$COOLIFY_APP/previews/$pr" \
      -d "$(jq -n --arg d "https://preview-$pr.docs.warrendns.net" '{domains: $d}')" >/dev/null
    uuid=$(api POST "/deploy?uuid=$COOLIFY_APP&pr=$pr&cancel_previous=building" | jq -r '.deployments[0].deployment_uuid')
    wait_for "$uuid"
    ;;
  delete-preview)
    pr=$2
    code=$(curl -sS -o /dev/null -w '%{http_code}' -X DELETE \
      -H "Authorization: Bearer $COOLIFY_TOKEN" -H 'Accept: application/json' \
      "$COOLIFY_URL/api/v1/applications/$COOLIFY_APP/previews/$pr")
    case "$code" in
      2* | 404) echo "preview $pr: $code" ;;
      *) echo "::error::deleting preview $pr: HTTP $code"; exit 1 ;;
    esac
    ;;
  *)
    echo "usage: $0 deploy <commit> | preview <pr> <commit> <pr-url> | delete-preview <pr>" >&2
    exit 2
    ;;
esac
