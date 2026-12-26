# shellcheck shell=bash
# ── The pre-deploy check, once per tree (#3896) ───────────────────────────
#
# Deploy rehearsal design §18 ("Tree digest") and hardening lesson 10: the
# pre-deploy check reads a property of the tree, not of a chain. A passing run
# of `predeploy-check.sh` records its verdict against the tree digest
# (`predeploy-verdict.mjs`); this helper reuses that verdict for the default
# check when it covers the present tree and the present context (forge
# version, FOUNDRY_* settings), and runs the check otherwise. The full check
# (`--full`, mainnet) always runs. A tree changed in any tracked or untracked file has
# another digest, so an edit always runs the check again.
#
# The check runs in output folders of its own, `out-check/` and `cache-check/`
# (#5225 part 2). Its `forge test` runs compile test files, add them to the
# output and rewrite the compile index without the deploy scripts, so in the
# deploy's own folders every later `forge script` would compile the scripts
# again: that is what made a rehearsal's steps slow, and what they sent was no
# longer the output that was built and digested. The folders start as a copy of
# the finished build, so nothing already built is compiled a second time, and
# they are removed afterwards. That holds whatever FOUNDRY_OUT or
# FOUNDRY_CACHE_PATH the caller set: the check never writes to the folders a
# deploy reads. Only with no build to copy does it run where it is.
#
#   predeploy_check_once [--full] [--signed <deploy tag>]
#       Runs the repository's predeploy-check.sh once per tree and returns its
#       status. With STORAGE_LAYOUT_BASE set it always runs the check, since
#       the baseline it compares against is not part of the tree digest.
#       With --signed the check GitHub ran and signed for that tag is taken,
#       the full one too; when it does not cover this step, the step refuses
#       rather than run a check of its own. It refuses STORAGE_LAYOUT_BASE as
#       well: GitHub never saw that baseline.
#   predeploy_check_once_with <script> [--full]
#       The same with the script named as an argument: only the rehearsal
#       driver uses it (its tests pass a stand-in). The script is never read
#       from the environment, so no deploy env file can choose what runs as
#       the check.

PREDEPLOY_ONCE_LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# predeploy_check_apart <script> [args] — run the check in its own folders.
predeploy_check_apart() {
  local script="$1" contracts index rc=0
  shift
  contracts="$(cd "$PREDEPLOY_ONCE_LIB_DIR/../.." && pwd)"
  index="cache/solidity-files-cache.json"
  if [ ! -d "$contracts/out" ] || [ ! -f "$contracts/$index" ]; then
    bash "$script" "$@"
    return
  fi
  rm -rf "$contracts/out-check" "$contracts/cache-check" || return 1
  mkdir -p "$contracts/cache-check" || return 1
  cp -Rp "$contracts/out" "$contracts/out-check" || return 1
  # The index names the output folder it describes; forge drops an index that
  # names another one and would compile everything again.
  jq -c '.paths.artifacts = "out-check" | .paths.build_infos = "out-check/build-info"' \
    "$contracts/$index" > "$contracts/cache-check/solidity-files-cache.json" || return 1
  FOUNDRY_OUT=out-check FOUNDRY_CACHE_PATH=cache-check bash "$script" "$@" || rc=$?
  rm -rf "$contracts/out-check" "$contracts/cache-check"
  return "$rc"
}

predeploy_check_once() {
  predeploy_check_once_with "$PREDEPLOY_ONCE_LIB_DIR/../predeploy-check.sh" "$@"
}

predeploy_check_once_with() {
  local mode=default found script="$1" args=()
  shift
  local signed=0 tag=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --signed) signed=1; tag="${2:-}"; shift ;;
      *) args+=("$1") ;;
    esac
    shift
  done
  set -- "${args[@]+"${args[@]}"}"
  [ "${1:-}" = "--full" ] && mode=full
  if [ "$signed" = 1 ]; then
    if [ -n "${STORAGE_LAYOUT_BASE:-}" ]; then
      echo "  ✗ the signed check did not compare the storage layout with STORAGE_LAYOUT_BASE" >&2
      echo "    Compare it first (script/storage-layout-guard.mjs check --base <file>), then unset the variable." >&2
      return 1
    fi
    found=$(node "$PREDEPLOY_ONCE_LIB_DIR/../predeploy-verdict.mjs" covers --mode "$mode" --signed "$tag") || return 1
    echo "  ✓ the pre-deploy check passed on GitHub for this tree ($mode): $found"
    return 0
  fi
  # Never answered from a verdict: the full check (its live-fork suites read
  # chains and deployment records outside the tree), and a requested
  # storage-layout baseline comparison (the baseline file is outside it too).
  if [ "$mode" = full ] || [ -n "${STORAGE_LAYOUT_BASE:-}" ]; then predeploy_check_apart "$script" "$@"; return; fi
  if found=$(node "$PREDEPLOY_ONCE_LIB_DIR/../predeploy-verdict.mjs" covers --mode "$mode" 2>/dev/null); then
    echo "  ✓ the pre-deploy check already passed for this tree ($mode): $found"
    return 0
  fi
  predeploy_check_apart "$script" "$@"
}
