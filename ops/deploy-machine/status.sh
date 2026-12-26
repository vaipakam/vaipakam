#!/usr/bin/env bash
# What the sending machine is doing, for the login account (README.md). It
# reads only what the services published.
set -euo pipefail
HOME_DIR="${DEPLOY_HOME:-/var/lib/vaipakam-deploy}"
for u in vaipakam-deploy-prepare vaipakam-deploy-send; do
  printf '%-26s %s (last result: %s)\n' "$u" "$(systemctl show -p ActiveState --value "$u.service")" "$(systemctl show -p Result --value "$u.service")"
done
[ ! -s "$HOME_DIR/public/refused" ] || cat "$HOME_DIR/public/refused"
[ ! -s "$HOME_DIR/public/status.log" ] || tail -n "${1:-20}" "$HOME_DIR/public/status.log"
