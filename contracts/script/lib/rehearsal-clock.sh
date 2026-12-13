#!/usr/bin/env bash
# rehearsal-clock.sh TARGET — move every fork of a deploy rehearsal to the
# chain time TARGET (#3896). The smoke stage hands this to the staged flow
# runner as STAGED_CLOCK_CMD, so a flow's wait on one fork moves every fork
# and the run keeps one clock. The forks are the loopback URLs in
# RH_CLOCK_URLS (space-separated); the driver sets it. A fork already past
# TARGET is a refusal (rh_clock_set never moves a fork backwards), so the
# target is raised to the latest fork time first.
set -euo pipefail
# shellcheck source=rehearsal-forks.sh
source "$(dirname "${BASH_SOURCE[0]}")/rehearsal-forks.sh"
target="${1:?usage: rehearsal-clock.sh <target-time>}"
[ -n "${RH_CLOCK_URLS:-}" ] || { echo "rehearsal-clock.sh: RH_CLOCK_URLS names no fork" >&2; exit 2; }
read -r -a urls <<<"$RH_CLOCK_URLS"
for u in "${urls[@]}"; do
  rehearsal_is_loopback_url "$u" || { echo "rehearsal-clock.sh: $u is not on loopback" >&2; exit 2; }
  t=$(cast block latest --field timestamp --rpc-url "$u")
  [ "$t" -ge "$target" ] && target=$((t + 1))
done
rh_clock_set "$target" "${urls[@]}"
echo "rehearsal clock: every fork at $target"
