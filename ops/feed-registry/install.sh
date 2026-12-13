#!/usr/bin/env bash
# Installs, or moves to a new commit, the feed registry service on an
# always-on Ubuntu machine (ops/feed-registry/README.md).
#
#   C=<full commit sha on main>
#   curl -fsSL -o install.sh "https://raw.githubusercontent.com/vaipakam/vaipakam/$C/ops/feed-registry/install.sh"
#   sudo bash install.sh "$C"
#
# Download first and run second, so a transfer cut short can never run half a
# script; the body is one function called on the last line for the same
# reason.
#
# A deploy is a DELIBERATE act, never a merge: the service signs governance
# proposals, and what it proposes is the reviewed bindings file of the commit
# an operator named, which must be on main. Nothing here follows a branch.
#
# Safe to run again. It creates the env file from its template only when the
# file does not exist, never overwrites it, and never ENABLES or STARTS the
# timer: enabling it is the service's arming, done once the env file is filled
# in and the key appointed on each chain (README §4).
#
# Needs systemd 247+ (LoadCredential=) and Node 22.18+ at /usr/local/bin/node.
# On the keeper machine the keeper's own install provides that Node.
set -euo pipefail

main() {
  local commit="${1:-}"
  local REPO_URL="https://github.com/vaipakam/vaipakam.git"
  local ROOT=/opt/vaipakam-feed-registry
  local NAME=feed-registry

  log() { echo "[feed-registry-install] $*"; }
  die() { echo "[feed-registry-install] $*" >&2; exit 1; }
  umask 022

  [[ "$commit" =~ ^[0-9a-f]{40}$ ]] || die "usage: sudo bash install.sh <full 40-character commit sha on main>"
  [ "$(id -u)" -eq 0 ] || die "run as root (sudo)"
  local systemd_version
  systemd_version="$(systemctl --version | awk 'NR==1 { print $2 }')"
  [ "${systemd_version%%.*}" -ge 247 ] 2>/dev/null || die "systemd ${systemd_version:-unknown} is too old: 247 or newer is needed"
  [ -x /usr/local/bin/node ] || die "no Node at /usr/local/bin/node: install Node 22 first (the keeper's install.sh does)"
  /usr/local/bin/node --input-type=module -e 'process.exit(import.meta.main === true ? 0 : 1)' \
    || die "Node $(/usr/local/bin/node -v) at /usr/local/bin/node does not set import.meta.main: 22.18 or newer is needed"

  exec 9>/run/vaipakam-feed-registry-deploy.lock
  flock -n 9 || { log "waiting for another feed registry install to finish"; flock 9; }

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
  git -C "$ROOT/repo" cat-file -e "${commit}:ops/feed-registry/install.sh" 2>/dev/null \
    || die "commit $commit has no feed registry service"

  local rel="$ROOT/releases/$commit"
  if [ ! -f "$rel/.complete" ]; then
    log "building release $commit"
    rm -rf "$rel"
    local build
    build="$(mktemp -d "$ROOT/releases/.build.XXXXXX")"
    # Only what the service runs: the contracts package (its scripts and
    # compiled ABIs), every chain's reviewed bindings file, the workspace
    # manifests pnpm needs to honour the lockfile, and this kit for the units.
    local bindings
    mapfile -t bindings < <(git -C "$ROOT/repo" ls-tree -r --name-only "$commit" contracts/deployments | grep '/feed-bindings\.json$')
    git -C "$ROOT/repo" archive "$commit" package.json pnpm-lock.yaml pnpm-workspace.yaml packages/contracts ops/feed-registry "${bindings[@]}" \
      | tar -x --no-same-owner -C "$build"
    # Dependencies exactly as the lockfile pins them, checked against its
    # hashes. --ignore-scripts: nothing a package ships runs during install.
    (
      cd "$build"
      HOME="$build/.home" COREPACK_HOME="$build/.corepack" COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
        /usr/local/bin/corepack pnpm install --frozen-lockfile --ignore-scripts --filter '@vaipakam/contracts' \
        --store-dir "$build/.store" >/dev/null
    )
    rm -rf "$build/.home" "$build/.corepack"
    echo "$commit" > "$build/SOURCE_COMMIT"
    chown -R root:root "$build"
    chmod -R go-w "$build"
    touch "$build/.complete"
    mv -T "$build" "$rel"
  fi
  chmod 755 "$rel"

  # The check runs the way the unit runs the service: as a throwaway dynamic
  # user, with an empty environment, through a link to the release, with no
  # network. It must print its "release ok" line; a release that fails it
  # never becomes current.
  ln -sfnT "$rel" "$ROOT/.candidate"
  local out
  out="$(systemd-run --quiet --wait --pipe --collect \
    --unit="vaipakam-$NAME-check" \
    -p DynamicUser=yes \
    -p ProtectSystem=strict -p ProtectHome=yes -p PrivateTmp=yes -p PrivateDevices=yes \
    -p PrivateNetwork=yes -p NoNewPrivileges=yes \
    /usr/bin/env -i /usr/local/bin/node --max-old-space-size=128 \
    "$ROOT/.candidate/packages/contracts/scripts/feed-registry-service.mjs" --check)" \
    || die "the check failed on release $commit; current is unchanged"
  grep -q "^feed-registry: release ok " <<<"$out" \
    || die "the check printed no 'release ok' line on release $commit; current is unchanged"
  log "$out"
  rm -f "$ROOT/.candidate"

  local previous
  previous="$(basename "$(readlink "$ROOT/current" 2>/dev/null || true)")"

  install -m 644 "$rel/ops/feed-registry/vaipakam-$NAME.service" /etc/systemd/system/
  install -m 644 "$rel/ops/feed-registry/vaipakam-$NAME.timer" /etc/systemd/system/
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
  local env_file="/etc/vaipakam/$NAME.env"
  [ -L "$env_file" ] && die "$env_file must not be a link; fix it by hand and re-run"
  if [ ! -e "$env_file" ]; then
    install -m 600 -o root -g root "$rel/ops/feed-registry/$NAME.env.example" "$env_file"
    log "created $env_file from the template; fill it in before arming"
  fi
  [ -f "$env_file" ] || die "$env_file must be a regular file; fix it by hand and re-run"
  install -m 600 -o root -g root "$env_file" "/etc/vaipakam/.$NAME.env.new"
  mv -Tf "/etc/vaipakam/.$NAME.env.new" "$env_file"

  log "release $commit is current. The timer is NOT enabled; to arm (README §4):"
  log "  sudoedit $env_file"
  log "  systemctl start vaipakam-$NAME.service   # one run now"
  log "  systemctl enable --now vaipakam-$NAME.timer"
}

main "$@"
