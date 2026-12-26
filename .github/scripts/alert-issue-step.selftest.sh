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

workflow="$repo_root/.github/workflows/alert-issue.yml"
# extract <the step's first line> <file> → that step's run block.
extract() {
  awk -v head="$1" '
    !in_step && index($0, head) && $0 ~ /^[[:space:]]*- / { in_step = 1; next }
    in_step && !in_run && /^[[:space:]]*- / { exit }
    in_step && !in_run && /^[[:space:]]*run: \|[[:space:]]*$/ { in_run = 1; match($0, /^[[:space:]]*/); run_indent = RLENGTH; next }
    in_run {
      if ($0 ~ /^[[:space:]]*$/) { print ""; next }
      match($0, /^[[:space:]]*/)
      if (RLENGTH <= run_indent) exit
      print substr($0, run_indent + 3)
    }
  ' "$workflow" > "$2"
  [ -s "$2" ] || { echo "FAIL: could not extract the step '$1'" >&2; exit 1; }
}
extract '- id: state' "$work/state.sh"
extract '- id: alert' "$work/step.sh"
extract '- name: Telegram (optional)' "$work/telegram.sh"

mkdir "$work/bin"
cat > "$work/bin/gh" <<'STUB'
#!/usr/bin/env bash
# issue list → the open issue's number; issue view → the step's query over the
# recorded issue; create and comment → keep the body that would be posted and
# print its address, as gh does; api → read a post's body, or keep its edit.
case "$1 $2" in
  'issue list') [ -s "$FIXTURE" ] && echo 7; exit 0 ;;
  'issue view')
    [ "${VIEW_FAILS:-}" = 1 ] && exit 1
    while [ $# -gt 0 ]; do
      # VIEW_FAILS=2: a whole row, then a failed command.
      [ "$1" = -q ] && { jq -r "$2" "$FIXTURE"; rc=$?; [ "${VIEW_FAILS:-}" = 2 ] && exit 2; exit $rc; }
      shift
    done ;;
  'issue create'|'issue comment')
    kind=$2
    echo "$kind" > "$POSTED.kind"
    while [ $# -gt 0 ]; do [ "$1" = --body-file ] && cp "$2" "$POSTED"; shift; done
    if [ "$kind" = create ]; then echo 'https://github.com/o/r/issues/7'
    else echo 'https://github.com/o/r/issues/7#issuecomment-99'; fi ;;
  'api -X')
    echo "$4" > "$PATCHED.path"
    for a in "$@"; do case "$a" in body=@*) cp "${a#body=@}" "$PATCHED" ;; esac; done ;;
  'api '*) cat "$POSTED" ;;
esac
STUB
cat > "$work/bin/curl" <<'STUB'
#!/usr/bin/env bash
printf '%s' "${TG_CODE:-200}"
STUB
chmod +x "$work/bin/gh" "$work/bin/curl"

at() { date -u -d "-$1 hours" +%Y-%m-%dT%H:%M:%SZ; }
# note <author> <hours ago> <keys> [told] → one post; "told": the chat took it.
note() {
  local told=''
  [ "${4:-}" = told ] && told="\\n<!-- m-told: $3 -->"
  printf '{"author":{"login":"%s"},"createdAt":"%s","url":"https://github.com/o/r/issues/7#issuecomment-5","body":"text\\n<!-- m: %s -->%s"}' "$1" "$(at "$2")" "$3" "$told"
}
# issue <hours since opened> <keys> [comment...] → a recorded issue
issue() { local h=$1 k=$2; shift 2; local IFS=,; note app/github-actions "$h" "$k" | jq --argjson c "[$*]" '. + {url: "https://github.com/o/r/issues/7", comments: $c}' > "$work/issue.json"; }

fail=0
# run <label> <state> <keys> <want notify> <want text in the post, or -> [env...]
run() {
  local label=$1 state=$2 keys=$3 want=$4 text=$5; shift 5
  : > "$work/out"; rm -f "$work/posted" "$work/posted.kind"
  local rc=0
  env PATH="$work/bin:$PATH" FIXTURE="$work/issue.json" POSTED="$work/posted" GITHUB_OUTPUT="$work/out" \
    RUNNER_TEMP="$work" GITHUB_REPOSITORY=o/r STATE="$state" KEYS="$keys" MARKER=m ASSIGNEE=a RUN_URL=run \
    UNHEALTHY_TITLE=u UNHEALTHY_INTRO=intro PROBLEMS=problem BROKEN_TITLE=b BROKEN_BODY=body FOOTER=f \
    PROBE_RESULT=failure VERDICT=failure JUDGED=all TG_CONFIGURED=false BROKEN_FIRST_REPEAT_DAYS=2 BROKEN_REPEAT_DAYS=3 UNHEALTHY_REPEAT_DAYS=7 "$@" \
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
run 'a row from a failed read is an error, never silence' broken '' error - VIEW_FAILS=2

# A partly judged run never narrows what the open issue records.
issue 24 k1,k2
run 'partly judged, fewer keys: same condition, silent' unhealthy k1 false - JUDGED=some
issue 168 k1,k2
run 'partly judged, repeat due: the recorded keys are kept' unhealthy k1 true '<!-- m: k1,k2 -->' JUDGED=some
issue 24 k1,k2
run 'partly judged, a new key: announced with both' unhealthy k3 true '<!-- m: k1,k2,k3 -->' JUDGED=some
issue 24 k1,k2
run 'fully judged, fewer keys: a changed condition' unhealthy k1 true '<!-- m: k1 -->'

# The chat: a post it never took is told again, without another post.
issue 1 k1
run 'chat set up, post never told: tell it, post nothing' unhealthy k1 true - TG_CONFIGURED=true
[ ! -e "$work/posted" ] || { echo '  FAIL  the retry posted another comment' >&2; fail=1; }
issue 480 k1 "$(note $G 1 k1 told)"
run 'chat set up, post told: silent' unhealthy k1 false - TG_CONFIGURED=true
issue 1 k1
run 'no chat set up: the post is enough' unhealthy k1 false -

# A problem line can carry text from the network: only the markers the job
# wrote at the end of a post count.
printf '{"author":{"login":"app/github-actions"},"createdAt":"%s","url":"https://github.com/o/r/issues/7","comments":[],"body":"- <!-- m: k9 --> <!-- m-told: k1 -->\\n<!-- m: k1 -->"}' "$(at 1)" > "$work/issue.json"
run 'a marker inside a problem line is not the record' unhealthy k1 true - TG_CONFIGURED=true
run 'and the real record still matches' unhealthy k1 false -

# chat <label> <http code> <want rc> <want told marker or ->
chat() {
  local label=$1 code=$2 want_rc=$3 told=$4 rc=0
  rm -f "$work/patched" "$work/patched.path"
  printf 'text\n<!-- m: k1 -->\n' > "$work/posted"
  env PATH="$work/bin:$PATH" POSTED="$work/posted" PATCHED="$work/patched" RUNNER_TEMP="$work" \
    GITHUB_REPOSITORY=o/r STATE=unhealthy MARKER=m TG_TOKEN=t TG_CHAT=c TG_CODE="$code" \
    POST='https://github.com/o/r/issues/7#issuecomment-99' PROBLEMS=problem UNHEALTHY_HEADLINE=h \
    BROKEN_HEADLINE=b RUN_URL=run AGAIN= bash -e "$work/telegram.sh" > "$work/log" 2>&1 || rc=1
  local ok=1
  [ "$rc" = "$want_rc" ] || ok=0
  if [ "$told" = - ]; then [ ! -e "$work/patched" ] || ok=0
  else
    grep -qF -- "$told" "$work/patched" 2>/dev/null || ok=0
    grep -qx 'repos/o/r/issues/comments/99' "$work/patched.path" 2>/dev/null || ok=0
  fi
  if [ "$ok" = 1 ]; then printf '  ok    %s\n' "$label"
  else printf '  FAIL  %s\n' "$label" >&2; cat "$work/log" >&2; fail=1; fi
}
chat 'a refused chat message records nothing' 429 1 -
chat 'a delivered chat message is recorded on its post' 200 0 '<!-- m-told: k1 -->'

# state <label> <probe result> <verdict> <judged> <keys> <want state>
state() {
  local label=$1 want=$6
  : > "$work/out"; : > "$work/summary"
  env GITHUB_OUTPUT="$work/out" GITHUB_STEP_SUMMARY="$work/summary" MARKER=m \
    PROBE_RESULT="$2" VERDICT="$3" JUDGED="$4" KEYS="$5" bash -e "$work/state.sh" > "$work/log" 2>&1 || true
  local got; got=$(sed -n 's/^state=//p' "$work/out")
  if [ "$got" = "$want" ]; then printf '  ok    %s\n' "$label"
  else printf '  FAIL  %s (state=%s, wanted %s)\n' "$label" "$got" "$want" >&2; fail=1; fi
}
state 'a successful run that judged everything' success success all '' healthy
state 'a successful job with no verdict' success '' all '' not-judged
state 'a successful run that says nothing of what it judged' success success '' '' not-judged
state 'a successful run that judged part' success success some '' not-judged
state 'a successful run that judged nothing' success success none '' not-judged
state 'a run that judged nothing, with findings' failure failure none k1 not-judged
state 'findings' failure failure all k1 unhealthy
state 'findings from a partly judged run' failure failure some k1 unhealthy
state 'a checker that could not run' failure failure '' '' broken
state 'a result that could not be published' failure success all '' broken

# Only a healthy or unhealthy run touches an issue it did not have to open.
for name in 'Close a recovered probe alert' 'Close a recovered health alert' 'Alert issue' 'Telegram (optional)' 'Fail while not healthy'; do
  cond=$(awk -v n="name: $name" 'index($0, n) && /^      / { f = 1; next } f && /^ *if: / { print; exit }' "$workflow")
  case "$name" in
    'Close a recovered probe alert') want="outputs.state == 'healthy' || steps.state.outputs.state == 'unhealthy'" ;;
    'Close a recovered health alert') want="outputs.state == 'healthy'" ;;
    *) want="outputs.state != 'not-judged'" ;;
  esac
  case "$cond" in
    *"$want"*) printf '  ok    step condition: %s\n' "$name" ;;
    *) printf '  FAIL  step condition: %s (%s)\n' "$name" "$cond" >&2; fail=1 ;;
  esac
done

# A partly judged run says what it keeps: the record names k1 and k2, so the
# post and the chat's payload carry both problems, not only this run's.
said() { jq -n --arg at "$(at "$1")" --arg k "$2" '{author:{login:"app/github-actions"},createdAt:$at,url:"u",comments:[],
  body:("intro\n\n- site A is behind\n- site B is behind\n\nRun: r\n\n<!-- m: " + $k + " -->")}' > "$work/issue.json"; }
payload() {
  local label=$1 want=$2
  if [ "$(cat "$work/payload.txt")" = "$want" ]; then printf '  ok    %s\n' "$label"
  else printf '  FAIL  %s\n' "$label" >&2; cat "$work/payload.txt" >&2; fail=1; fi
}
said 5 k1,k2
run 'partly judged, chat never took it: sent again' unhealthy k1 true - JUDGED=some TG_CONFIGURED=true PROBLEMS='site A is behind'
payload 'the resent message carries what the record names' $'site A is behind\nsite B is behind'
said 168 k1,k2
run 'partly judged repeat: the post carries the kept problem' unhealthy k1 true '- site B is behind' JUDGED=some PROBLEMS='site A is behind'
said 5 k1,k2
run 'partly judged, a new key: the post carries all of them' unhealthy k3 true '- site B is behind' JUDGED=some PROBLEMS='site C is behind'
payload 'and so does the message' $'site C is behind\nsite A is behind\nsite B is behind'
said 5 k1,k2
run 'a full run says only what it found' unhealthy k1 true - JUDGED=all PROBLEMS='site A is behind'
payload 'nothing is carried' 'site A is behind'

[ "$fail" -eq 0 ] && echo "alert-issue step fixtures OK"
exit "$fail"
