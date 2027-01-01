#!/usr/bin/env bash
#
# run-wave-suites.sh — run the top-level suites a wave's change can reach,
# as one step of every wave cut (priority plan 2026-12-06, item 5).
#
# Top-level suites (test/*.t.sol) are outside the per-PR CI lane, so a wave
# could turn one red unseen until the full regression before a testnet
# deploy. This runs the ones `wave-suites.mjs` selects for the change from
# <base> to the checked-out commit, in the same compile-bounded chunks as the
# full regression (lib/forge-chunks.sh). It is targeted, not the full
# regression, and does not replace it: see wave-suites.mjs for what the
# selection can miss.
#
# USAGE (from contracts/, on the wave's merged ref):
#   bash script/run-wave-suites.sh <base>          # select, then run
#   bash script/run-wave-suites.sh <base> --list   # the selection and why, no forge
#   CHUNK_SIZE=15 bash script/run-wave-suites.sh <base>
#   WAVE_SUITES_MAX=50 bash script/run-wave-suites.sh <base>   # a cap
#
# With WAVE_SUITES_MAX, at most that many suites run: the ones the change
# edits first, then the rest by name. What is left out is printed; the
# nightly full regression of the wave branch runs it.
#
# Runs every chunk even after a red one, then exits 1 naming the red chunks.
# A chunk whose compile stops on solc's internal "Tag too large for reserved
# space" (the viaIR unit grown past what solc can lay out; each suite alone
# compiles) is split in half and each half run again, down to one suite, so
# wave assembly never has to rerun chunks by hand. Any other failure, compile
# or test, is red as it stands.
#
# FORGE replaces the forge command and WAVE_SUITES_SELECT the selection
# (tests, script/run-wave-suites.test.sh).
# Forces FOUNDRY_PROFILE=default: a stray `quick` would empty test discovery
# and pass having run nothing.
set -euo pipefail

cd "$(dirname "$0")/.."
# shellcheck source=lib/forge-chunks.sh
source script/lib/forge-chunks.sh

BASE="${1:-}"
MODE="${2:-run}"
if [[ -z "$BASE" || "$BASE" == -* ]]; then
  echo "usage: bash script/run-wave-suites.sh <base> [--list]" >&2
  exit 2
fi
if [[ "$MODE" == --list ]]; then
  exec node script/wave-suites.mjs --base "$BASE" --why
elif [[ "$MODE" != run ]]; then
  echo "unknown argument $MODE" >&2
  exit 2
fi

# The selection's own status counts: a bad ref must stop the step, never
# read as "nothing to run".
FORGE="${FORGE:-forge}"
if ! SELECTED="$(${WAVE_SUITES_SELECT:-node script/wave-suites.mjs} --base "$BASE")"; then
  echo "wave-suites: the selection failed; nothing was run" >&2
  exit 2
fi
STEMS=()
if [[ -n "$SELECTED" ]]; then mapfile -t STEMS <<<"$SELECTED"; fi
if (( ${#STEMS[@]} == 0 )); then
  echo "wave-suites: no top-level suite is reached by this change; nothing to run"
  exit 0
fi

CHUNK_SIZE="${CHUNK_SIZE:-25}"
if ! [[ "$CHUNK_SIZE" =~ ^[1-9][0-9]*$ ]]; then
  echo "wave-suites: CHUNK_SIZE must be a positive integer, got '$CHUNK_SIZE'; nothing was run" >&2
  exit 2
fi

MAX="${WAVE_SUITES_MAX:-0}"
if ! [[ "$MAX" =~ ^[0-9]+$ ]]; then
  echo "wave-suites: WAVE_SUITES_MAX must be a whole number, got '$MAX'; nothing was run" >&2
  exit 2
fi
if (( MAX > 0 && ${#STEMS[@]} > MAX )); then
  if ! EDITED="$(${WAVE_SUITES_EDITED:-git diff --name-only --no-renames --relative "$BASE...HEAD" -- test})"; then
    echo "wave-suites: could not read which suites the change edits; nothing was run" >&2
    exit 2
  fi
  first=()
  rest=()
  for stem in "${STEMS[@]}"; do
    if grep -qxF "test/$stem.t.sol" <<<"$EDITED"; then first+=("$stem"); else rest+=("$stem"); fi
  done
  STEMS=("${first[@]}" "${rest[@]}")
  echo "wave-suites: ${#STEMS[@]} suites selected, the cap is $MAX; left to the nightly run:"
  printf '  %s\n' "${STEMS[@]:MAX}"
  STEMS=("${STEMS[@]:0:MAX}")
fi

export FOUNDRY_PROFILE=default

# solc's internal error for a unit too large to lay out; the one compile
# failure that splitting the chunk cures.
TAG_TOO_LARGE='Tag too large for reserved space'

LOG="$(mktemp)"
trap 'rm -f "$LOG"' EXIT
red=()
runs=0
splits=0

# run_stems <stem>... — one chunk; on the solc tag error, each half again.
run_stems() {
  local glob
  glob="$(_forge_chunk_glob test "$@")"
  runs=$((runs + 1))
  echo "── chunk $runs ($# suite(s)): $glob"
  if "$FORGE" test --match-path "$glob" 2>&1 | tee "$LOG"; then
    return 0
  fi
  if (( $# > 1 )) && grep -q "$TAG_TOO_LARGE" "$LOG"; then
    local half=$(( ($# + 1) / 2 ))
    splits=$((splits + 1))
    echo "wave-suites: solc stopped on \"$TAG_TOO_LARGE\" for $# suites; running each half again"
    run_stems "${@:1:half}"
    run_stems "${@:half+1}"
    return 0
  fi
  red+=("$glob")
}

set -o pipefail
for (( i = 0; i < ${#STEMS[@]}; i += CHUNK_SIZE )); do
  run_stems "${STEMS[@]:i:CHUNK_SIZE}"
done

note=""
(( splits > 0 )) && note=" ($splits chunk(s) split after solc's tag error)"
if (( ${#red[@]} > 0 )); then
  echo "wave-suites: ${#red[@]} of $runs chunk(s) red$note:"
  printf '  %s\n' "${red[@]}"
  exit 1
fi
echo "wave-suites: ${#STEMS[@]} suite(s) in $runs chunk(s), all green$note"
