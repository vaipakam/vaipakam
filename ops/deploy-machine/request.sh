#!/usr/bin/env bash
# Asks the sending machine for a deploy, from the login account (README.md).
#
#   deploy-request deploy/testnets-<name>
#   deploy-request deploy/testnets-<name> "line <n> repeat|done"
#
# It only writes the request file. The machine reads it, checks the tag
# itself and refuses anything that is not a signed deploy tag, so nothing here
# is trusted.
set -euo pipefail

main() {
  local tag="${1:-}" answer="${2:-}" spool="${DEPLOY_SPOOL:-/var/spool/vaipakam-deploy}" new
  [[ "$tag" =~ ^deploy/testnets-[a-z0-9][a-z0-9.-]{0,60}$ ]] || { echo "usage: deploy-request deploy/testnets-<name> [\"line <n> repeat|done\"]" >&2; return 2; }
  [ -z "$answer" ] || [[ "$answer" =~ ^line\ [0-9]{1,4}\ (repeat|done)$ ]] || { echo "the answer is \"line <n> repeat\" or \"line <n> done\"" >&2; return 2; }
  # Written whole, then moved into place: the machine starts on the name
  # `request`, so it never reads half a file.
  new=$(mktemp "$spool/.new.XXXXXX")
  printf '%s\n%s\n' "$tag" "$answer" > "$new"
  chmod 644 "$new"
  mv -T "$new" "$spool/request"
  echo "asked for $tag${answer:+ ($answer)}; read the progress with: deploy-status"
}

main "$@"
