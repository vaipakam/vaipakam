#!/usr/bin/env bash
# Installs, or moves to a new commit, the certificate watch on its own small
# machine, never the keeper's (ops/cert-watch/README.md).
#
#   C=<full commit sha on main>
#   curl -fsSL -o install.sh "https://raw.githubusercontent.com/vaipakam/vaipakam/$C/ops/cert-watch/install.sh"
#   sudo bash install.sh "$C"
#
# Download first and run second, so a transfer cut short can never run half a
# script; the body is one function called on the last line for the same
# reason.
#
# A deploy is a deliberate act, never a merge: the watch runs the commit an
# operator named, and that commit must be on main (reviewed).
#
# Safe to run again. It creates the env file from its template only when the
# file does not exist, never overwrites one, and never ENABLES or STARTS the
# service: the watch ships disarmed, and starting it is the cutover in the
# README, done once the env file is filled in.
#
# Needs systemd 247+ (LoadCredential=) and Node 22.18+ at /usr/local/bin/node.
# Install that Node first (the official Node 22 build, placed at that path).
# The watch has no dependencies, so nothing is downloaded but the source.
set -euo pipefail

main() {
  local commit="${1:-}"
  local REPO_URL="https://github.com/vaipakam/vaipakam.git"
  local ROOT=/opt/vaipakam-cert-watch
  local UNITS=(vaipakam-cert-watch.service vaipakam-cert-watch-failed.service)

  log() { echo "[cert-watch-install] $*"; }
  die() { echo "[cert-watch-install] $*" >&2; exit 1; }
  umask 022

  [[ "$commit" =~ ^[0-9a-f]{40}$ ]] || die "usage: sudo bash install.sh <full 40-character commit sha on main>"
  [ "$(id -u)" -eq 0 ] || die "run as root (sudo)"
  local systemd_version
  systemd_version="$(systemctl --version | awk 'NR==1 { print $2 }')"
  [ "${systemd_version%%.*}" -ge 247 ] 2>/dev/null || die "systemd ${systemd_version:-unknown} is too old: 247 or newer is needed"
  [ -x /usr/local/bin/node ] || die "no Node at /usr/local/bin/node: install Node 22.18 or newer there first"
  /usr/local/bin/node --input-type=module -e 'process.exit(import.meta.main === true ? 0 : 1)' \
    || die "Node $(/usr/local/bin/node -v) at /usr/local/bin/node does not set import.meta.main: 22.18 or newer is needed"

  # One install at a time, for the whole run.
  exec 9>/run/vaipakam-cert-watch-deploy.lock
  flock -n 9 || { log "waiting for another cert-watch install to finish"; flock 9; }

  export DEBIAN_FRONTEND=noninteractive
  command -v git >/dev/null || { apt-get update -q >/dev/null; apt-get install -y -q git ca-certificates >/dev/null; }

  mkdir -p "$ROOT/releases"
  chmod 755 "$ROOT" "$ROOT/releases"

  if [ ! -d "$ROOT/repo/.git" ]; then
    log "cloning $REPO_URL"
    rm -rf "$ROOT/repo"
    git clone --quiet --filter=blob:none --no-checkout "$REPO_URL" "$ROOT/repo"
  fi
  git -C "$ROOT/repo" remote set-url origin "$REPO_URL"
  git -C "$ROOT/repo" fetch --quiet origin "+refs/heads/main:refs/remotes/origin/main"
  git -C "$ROOT/repo" cat-file -e "${commit}^{commit}" 2>/dev/null || die "commit $commit is not in $REPO_URL"
  git -C "$ROOT/repo" merge-base --is-ancestor "$commit" origin/main || die "commit $commit is not on main: only reviewed code is deployed"
  git -C "$ROOT/repo" cat-file -e "${commit}:ops/cert-watch/install.sh" 2>/dev/null \
    || die "commit $commit has no certificate watch"

  local rel="$ROOT/releases/$commit"
  if [ ! -f "$rel/.complete" ]; then
    log "building release $commit"
    rm -rf "$rel"
    local build
    build="$(mktemp -d "$ROOT/releases/.build.XXXXXX")"
    # Only the watch itself: it has no dependencies.
    git -C "$ROOT/repo" archive "$commit" ops/cert-watch | tar -x --no-same-owner -C "$build"
    rm -rf "$build/ops/cert-watch/test"
    echo "$commit" > "$build/SOURCE_COMMIT"
    chown -R root:root "$build"
    chmod -R go-w "$build"
    touch "$build/.complete"
    mv -T "$build" "$rel"
  fi
  chmod 755 "$rel"

  # The check runs against the release about to become current, the way the
  # unit runs it: a throwaway dynamic user, an empty environment, through a
  # link, no network. It must print its "release ok" line.
  ln -sfnT "$rel" "$ROOT/.candidate"
  local out
  out="$(systemd-run --quiet --wait --pipe --collect \
    --unit=vaipakam-cert-watch-check \
    -p DynamicUser=yes \
    -p ProtectSystem=strict -p ProtectHome=yes -p PrivateTmp=yes -p PrivateDevices=yes \
    -p PrivateNetwork=yes -p NoNewPrivileges=yes \
    /usr/bin/env -i /usr/local/bin/node --max-old-space-size=64 \
    "$ROOT/.candidate/ops/cert-watch/src/main.mjs" --check)" \
    || die "the check failed on release $commit; current is unchanged"
  grep -q "^cert-watch: release ok" <<<"$out" \
    || die "the check printed no 'release ok' line on release $commit; current is unchanged"
  log "$out"
  rm -f "$ROOT/.candidate"

  local previous
  previous="$(basename "$(readlink "$ROOT/current" 2>/dev/null || true)")"

  local u
  for u in "${UNITS[@]}"; do
    install -m 644 "$rel/ops/cert-watch/$u" /etc/systemd/system/
  done
  ln -sfn "$rel" "$ROOT/current.new"
  mv -T "$ROOT/current.new" "$ROOT/current"
  systemctl daemon-reload

  # Keep the release now in use and the one it replaced; nothing else.
  local r
  for r in "$ROOT"/releases/*; do
    r="$(basename "$r")"
    [[ "$r" =~ ^[0-9a-f]{40}$ ]] || continue
    [ "$r" = "$commit" ] || [ "$r" = "$previous" ] || rm -rf "${ROOT:?}/releases/$r"
  done
  rm -rf "$ROOT"/releases/.build.*

  [ -L /etc/vaipakam ] && die "/etc/vaipakam must not be a link; fix it by hand and re-run"
  install -d -o root -g root -m 750 /etc/vaipakam
  local env_file=/etc/vaipakam/cert-watch.env
  [ -L "$env_file" ] && die "$env_file must not be a link; fix it by hand and re-run"
  if [ ! -e "$env_file" ]; then
    install -m 600 -o root -g root "$rel/ops/cert-watch/cert-watch.env.example" "$env_file"
    log "created $env_file from the template; fill it in before the cutover"
  fi
  [ -f "$env_file" ] || die "$env_file must be a regular file; fix it by hand and re-run"
  install -m 600 -o root -g root "$env_file" /etc/vaipakam/.cert-watch.env.new
  mv -Tf /etc/vaipakam/.cert-watch.env.new "$env_file"

  if systemctl is-active --quiet vaipakam-cert-watch.service; then
    systemctl restart vaipakam-cert-watch.service
    log "restarted the running watch on release $commit"
  fi
  log "release $commit is current."
  log "first time only (README §3):"
  log "  sudoedit $env_file"
  log "  systemctl enable --now vaipakam-cert-watch.service"
}

main "$@"
