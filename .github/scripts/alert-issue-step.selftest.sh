#!/usr/bin/env bash
# Fixtures for the `Alert issue` step of `.github/workflows/alert-issue.yml`:
# when an open condition is announced again, and when it is not (#5124).
#
# The step is EXTRACTED from the workflow, never copied, and runs against a
# stubbed `gh` that applies the step's own jq query to a recorded issue.
#
#   bash .github/scripts/alert-issue-step.selftest.sh
set -euo pipefail

repo_root=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

awk '
  /^[[:space:]]*- id: alert[[:space:]]*$/ { in_step = 1; next }
  in_step && /^[[:space:]]*- name: / { exit }
  in_step && /^[[:space:]]*run: \|[[:space:]]*$/ { in_run = 1; match($0, /^[[:space:]]*/); run_indent = RLENGTH; next }
  in_run {
    if ($0 ~ /^[[:space:]]*$/) { print ""; next }
    match($0, /^[[:space:]]*/)
    if (RLENGTH <= run_indent) exit
    print substr($0, run_indent + 3)
  }
' "$repo_root/.github/workflows/alert-issue.yml" > "$work/step.sh"
[ -s "$work/step.sh" ] || { echo "FAIL: could not extract the 'Alert issue' step" >&2; exit 1; }

mkdir "$work/bin"
cat > "$work/bin/gh" <<'STUB'
#!/usr/bin/env bash
# issue list → the open issue's number; issue view → the step's query over the
# recorded issue; create and comment → keep the body that would be posted.
case "$1 $2" in
  'issue list') [ -s "$FIXTURE" ] && echo 7; exit 0 ;;
  'issue view')
    [ "${VIEW_FAILS:-}" = 1 ] && exit 1
    while [ $# -gt 0 ]; do [ "$1" = -q ] && { jq -r "$2" "$FIXTURE"; exit; }; shift; done ;;
  'issue create'|'issue comment')
    echo "$2" > "$POSTED.kind"
    while [ $# -gt 0 ]; do [ "$1" = --body-file ] && cp "$2" "$POSTED"; shift; done ;;
esac
STUB
chmod +x "$work/bin/gh"

at() { date -u -d "-$1 hours" +%Y-%m-%dT%H:%M:%SZ; }
note() { printf '{"author":{"login":"%s"},"createdAt":"%s","body":"text\\n<!-- m: %s -->"}' "$1" "$(at "$2")" "$3"; }
# issue <hours since opened> <keys> [comment...] → a recorded issue
issue() { local h=$1 k=$2; shift 2; local IFS=,; note app/github-actions "$h" "$k" | jq --argjson c "[$*]" '. + {comments: $c}' > "$work/issue.json"; }

fail=0
# run <label> <state> <keys> <want notify> <want text in the post, or -> [env...]
run() {
  local label=$1 state=$2 keys=$3 want=$4 text=$5; shift 5
  : > "$work/out"; rm -f "$work/posted" "$work/posted.kind"
  local rc=0
  env PATH="$work/bin:$PATH" FIXTURE="$work/issue.json" POSTED="$work/posted" GITHUB_OUTPUT="$work/out" \
    RUNNER_TEMP="$work" GITHUB_REPOSITORY=o/r STATE="$state" KEYS="$keys" MARKER=m ASSIGNEE=a RUN_URL=run \
    UNHEALTHY_TITLE=u UNHEALTHY_INTRO=intro PROBLEMS=problem BROKEN_TITLE=b BROKEN_BODY=body FOOTER=f \
    PROBE_RESULT=failure VERDICT=failure BROKEN_FIRST_REPEAT_DAYS=2 BROKEN_REPEAT_DAYS=3 UNHEALTHY_REPEAT_DAYS=7 "$@" \
    bash -e "$work/step.sh" > "$work/log" 2>&1 || rc=$?
  local got; got=$(sed -n 's/^notify=//p' "$work/out"); [ "$rc" -eq 0 ] || got=error
  if [ "$got" = "$want" ] && { [ "$text" = - ] || grep -qF -- "$text" "$work/posted" 2>/dev/null; }; then
    printf '  ok    %s\n' "$label"
  else
    printf '  FAIL  %s (notify=%s, wanted %s)\n' "$label" "$got" "$want" >&2; cat "$work/log" >&2; fail=1
  fi
}
G=github-actions; B=probe-not-running

: > "$work/issue.json"
run 'nothing open: an issue is opened and announced' broken '' true 'body'
issue 24 $B
run 'blind for one day: silent' broken '' false -
issue 47 $B
run 'blind for two days, run a little early: announced again' broken '' true 'Still so after 2 days.'
issue 480 $B
run 'blind for twenty days: the age is the whole time' broken '' true 'Still so after 20 days.'
issue 480 $B "$(note $G 24 $B)"
run 'repeated yesterday: silent' broken '' false -
issue 480 $B "$(note $G 50 $B)"
run 'repeated two days ago: silent, later repeats are every three' broken '' false -
issue 480 $B "$(note $G 71 $B)"
run 'repeated three days ago: again, with the whole age' broken '' true 'Still so after 20 days.'
issue 100 k1
run 'a difference for four days: silent' unhealthy k1 false -
issue 168 k1
run 'a difference for seven days: announced again' unhealthy k1 true 'Still so after 7 days.'
issue 5 k1
run 'a changed difference: announced at once' unhealthy k1,k2 true 'The condition changed (was: k1).'
issue 480 k1 "$(note $G 60 k2)" "$(note $G 50 k1)"
run 'an age counts only the unbroken run' unhealthy k1 false -
issue 480 $B "$(note someone 1 $B)"
run 'a comment by anyone else cannot silence it' broken '' true 'Still so after 20 days.'
issue 480 $B
run 'an unreadable issue is an error, never silence' broken '' error - VIEW_FAILS=1

[ "$fail" -eq 0 ] && echo "alert-issue step fixtures OK"
exit "$fail"
