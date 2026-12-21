#!/usr/bin/env bash
# Installs, or moves to a new commit, the machine cross-watch
# (ops/cross-watch/README.md) on a small always-on Ubuntu machine that is NOT
# one of the machines it watches.
#
#   C=<full commit sha on main>
#   curl -fsSL -o install.sh "https://raw.githubusercontent.com/vaipakam/vaipakam/$C/ops/cross-watch/install.sh"
#   sudo bash install.sh "$C"
#
# Download first and run second, so a transfer cut short can never run half a
# script; the body is one function called on the last line for the same
# reason.
#
# The code it runs is the commit an operator named, and that commit must be on
# main (reviewed). Nothing here follows a branch. The watch has no
# dependencies, so the release is the watch's own files and nothing else.
#
# Safe to run again. It creates the env file from its template only when the
# file does not exist, never overwrites one, and never ENABLES or STARTS the
# timer: that is the cutover in the README, done once the env file is filled
# in.
#
# Needs systemd 247+ (LoadCredential=) and Node 22+ at /usr/local/bin/node.
set -euo pipefail

main() {
  local commit="${1:-}"
  local REPO_URL="https://github.com/vaipakam/vaipakam.git"
  local ROOT=/opt/vaipakam-cross-watch
  local KIT=ops/cross-watch

  log() { echo "[cross-watch-install] $*"; }
  die() { echo "[cross-watch-install] $*" >&2; exit 1; }
  umask 022

  [[ "$commit" =~ ^[0-9a-f]{40}$ ]] || die "usage: sudo bash install.sh <full 40-character commit sha on main>"
  [ "$(id -u)" -eq 0 ] || die "run as root (sudo)"
  local systemd_version
  systemd_version="$(systemctl --version | awk 'NR==1 { print $2 }')"
  [ "${systemd_version%%.*}" -ge 247 ] 2>/dev/null || die "systemd ${systemd_version:-unknown} is too old: 247 or newer is needed"
  [ -x /usr/local/bin/node ] || die "no Node at /usr/local/bin/node: install Node 22 first"
  local node_major
  node_major="$(/usr/local/bin/node -p 'process.versions.node.split(".")[0]')"
  [ "$node_major" -ge 22 ] 2>/dev/null || die "Node $node_major at /usr/local/bin/node: 22 or newer is needed"

  exec 9>/run/vaipakam-cross-watch-deploy.lock
  flock -n 9 || { log "waiting for another cross-watch install to finish"; flock 9; }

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
  git -C "$ROOT/repo" cat-file -e "${commit}:$KIT/src/watch.mjs" 2>/dev/null || die "commit $commit has no $KIT"

  local rel="$ROOT/releases/$commit"
  if [ ! -f "$rel/.complete" ]; then
    log "building release $commit"
    rm -rf "$rel"
    local build
    build="$(mktemp -d "$ROOT/releases/.build.XXXXXX")"
    git -C "$ROOT/repo" archive "$commit" "$KIT" | tar -x --no-same-owner -C "$build"
    echo "$commit" > "$build/SOURCE_COMMIT"
    chown -R root:root "$build"
    chmod -R go-w "$build"
    chmod 755 "$build"
    touch "$build/.complete"
    mv -T "$build" "$rel"
  fi

  ln -sfn "$rel" "$ROOT/current.new"
  mv -T "$ROOT/current.new" "$ROOT/current"
  log "current release: $commit"

  install -d -o root -g root -m 755 /etc/vaipakam
  if [ ! -e /etc/vaipakam/cross-watch.env ]; then
    install -o root -g root -m 600 "$rel/$KIT/cross-watch.env.example" /etc/vaipakam/cross-watch.env
    log "created /etc/vaipakam/cross-watch.env from its template: fill it in with sudoedit"
  fi
  chown root:root /etc/vaipakam/cross-watch.env
  chmod 600 /etc/vaipakam/cross-watch.env

  local unit
  for unit in vaipakam-cross-watch.service vaipakam-cross-watch.timer; do
    install -o root -g root -m 644 "$rel/$KIT/$unit" "/etc/systemd/system/$unit"
  done
  systemctl daemon-reload

  # Keep the current release and the one before it.
  local keep
  keep="$(readlink -f "$ROOT/current")"
  local old
  for old in $(ls -1dt "$ROOT"/releases/*/ 2>/dev/null | tail -n +3); do
    [ "$(readlink -f "$old")" = "$keep" ] || rm -rf "$old"
  done

  if systemctl is-enabled --quiet vaipakam-cross-watch.timer; then
    log "the timer is enabled: the next run uses this release"
  else
    log "installed; the timer is NOT enabled. Fill in /etc/vaipakam/cross-watch.env, run 'systemctl start vaipakam-cross-watch.service' once and read its journal, then 'systemctl enable --now vaipakam-cross-watch.timer'"
  fi
}

main "$@"
