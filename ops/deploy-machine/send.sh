#!/usr/bin/env bash
# The second of the sending machine's two services (README.md): sends the
# request that prepare.sh accepted. systemd gives it the keys as a credential,
# in a folder only this run can read, and lets it write only its own state.
#
# It sends with contracts/script/run-deploy.mjs of the tag's own checkout: one
# line of the signed plan at a time, never a finished line twice, and a stop at
# the first failure. The records, the journals and the masked logs go to a
# folder the login account can read; the keys and the node addresses do not.
set -euo pipefail
umask 077

HOME_DIR="${DEPLOY_HOME:-/var/lib/vaipakam-deploy}"

# publish RUN PUBLIC — the public side of a run. It goes through the same
# search for secrets as every upload (upload-check.mjs), with the real values;
# a run whose files do not pass publishes nothing.
publish() {
  local run="$1" public="$2" c="$1/repo/contracts" next="$2.next"
  rm -rf "${next:?}"
  mkdir -p "$next"
  cp -R "$c/deployments" "$next/deployments"
  rm -rf "$next/deployments/.forge-test"
  [ ! -d "$c/broadcast" ] || cp -R "$c/broadcast" "$next/broadcast"
  [ ! -d "$run/state" ] || cp -R "$run/state" "$next/state"
  cp "$run/status.log" "$next/status.log"
  if ! CHECK_DIR="$next" CONTRACTS="$c" bash "$c/script/with-env.sh" --network testnet \
    'node "$CONTRACTS/script/upload-check.mjs" --need DEPLOYER_PRIVATE_KEY --need ADMIN_PRIVATE_KEY "$CHECK_DIR"' > "$run/publish.log" 2>&1; then
    rm -rf "${next:?}"
    echo "✗ nothing was published: the search for secrets refused the records (see $run/publish.log as root)"
    return 1
  fi
  chmod -R u=rwX,go=rX "$next"
  rm -rf "${public:?}"
  mv -T "$next" "$public"
}

main() {
  local tag='' answer='' name run public code=0
  [ -f "${CREDENTIALS_DIRECTORY:?this runs as a systemd service only}/deploy-secrets" ] || { echo "✗ the keys were not handed to this service" >&2; return 1; }
  exec 9>"$HOME_DIR/lock"
  flock -n 9 || { echo "✗ a deploy is already being sent" >&2; return 1; }
  # Taken once: a restart of the machine never sends by itself, it waits for
  # the next request.
  [ -f "$HOME_DIR/accepted" ] || { echo "✗ no accepted request" >&2; return 1; }
  { IFS= read -r tag; IFS= read -r answer; } < "$HOME_DIR/accepted" || true
  rm -f "$HOME_DIR/accepted"
  [[ "$tag" =~ ^deploy/testnets-[a-z0-9][a-z0-9.-]{0,60}$ ]] || { echo "✗ no accepted request" >&2; return 1; }
  name="${tag#deploy/}"
  run="$HOME_DIR/runs/$name"
  public="$HOME_DIR/public/$name"
  [ -f "$run/prepared" ] || { echo "✗ $name was not prepared" >&2; return 1; }
  : >> "$run/sending"
  # An empty home at every start, so no program finds settings an earlier run
  # or another program left there.
  rm -rf "${run:?}/home"
  mkdir "$run/home"
  export HOME="$run/home"

  # The status alone is readable while the run goes on: it names the lines,
  # and holds no value.
  install -m 644 /dev/null "$HOME_DIR/public/status.log"
  # From the first line on, everything goes on whatever the exit code is, so a
  # stopped run still publishes what it did.
  node "$run/repo/contracts/script/run-deploy.mjs" run --tag "$tag" --state "$run/state" ${answer:+--answer "$answer"} 2>&1 \
    | tee -a "$run/status.log" "$HOME_DIR/public/status.log" || code=$?
  case "$code" in
    0) echo "✓ $tag: every line is done" ;;
    3) echo "■ $tag: stopped; a line did not finish. Read the chain, then ask again with an answer" ;;
    *) echo "✗ $tag: stopped (exit $code)" ;;
  esac | tee -a "$run/status.log" "$HOME_DIR/public/status.log"
  publish "$run" "$public" | tee -a "$HOME_DIR/public/status.log" || [ "$code" -ne 0 ] || code=1
  return "$code"
}

main "$@"
