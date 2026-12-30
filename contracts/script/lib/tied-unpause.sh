#!/usr/bin/env bash
# tied-unpause.sh: the one rule for how an unpause that waits in the
# governance Timelock is written.
#
# A queued unpause names the pause it lifts, by that pause's count. If the
# contract is paused again before the operation runs, the count has moved and
# the call reverts, so an unpause decided for one incident never reopens the
# contract in the next. The count can only come from the contract itself, so
# this needs an RPC; without one there is no tied call to write and the caller
# must say so rather than fall back to the bare `unpause()`.
#
# Sourced by pause-all-chains.sh and deploy-testnet.sh.

# tied_unpause_call <key> <address> <rpc-url>
#   Prints the calldata. Returns 1 when the contract's answer can't be read,
#   and 2 when it is not paused now; the reason goes to stderr.
tied_unpause_call() {
  local key="$1" addr="$2" rpc="$3" answer paused count
  if [ "$key" = "diamond" ]; then
    if ! answer=$(cast call "$addr" 'pauseState()(bool,uint64)' --rpc-url "$rpc" 2>/dev/null); then
      echo "  $key ($addr): pauseState() can't be read" >&2
      return 1
    fi
    paused=$(sed -n 1p <<<"$answer")
    count=$(sed -n 2p <<<"$answer")
  else
    if ! paused=$(cast call "$addr" 'paused()(bool)' --rpc-url "$rpc" 2>/dev/null) ||
      ! count=$(cast call "$addr" 'pauseCount()(uint64)' --rpc-url "$rpc" 2>/dev/null); then
      echo "  $key ($addr): paused() or pauseCount() can't be read" >&2
      return 1
    fi
  fi
  # cast appends a short form to long numbers ("12345 [1.2e4]").
  count="${count%% *}"
  if ! [[ "$count" =~ ^[0-9]+$ ]]; then
    echo "  $key ($addr): the pause count is not a number: '$count'" >&2
    return 1
  fi
  if [ "$paused" != "true" ]; then
    echo "  $key ($addr): not paused now, so there is no pause to lift" >&2
    return 2
  fi
  if [ "$key" = "diamond" ]; then
    cast calldata 'unpauseIfPauseEpoch(uint64)' "$count"
  else
    cast calldata 'unpauseIfPauseCount(uint64)' "$count"
  fi
}

# tied_unpause_batch <slug> <timelock> <rpc-url> <key:address>...
#   Prints the governance Timelock's scheduleBatch and executeBatch calldata
#   that lifts every pause now in force among the targets, in one operation.
#   A target that is not paused is left out and named. Returns 1, printing no
#   operation, when anything it needs can't be read or encoded: a partial
#   operation pasted during a recovery is worse than none.
#
#   The wait is the one the timelock itself asks for this operation
#   (`requiredDelay`): the restart delay when only the Diamond is in it, the
#   standard delay when a cross-chain contract is. UNPAUSE_TIMELOCK_DELAY
#   overrides it (e.g. 172800 once the Pauser Safe has approved the operation
#   as urgent), and UNPAUSE_TIMELOCK_SALT the salt.
tied_unpause_batch() {
  local slug="$1" tl="$2" rpc="$3"
  shift 3
  local zero32=0x0000000000000000000000000000000000000000000000000000000000000000
  local entry key addr data rc t="" v="" p=""
  for entry in "$@"; do
    key="${entry%%:*}"
    addr="${entry#*:}"
    rc=0
    data=$(tied_unpause_call "$key" "$addr" "$rpc") || rc=$?
    if [ "$rc" = 2 ]; then continue; fi
    if [ "$rc" != 0 ]; then
      echo "  ERROR: no operation written for $slug: a queued unpause must name the pause it lifts." >&2
      return 1
    fi
    t="${t:+$t,}$addr"
    v="${v:+$v,}0"
    p="${p:+$p,}$data"
    printf "    lifts %-26s %s\n" "$key" "$data"
  done
  if [ -z "$t" ]; then
    echo "  [post-handover] nothing is paused on $slug, so there is nothing to queue"
    return 0
  fi

  # The salt must differ per run: an executed operation stays recorded, so the
  # same operation can't be queued twice.
  local salt="${UNPAUSE_TIMELOCK_SALT:-}"
  if [ -z "$salt" ] && ! salt=$(cast keccak "vaipakam-unpause-${slug}-$(date +%s)" 2>/dev/null); then
    echo "  ERROR: cast could not compute the salt for $slug" >&2
    return 1
  fi
  local id delay sched execd
  if ! id=$(cast call "$tl" 'hashOperationBatch(address[],uint256[],bytes[],bytes32,bytes32)(bytes32)' \
    "[$t]" "[$v]" "[$p]" "$zero32" "$salt" --rpc-url "$rpc" 2>/dev/null); then
    echo "  ERROR: the timelock $tl did not answer for $slug" >&2
    return 1
  fi
  delay="${UNPAUSE_TIMELOCK_DELAY:-}"
  if [ -z "$delay" ]; then
    if ! delay=$(cast call "$tl" 'requiredDelay(bytes32,address[],uint256[],bytes[])(uint256)' \
      "$id" "[$t]" "[$v]" "[$p]" --rpc-url "$rpc" 2>/dev/null); then
      echo "  ERROR: the timelock $tl did not say how long this operation waits on $slug" >&2
      return 1
    fi
    delay="${delay%% *}"
  fi
  if ! sched=$(cast calldata "scheduleBatch(address[],uint256[],bytes[],bytes32,bytes32,uint256)" \
    "[$t]" "[$v]" "[$p]" "$zero32" "$salt" "$delay" 2>/dev/null) ||
    ! execd=$(cast calldata "executeBatch(address[],uint256[],bytes[],bytes32,bytes32)" \
      "[$t]" "[$v]" "[$p]" "$zero32" "$salt" 2>/dev/null); then
    echo "  ERROR: cast could not encode the timelock operation for $slug" >&2
    return 1
  fi
  echo "  [post-handover] governance timelock ($tl) -> scheduleBatch then executeBatch:"
  echo "    id=$id  salt=$salt  wait=$delay s"
  echo "    [1] queue:   to=$tl data=$sched"
  echo "    [2] execute: to=$tl data=$execd"
  echo "        (after the wait, same salt, and within 14 days of it; a pause raised"
  echo "         meanwhile makes it revert: run this again and queue the new one)"
}

# tied_unpause_section <slug> <timelock-or-empty> <rpc-url-or-empty> <key:address>...
#   The post-handover half of an unpause printout: {tied_unpause_batch} when
#   the chain has a timelock and it can be written. When it can't, that is
#   fatal under POST_HANDOVER=1 (the direct calls don't work there once the
#   timelock owns unpause) and a note otherwise: a recorded timelock does not
#   by itself mean the chain was handed over.
tied_unpause_section() {
  local slug="$1" tl="$2" rpc="$3" why=""
  shift 3
  if [ -z "$tl" ]; then
    echo "  [post-handover] (no .timelock recorded: not handed over; use the direct calls above)"
    return 0
  fi
  if [ $# -eq 0 ]; then
    echo "  [post-handover] (no pausable targets resolved for this chain)"
    return 0
  fi
  if ! command -v cast >/dev/null 2>&1; then
    why="'cast' (foundry) is not installed"
  elif [ -z "$rpc" ]; then
    why="no RPC URL is set for it, so the pauses to name can't be read"
  elif tied_unpause_batch "$slug" "$tl" "$rpc" "$@"; then
    return 0
  else
    why="see the lines above"
  fi
  if [ "${POST_HANDOVER:-0}" = "1" ]; then
    echo "  [post-handover] ERROR: the timelock operation for $slug was not written ($why)." >&2
    echo "  The direct calls don't work once the timelock owns unpause. Fix this and run again." >&2
    return 1
  fi
  echo "  [post-handover] (timelock operation not written: $why. The direct calls above are"
  echo "                  the way while the admin still holds unpause. If this chain is handed"
  echo "                  over, fix that and run again with POST_HANDOVER=1. timelock=$tl)"
}
