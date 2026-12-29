#!/usr/bin/env bash
# Tests for tied-unpause.sh, with a stub `cast`: no chain, seconds.
# The rule they hold: a queued unpause always names the pause in force, a
# target that is not paused is left out, and nothing is written when any
# answer it needs is missing.
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# The stub answers from files named by address: <addr>.paused and
# <addr>.count. A missing file is a failed read.
mkdir -p "$work/bin" "$work/chain"
cat >"$work/bin/cast" <<'STUB'
#!/usr/bin/env bash
set -u
case "$1" in
  call)
    addr="$2" sig="$3"
    case "$sig" in
      'pauseState()(bool,uint64)') cat "$CHAIN/$addr.paused" "$CHAIN/$addr.count" ;;
      'paused()(bool)') cat "$CHAIN/$addr.paused" ;;
      'pauseCount()(uint64)') cat "$CHAIN/$addr.count" ;;
      'hashOperationBatch('*) [ -e "$CHAIN/$addr.timelock" ] && echo 0xid ;;
      'requiredDelay('*) [ -e "$CHAIN/$addr.timelock" ] && cat "$CHAIN/$addr.timelock" ;;
      *) echo "unexpected call $sig" >&2; exit 9 ;;
    esac ;;
  calldata) shift; echo "$*" | tr ' ' '|' ;;
  keccak) echo 0xsalt ;;
  *) echo "unexpected cast $1" >&2; exit 9 ;;
esac
STUB
chmod +x "$work/bin/cast"
export PATH="$work/bin:$PATH" CHAIN="$work/chain"
unset POST_HANDOVER UNPAUSE_TIMELOCK_DELAY UNPAUSE_TIMELOCK_SALT

# shellcheck source=/dev/null
source "$here/tied-unpause.sh"

fails=0
check() { # check <name> <condition...>
  local name="$1"
  shift
  if "$@"; then echo "ok   $name"; else
    echo "FAIL $name"
    fails=$((fails + 1))
  fi
}
has() { grep -qF -- "$2" <<<"$1"; }
hasnt() { ! has "$1" "$2"; }
state() { # state <addr> <paused> <count>
  echo "$2" >"$CHAIN/$1.paused"
  echo "$3" >"$CHAIN/$1.count"
}

state 0xD true "12345 [1.234e4]"
state 0xA true 3
state 0xB false 7
echo "604800 [6.048e5]" >"$CHAIN/0xT.timelock"

out=$(tied_unpause_section slug 0xT rpc diamond:0xD messenger:0xA pool:0xB 2>&1)
rc=$?
check "writes an operation" test "$rc" = 0
check "names the Diamond's pause" has "$out" 'unpauseIfPauseEpoch(uint64)|12345'
check "names the contract's pause" has "$out" 'unpauseIfPauseCount(uint64)|3'
check "leaves out what is not paused" hasnt "$out" 'unpauseIfPauseCount(uint64)|7'
check "and says so" has "$out" 'pool (0xB): not paused now'
check "queues exactly the two" has "$out" '[0xD,0xA]|[0,0]|'
check "waits what the timelock asks" has "$out" '|0xsalt|604800'
check "never writes a bare unpause" hasnt "$out" 'unpause()'

out=$(UNPAUSE_TIMELOCK_DELAY=172800 tied_unpause_section slug 0xT rpc diamond:0xD 2>&1)
check "takes a given wait" has "$out" '|0xsalt|172800'

rm "$CHAIN/0xA.count"
out=$(tied_unpause_section slug 0xT rpc diamond:0xD messenger:0xA 2>&1)
rc=$?
check "an unread count writes nothing" hasnt "$out" 'scheduleBatch('
check "a note before handover" test "$rc" = 0
out=$(POST_HANDOVER=1 tied_unpause_section slug 0xT rpc diamond:0xD messenger:0xA 2>&1)
rc=$?
check "fatal after handover" test "$rc" = 1
check "still nothing written" hasnt "$out" 'scheduleBatch('

state 0xA true "not-a-number"
out=$(POST_HANDOVER=1 tied_unpause_section slug 0xT rpc messenger:0xA 2>&1)
check "a count that is not a number is refused" test $? = 1
state 0xA true 3
out=$(POST_HANDOVER=1 tied_unpause_section slug 0xX rpc messenger:0xA 2>&1)
check "a silent timelock is refused" test $? = 1
check "with nothing to paste" hasnt "$out" 'scheduleBatch('
out=$(POST_HANDOVER=1 tied_unpause_section slug 0xT "" messenger:0xA 2>&1)
check "no RPC is refused after handover" test $? = 1

out=$(POST_HANDOVER=1 tied_unpause_section slug 0xT rpc pool:0xB 2>&1)
check "nothing paused is not an error" test $? = 0
check "and is said" has "$out" 'nothing is paused on slug'
out=$(tied_unpause_section slug "" rpc diamond:0xD 2>&1)
check "no timelock recorded is said" has "$out" 'not handed over'

[ "$fails" = 0 ] && echo "tied-unpause: all passed"
exit $((fails > 0))
