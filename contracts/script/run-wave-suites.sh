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
#
# Runs every chunk even after a red one, then exits 1 naming the red chunks.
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
if ! SELECTED="$(node script/wave-suites.mjs --base "$BASE")"; then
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
if ! CHUNKS="$(forge_chunk_globs test "$CHUNK_SIZE" "${STEMS[@]}")"; then
  echo "wave-suites: could not split the selection into chunks; nothing was run" >&2
  exit 2
fi
mapfile -t GLOBS <<<"$CHUNKS"
export FOUNDRY_PROFILE=default

red=()
for i in "${!GLOBS[@]}"; do
  glob="${GLOBS[$i]}"
  echo "── chunk $((i + 1))/${#GLOBS[@]}: $glob"
  if ! forge test --match-path "$glob"; then
    red+=("$glob")
  fi
done

if (( ${#red[@]} > 0 )); then
  echo "wave-suites: ${#red[@]} of ${#GLOBS[@]} chunk(s) red:"
  printf '  %s\n' "${red[@]}"
  exit 1
fi
echo "wave-suites: ${#STEMS[@]} suite(s) in ${#GLOBS[@]} chunk(s), all green"
