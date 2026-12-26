#!/usr/bin/env bash
# prepare-deploy.sh — the steps of .github/workflows/prepare-deploy.yml, each
# runnable on any machine (#5225 part 5; deploy rehearsal design section 18).
#
#   build <folder>            build once from this checkout, look for secrets in
#                             the output, and write build.tar.gz to <folder>;
#                             the last line is the build digest
#   plan <network> <file>     make the deploy plan from the committed desired
#                             file and settings
#   rehearse <run> <minutes> [--plan <file> --network <net>] [--save-digest <hex>]
#                             rehearse with no provider address in reach: the
#                             addresses come on standard input, one
#                             NAME=address per line, and go to the read-only
#                             forwarder. With a plan it is a new run, without
#                             one it carries the save <digest> on. The last
#                             line is `passed` or `saved <digest>`; anything
#                             else exits 1
#   part <run> <minutes> <folder>
#                             one part of the workflow's rehearsal: `plan` and
#                             `rehearse` for part 1, `open-run` and `rehearse`
#                             for a later one. PART, NETWORK and SAVE say
#                             which, and the runs of the parts before are in
#                             <folder>. Standard input and the last line are
#                             those of `rehearse`; the last line also goes to
#                             GITHUB_OUTPUT as `state` and `save-digest`
#   pack-run <run> <file>     look for secrets in a run's folder (addresses on
#                             standard input again, so they are searched for)
#                             and pack it
#   open-run <run> <file>     put a packed run's folder back
#
# Nothing here sends anything or holds a key.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONTRACTS_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
RUNS="deployments/.forge-test/rehearsal"
PD_FORGE="${PD_FORGE:-forge}"
PD_REHEARSE="${PD_REHEARSE:-$SCRIPT_DIR/rehearse.sh}"
PD_LAYOUT_GUARD="${PD_LAYOUT_GUARD:-$SCRIPT_DIR/storage-layout-guard.mjs}"
cd "$CONTRACTS_DIR"

die() { echo "  ✗ prepare-deploy: $*" >&2; exit 1; }
usage() { sed -n '5,/^# Nothing here/{/^# Nothing here/!p}' "$0" >&2; exit 2; }
run_name() { case "$1" in '' | . | .. | *[!A-Za-z0-9._-]*) usage ;; esac; }

# addresses — the provider lines on standard input that have a value. A
# network whose address is not set in the environment is an empty line here;
# the rehearsal refuses a plan that needs it.
addresses() { grep -v '=[[:space:]]*$' | grep . || true; }

# check_upload LINES PATH... — refuse to publish anything holding a secret,
# the provider addresses in LINES among them.
check_upload() {
  local lines="$1" name need=()
  shift
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    name="${line%%=*}"
    [[ "$name" =~ ^[A-Z][A-Z0-9_]*_RPC_URL$ ]] || die "standard input takes one <NETWORK>_RPC_URL=<address> per line"
    export "$name=${line#*=}"
    need+=(--need "$name")
  done <<< "$lines"
  node "$SCRIPT_DIR/upload-check.mjs" "${need[@]+"${need[@]}"}" "$@"
}

cmd_build() {
  local to="$1"
  [ ! -e out ] && [ ! -e out-storage-layout ] || die "there is a build here already; a signed build starts from a clean checkout"
  mkdir -p "$to"
  "$PD_FORGE" build --skip test
  node "$PD_LAYOUT_GUARD" check
  # A build needs no secret, so the job that makes one is given none.
  check_upload "" --no-secret-here out out-storage-layout cache/solidity-files-cache.json cache-storage-layout/solidity-files-cache.json
  node "$SCRIPT_DIR/build-output.mjs" pack "$to/build.tar.gz" | jq -r .buildDigest
}

cmd_plan() {
  local net="$1" to="$2"
  case "$net" in testnet | mainnet) ;; *) usage ;; esac
  node "$SCRIPT_DIR/deploy-plan.mjs" plan "deployments/${net}s.desired.json" --anchor today --env-file "deployments/${net}s.settings.env" > "$to"
}

cmd_rehearse() {
  local run="$1" minutes="$2" plan="" net="" save="" work rc=0 args digest
  run_name "$run"; shift 2
  while [ $# -gt 0 ]; do
    case "$1" in
      --plan) plan="$2" ;;
      --network) net="$2" ;;
      --save-digest) save="$2" ;;
      *) usage ;;
    esac
    shift 2
  done
  if [ -n "$plan" ]; then args=(--plan "$plan" --network "$net" --run "$run" --for-signing)
  else [ -n "$save" ] || usage; args=(--continue "$run" --save-digest "$save"); fi

  work="$(mktemp -d)"
  # Only the forwarder's process ever has the addresses: they reach it on its
  # standard input, and it starts with an empty environment.
  mkfifo "$work/in"
  env -i PATH="$PATH" ${NODE_EXTRA_CA_CERTS:+NODE_EXTRA_CA_CERTS="$NODE_EXTRA_CA_CERTS"} \
    node "$SCRIPT_DIR/rpc-forwarder.mjs" serve --names-file "$work/env" < "$work/in" &
  FORWARDER=$!
  trap 'kill "$FORWARDER" 2>/dev/null || true' EXIT
  addresses > "$work/in"
  # Read once and let go of: nothing started from here on inherits them.
  exec < /dev/null
  for _ in $(seq 1 100); do
    [ -f "$work/env" ] && break
    kill -0 "$FORWARDER" 2>/dev/null || die "the read-only forwarder did not start"
    sleep 0.2
  done
  [ -f "$work/env" ] || die "the read-only forwarder did not answer"

  # Made here: the driver below may not have opened it yet when it is read.
  : > "$work/log"
  RH_ENV_FILE="$work/env" bash "$PD_REHEARSE" "${args[@]}" --save-at-budget "$minutes" < /dev/null > "$work/log" 2>&1 &
  local driver=$!
  tail -n +1 -f --pid="$driver" "$work/log"
  wait "$driver" || rc=$?
  case "$rc" in
    0) echo passed ;;
    3)
      digest="$(sed -n 's/^save digest: \([0-9a-f]\{64\}\)$/\1/p' "$work/log" | tail -1)"
      [ -n "$digest" ] || die "the run was saved without a digest"
      echo "saved $digest" ;;
    *) die "the rehearsal stopped (exit $rc); its report is in the run's folder" ;;
  esac
}

cmd_part() {
  local args state digest
  mkdir -p "$3"
  if [ "$PART" = 1 ]; then
    cmd_plan "$NETWORK" "$3/plan.txt"
    args=(--plan "$3/plan.txt" --network "$NETWORK")
  else
    [[ "$PART" =~ ^[2-9]$ ]] || usage
    cmd_open_run "$1" "$3/rehearsal-$((PART - 1))/run.tar.gz"
    args=(--save-digest "$SAVE")
  fi
  cmd_rehearse "$1" "$2" "${args[@]}" | tee "$3/rehearse.log"
  read -r state digest < <(tail -1 "$3/rehearse.log")
  printf 'state=%s\nsave-digest=%s\n' "$state" "${digest:-}" >> "${GITHUB_OUTPUT:-/dev/null}"
}

cmd_pack_run() {
  run_name "$1"
  [ -d "$RUNS/$1" ] || die "there is no run $1 here"
  check_upload "$(addresses)" "$RUNS/$1"
  mkdir -p "$(dirname "$2")"
  tar -czf "$2" -C "$RUNS" "$1"
}

cmd_open_run() {
  run_name "$1"
  [ ! -e "$RUNS/$1" ] || die "there is a run $1 here already"
  node "$SCRIPT_DIR/plain-archive.mjs" open "$2" "$RUNS" "$1" || exit 1
}

case "${1:-}:$#" in
  build:2) cmd_build "$2" ;;
  plan:3) cmd_plan "$2" "$3" ;;
  rehearse:[3-9]) shift; cmd_rehearse "$@" ;;
  part:4) cmd_part "$2" "$3" "$4" ;;
  pack-run:3) cmd_pack_run "$2" "$3" ;;
  open-run:3) cmd_open_run "$2" "$3" ;;
  *) usage ;;
esac
