#!/usr/bin/env bash
# Cases for lib/rehearsal-forks.sh (#3891, deploy rehearsal design §14, §20
# test 7). The "source chain" is a local anvil, so a fork is started from it
# with no network and no provider key.
# Run: bash contracts/script/lib/rehearsal-forks.test.sh
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT_DIR="$(cd "$HERE/.." && pwd)"
# shellcheck source=rehearsal-forks.sh
source "$SCRIPT_DIR/lib/rehearsal-forks.sh"
WORK="$(mktemp -d)"
SRC_PORT="${RH_TEST_SRC_PORT:-18601}"
src_pid=""
cleanup() { rh_fork_stop_all; [ -n "$src_pid" ] && kill "$src_pid" 2>/dev/null; rm -rf "$WORK"; }
trap cleanup EXIT
fails=0
ok() { echo "ok    $1"; }
bad() { fails=$((fails + 1)); echo "FAIL  $1"; }

# ── test 7: the redactor ──
export BASE_SEPOLIA_RPC_URL="https://base-sepolia.g.example/v2/SECRETPROVIDERKEY"
export ARB_SEPOLIA_RPC_URL="https://arb.example/SECRETPROVIDERKEY"
export ADMIN_PRIVATE_KEY=0
out=$(printf 'forking %s at 123\nalso https://arb.example/SECRETPROVIDERKEY/x and 0\n' "$BASE_SEPOLIA_RPC_URL" | rh_redact)
if [[ "$out" == *'${BASE_SEPOLIA_RPC_URL}'* && "$out" == *'${ARB_SEPOLIA_RPC_URL}/x'* && "$out" != *SECRETPROVIDERKEY* ]]; then
  ok "test 7: an RPC value in a log line comes out as the variable's name"
else
  bad "test 7: the redactor left a value: $out"
fi
if [[ "$out" == *" and 0"* ]]; then ok "a pinned zero key does not blank the log"; else bad "short values were replaced: $out"; fi
unset BASE_SEPOLIA_RPC_URL ARB_SEPOLIA_RPC_URL
# With no secret in the environment (keys still only in .env) the line passes through.
out=$(timeout 10 env -i PATH="$PATH" bash -c "source '$HERE/rehearsal-forks.sh'; printf 'plain line\n' | rh_redact")
[ "$out" = "plain line" ] && ok "with no secrets set, the redactor passes the line through" || bad "no-secret redact: '$out'"

# ── the launcher, from a local source chain ──
anvil --port "$SRC_PORT" --chain-id 84532 --silent &
src_pid=$!
for _ in $(seq 50); do cast chain-id --rpc-url "http://127.0.0.1:$SRC_PORT" >/dev/null 2>&1 && break; sleep 0.1; done
cast rpc --rpc-url "http://127.0.0.1:$SRC_PORT" anvil_mine 0x20 >/dev/null
export TEST_SRC_RPC_URL="http://127.0.0.1:$SRC_PORT"
ROLE=0x70997970C51812dc3A010C7d01b50e0d17dc79C8
RH_SAFE_DEPTH=4
if rh_fork_start base-sepolia 84532 TEST_SRC_RPC_URL 18602 "$WORK/logs" "$ROLE"; then
  ok "a fork starts"
else
  bad "the fork did not start"
fi
URL="$RH_LAST_URL"
[ "$(cast chain-id --rpc-url "$URL")" = 84532 ] && ok "the fork keeps the real chain id" || bad "wrong chain id"
blk=$(cut -f3 "$WORK/logs/forks.tsv")
[ "$blk" = 28 ] && ok "the fork is a safe depth behind the head (32 - 4)" || bad "fork block $blk"
if rehearsal_node_has_marker "$URL"; then ok "the fork carries the local-node marker"; else bad "no marker"; fi
if ! rehearsal_node_has_marker "$TEST_SRC_RPC_URL"; then ok "the source chain does not"; else bad "marker on source"; fi
if cast send --unlocked --from "$ROLE" 0x000000000000000000000000000000000000BEEF --value 1 --rpc-url "$URL" >/dev/null 2>&1; then
  ok "a role address is impersonated"
else
  bad "the role address could not send"
fi
if ! cast send --unlocked --from 0x90F79bf6EB2c4f870365E785982E1f101E93b906 0x000000000000000000000000000000000000BEEF --value 1 --rpc-url "$URL" >/dev/null 2>&1; then
  ok "any other sender is refused"
else
  bad "an unimpersonated sender was accepted"
fi
if grep -q "$TEST_SRC_RPC_URL" "$WORK/logs/anvil-base-sepolia.log" 2>/dev/null; then
  bad "the source URL reached the fork's log"
else
  ok "the source URL does not reach the fork's log"
fi
if ! rh_fork_start base-sepolia 84532 TEST_SRC_RPC_URL 18602 "$WORK/logs" 2>/dev/null; then
  ok "a port that already answers is refused"
else
  bad "a busy port was accepted"
fi

# ── the clock, over two forks ──
rh_fork_start arb-sepolia 421614 TEST_SRC_RPC_URL 18603 "$WORK/logs" "$ROLE" || bad "second fork"
URL2="$RH_LAST_URL"
rh_clock_align "$URL" "$URL2" || bad "align"
t1=$(cast block latest --field timestamp --rpc-url "$URL"); t2=$(cast block latest --field timestamp --rpc-url "$URL2")
[ "$t1" = "$t2" ] && ok "aligned forks share one time" || bad "aligned $t1 vs $t2"
# A fork ahead of the others sets the time that all of them can be moved to.
rh_clock_set $((t1 + 60)) "$URL2" || bad "one fork ahead"
[ "$(rh_clock_now "$URL" "$URL2")" = "$((t1 + 60))" ] && [ "$(rh_clock_now "$URL2" "$URL")" = "$((t1 + 60))" ] \
  && rh_clock_set "$(rh_clock_now "$URL" "$URL2")" "$URL" "$URL2" && ok "the forks' time is that of the one furthest ahead" || bad "the forks' time: $(rh_clock_now "$URL" "$URL2") not $((t1 + 60))"
rh_clock_set $((t1 + 86400)) "$URL" "$URL2" || bad "clock step"
t1=$(cast block latest --field timestamp --rpc-url "$URL"); t2=$(cast block latest --field timestamp --rpc-url "$URL2")
[ "$t1" = "$t2" ] && ok "a clock step moves every fork to the same time" || bad "stepped $t1 vs $t2"
if ! rh_clock_set $((t1 - 10)) "$URL" "$URL2" 2>/dev/null; then ok "the clock refuses to move backwards"; else bad "moved backwards"; fi
RH_CLOCK_URLS="$URL $URL2" bash "$HERE/rehearsal-clock.sh" $((t1 - 10)) >/dev/null
[ "$(cast block latest --field timestamp --rpc-url "$URL")" -gt "$t1" ] && [ "$(cast block latest --field timestamp --rpc-url "$URL")" = "$(cast block latest --field timestamp --rpc-url "$URL2")" ] \
  && ok "a flow's wait for a time gone by moves every fork just past the latest" || bad "a flow's wait"

# ── the network's own limit on one transaction (EIP-7825) ──
to_beef() { cast send --unlocked --from "$ROLE" 0x000000000000000000000000000000000000BEEF --value 1 --gas-limit "$1" --rpc-url "$URL" 2>&1; }
to_beef 16777216 >/dev/null && ok "a transaction may ask for 2^24 gas" || bad "2^24 gas refused"
over=$(to_beef 16777217) && bad "a transaction asking for more than 2^24 gas was accepted"
grep -qi "gas limit\|gas.*too high\|cap" <<<"$over" && ok "one asking for more is refused, as on the network" || bad "the refusal over 2^24 gas reads: $over"

# ── a fork saved, stopped and carried on (#5225, part 3) ──
rh_clock_set $((t1 + 86400)) "$URL" "$URL2" || bad "clock step before the save"
cast send --unlocked --from "$ROLE" 0x000000000000000000000000000000000000BEEF --value 7 --rpc-url "$URL" >/dev/null || bad "send before the save"
mkdir -p "$WORK/save"
# A contract whose every call emits one event (LOG1, topic 0x2a), read back
# after the save: the handover gate reads events since the deploy block.
EMITTER=0x00000000000000000000000000000000000E7E17
cast rpc --rpc-url "$URL" anvil_setCode "$EMITTER" 0x602a60006000a100 >/dev/null || bad "emitter"
for _ in 1 2 3; do cast send --unlocked --from "$ROLE" "$EMITTER" --rpc-url "$URL" >/dev/null || bad "event"; done
emitted() { cast rpc --rpc-url "$URL" eth_getLogs "{\"fromBlock\":\"0x1d\",\"toBlock\":\"latest\",\"address\":\"$EMITTER\"}" | jq length; }
before_bal=$(cast balance 0x000000000000000000000000000000000000BEEF --rpc-url "$URL")
before_nonce=$(cast nonce "$ROLE" --rpc-url "$URL")
facts=$(rh_fork_save base-sepolia 84532 28 "$URL" "$WORK/save") && ok "a fork's state is saved" || bad "save failed"
node_time=$(( $(date +%s) + $(jq -r .clockOffset <<<"$facts") ))
rh_fork_stop_all
if rh_fork_resume "$facts" TEST_SRC_RPC_URL "$WORK/save" "$WORK/logs" "$ROLE"; then ok "the saved fork starts again"; else bad "the saved fork did not start"; fi
[ "$RH_LAST_URL" = "$URL" ] && ok "it answers where it did" || bad "url $RH_LAST_URL"
[ "$(cast balance 0x000000000000000000000000000000000000BEEF --rpc-url "$URL")" = "$before_bal" ] \
  && [ "$(cast nonce "$ROLE" --rpc-url "$URL")" = "$before_nonce" ] && ok "balances and nonces are as saved" || bad "state differs after the save"
[ "$(jq -r .events <<<"$facts")" = 3 ] && [ "$(emitted)" = 3 ] && ok "the events of the past blocks are still there" || bad "events after the save: $(emitted)"
ahead=$(( $(cast block latest --field timestamp --rpc-url "$URL") - node_time ))
[ "$ahead" -ge 0 ] && [ "$ahead" -le 60 ] && ok "its clock carries on from the saved time (+$ahead s)" || bad "clock off by $ahead s"
settled=$(( $(cast block-number --rpc-url "$URL") - 32 ))
cast nonce "$ROLE" --block "$settled" --rpc-url "$URL" >/dev/null 2>&1 && ok "a read 32 blocks behind the head answers" || bad "a settled read fails after a save"
cast send --unlocked --from "$ROLE" 0x000000000000000000000000000000000000BEEF --value 1 --rpc-url "$URL" >/dev/null 2>&1 \
  && ok "the role addresses may send again" || bad "a role lost its impersonation"
rh_fork_stop_all
if ! rh_fork_resume "$(jq -c '.forkBlockHash = "0x00"' <<<"$facts")" TEST_SRC_RPC_URL "$WORK/save" "$WORK/logs" 2>/dev/null; then
  ok "a source chain whose fork block changed is refused"
else
  bad "a changed fork block was accepted"
fi

rh_fork_stop_all
if ! rh_fork_resume "$(jq -c '.events = 4' <<<"$facts")" TEST_SRC_RPC_URL "$WORK/save" "$WORK/logs" 2>"$WORK/err" && grep -q "events it had" "$WORK/err"; then
  ok "a fork that comes back without all its events is refused"
else
  bad "a fork with missing events was accepted"
fi

rh_fork_stop_all
if ! cast chain-id --rpc-url "$URL" >/dev/null 2>&1; then ok "stopping ends every fork"; else bad "a fork outlived stop"; fi
# A node that does not end when asked must not hold the driver open.
bash -c 'trap "" TERM; while :; do sleep 1; done' &
stuck=$!; RH_FORK_PIDS=("$stuck"); sleep 0.5; SECONDS=0
RH_STOP_SECONDS=1 rh_fork_stop_all
if ! kill -0 "$stuck" 2>/dev/null && [ "$SECONDS" -lt 5 ]; then ok "a node that ignores the stop is ended"; else bad "a stuck node held the stop for $SECONDS s"; fi

echo
if [ "$fails" -gt 0 ]; then echo "$fails fork case(s) failed." >&2; exit 1; fi
echo "All fork cases pass."
