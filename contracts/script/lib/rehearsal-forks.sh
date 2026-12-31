# shellcheck shell=bash
# ── A deploy rehearsal's forks, clock and redactor (#3891, design §14) ────
#
# Sourced by `script/rehearse.sh`. The forks live as long as the driver: one
# anvil per chain, forked from the chain's RPC at a block a safe depth behind
# the head, on loopback, with the REAL chain id, carrying the local-node marker
# and with only the role addresses impersonated.
#
# The launcher is shell rather than a function in packages/anvil-harness
# because the forks must outlive every step the driver runs (each a separate
# forge, cast or node process), and the driver is the one process that does.
# The harness's runners (#3894) receive the fork URLs this file prints.
#
# A fork URL carries a provider key. Nothing here echoes one: anvil's output
# goes through rh_redact into the run's log, and every log and the report
# pass through the same redactor.

RH_FORKS_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=rehearsal.sh
source "$RH_FORKS_DIR/rehearsal.sh"

RH_SAFE_DEPTH="${RH_SAFE_DEPTH:-12}"
RH_FORK_PIDS=()

# rh_secret_names — the environment names whose values must never reach a log:
# every RPC URL and every key variable.
rh_secret_names() {
  compgen -v | grep -E '(RPC_URL|_RPC|RPC_URLS|PRIVATE_KEY|API_KEY|_TOKEN)$' | grep -v '^RH_' || true
}

# rh_redact — a filter: every value of a name rh_secret_names lists is
# replaced by `${NAME}`. Literal matching (no regex), longest value first so a
# URL that contains another is replaced whole. Values shorter than 8
# characters are left alone, since a pinned "0" key would otherwise blank
# every zero in the log.
rh_redact() {
  local n pairs=()
  while IFS= read -r n; do
    [ -n "$n" ] || continue
    local v="${!n:-}"
    [ "${#v}" -ge 8 ] && pairs+=("$n" "$v")
  done < <(rh_secret_names)
  # Unit-separator joined: an environment value cannot carry a NUL, and no
  # URL or key carries U+001F.
  RH_PAIRS="$(printf '%s\037' "${pairs[@]+"${pairs[@]}"}")" awk '
    BEGIN {
      n = split(ENVIRON["RH_PAIRS"], kv, "\037")
      m = 0
      # An empty list still splits into empty fields; an empty value would
      # never advance the scan below, so only non-empty values are kept.
      for (i = 1; i + 1 <= n; i += 2) if (kv[i + 1] != "") { m++; name[m] = kv[i]; val[m] = kv[i + 1] }
      # longest value first
      for (i = 1; i <= m; i++) for (j = i + 1; j <= m; j++)
        if (length(val[j]) > length(val[i])) { t = val[i]; val[i] = val[j]; val[j] = t; t = name[i]; name[i] = name[j]; name[j] = t }
    }
    {
      line = $0
      for (i = 1; i <= m; i++) {
        out = ""
        while ((p = index(line, val[i])) > 0) {
          out = out substr(line, 1, p - 1) "${" name[i] "}"
          line = substr(line, p + length(val[i]))
        }
        line = out line
      }
      print line
      fflush()
    }'
}

# rh_fork_start SLUG CHAIN_ID RPC_VAR PORT LOG_DIR ADDRESS... — start one fork
# and set RH_LAST_URL to its loopback URL. Every ADDRESS is impersonated;
# nothing else is (`--accounts 0`: anvil's own development accounts, which it
# would otherwise sign for, do not exist on a rehearsal fork). Call it directly, never in `$(...)`: the fork's process id
# must reach this shell so rh_fork_stop_all can stop it.
rh_fork_start() {
  local slug="$1" chain_id="$2" rpc_var="$3" port="$4" log_dir="$5"
  shift 5
  local src="${!rpc_var:-}" url="http://127.0.0.1:$port" head block
  if [ -z "$src" ]; then
    echo "Error: $slug: $rpc_var is not set, so there is nothing to fork" >&2
    return 1
  fi
  head=$(cast block-number --rpc-url "$src" 2>/dev/null) || {
    echo "Error: $slug: could not read the head block from \$$rpc_var" >&2; return 1; }
  block=$((head - RH_SAFE_DEPTH))
  rh_fork_launch "$slug" "$chain_id" "$src" "$port" "$log_dir" "$block" || return 1
  cast rpc --rpc-url "$url" anvil_setCode "$REHEARSAL_MARKER_ADDRESS" "$REHEARSAL_MARKER_CODE" >/dev/null || return 1
  # Mine past the fork block, so no reader holding a cached view of the real
  # chain at that block can mistake it for the fork (forge keys its fork
  # cache by chain id and block number, and the chain id is the real one).
  cast rpc --rpc-url "$url" evm_mine >/dev/null || return 1
  rh_fork_allow "$url" "$@" || return 1
  printf '%s\t%s\t%s\t%s\n' "$slug" "$chain_id" "$block" "$url" >> "$log_dir/forks.tsv"
  RH_LAST_URL="$url"
}

# rh_fork_launch SLUG CHAIN_ID SOURCE_URL PORT LOG_DIR BLOCK [ANVIL_ARG...] —
# start the node itself and wait until it answers. Shared by a fresh fork and
# one carried on from a save.
rh_fork_launch() {
  local slug="$1" chain_id="$2" src="$3" port="$4" log_dir="$5" block="$6"
  shift 6
  local url="http://127.0.0.1:$port" pid i
  if cast chain-id --rpc-url "$url" >/dev/null 2>&1; then
    echo "Error: $slug: something already answers on $url; a rehearsal needs a fresh node" >&2
    return 1
  fi
  mkdir -p "$log_dir"
  # A real network refuses a transaction that asks for more than 2^24 gas
  # (EIP-7825); a fork does so only when told to.
  anvil --enable-tx-gas-limit --fork-url "$src" --fork-block-number "$block" --chain-id "$chain_id" \
    --host 127.0.0.1 --port "$port" --accounts 0 "$@" > >(rh_redact >> "$log_dir/anvil-$slug.log") 2>&1 &
  pid=$!
  RH_FORK_PIDS+=("$pid")
  for i in $(seq 1 300); do
    if [ "$(cast chain-id --rpc-url "$url" 2>/dev/null)" = "$chain_id" ]; then break; fi
    if ! kill -0 "$pid" 2>/dev/null; then
      echo "Error: $slug: the fork exited before it answered (see anvil-$slug.log)" >&2
      return 1
    fi
    sleep 0.2
  done
  [ "$(cast chain-id --rpc-url "$url" 2>/dev/null)" = "$chain_id" ] || {
    echo "Error: $slug: the fork did not answer with chain id $chain_id" >&2; return 1; }
}

# rh_fork_allow URL ADDRESS... — impersonate each address on the node.
rh_fork_allow() {
  local url="$1" a
  shift
  for a in "$@"; do
    [ -n "$a" ] || continue
    cast rpc --rpc-url "$url" anvil_impersonateAccount "$a" >/dev/null || return 1
  done
}

# ── Saving a fork and carrying it on (#5225, part 3) ──────────────────
# RH_SAVE_TAIL — blocks mined on a carried-on fork before anything reads it.
# A saved state holds only the latest block's state (the blocks, receipts and
# logs are all there): keeping every block's would write each contract's code
# again for every block. The indexer reads at a settled block up to 32 behind
# the head, so the head is moved that far past the saved block first.
RH_SAVE_TAIL=40

# rh_fork_events URL FROM_BLOCK TO_BLOCK — how many events the node returns for
# those blocks and one digest over them, as "COUNT DIGEST". The scripts that
# read events (the handover gate reads every role and ownership change since the
# deploy block) find none on a node that lost them, and a check that finds
# nothing can pass for the wrong reason.
rh_fork_events() {
  local url="$1" from="$2" to="$3"
  cast rpc --rpc-url "$url" eth_getLogs "$(printf '{"fromBlock":"0x%x","toBlock":"0x%x"}' "$from" "$to")" \
    | node -e '
      let t = ""; process.stdin.on("data", (d) => (t += d)).on("end", () => {
        const logs = JSON.parse(t);
        const h = require("node:crypto").createHash("sha256");
        for (const l of logs) h.update([l.blockNumber, l.blockHash, l.transactionHash, l.logIndex, l.address, l.topics.join(","), l.data].join("|") + "\n");
        console.log(logs.length, h.digest("hex"));
      });'
}

# rh_fork_save SLUG CHAIN_ID SOURCE_BLOCK URL OUT_DIR — write the fork's state
# to OUT_DIR/SLUG.state.gz and print its facts as one JSON object.
rh_fork_save() {
  local slug="$1" chain_id="$2" block="$3" url="$4" out="$5" latest hash fork_hash offset events
  latest=$(cast block-number --rpc-url "$url") || return 1
  hash=$(cast block "$latest" --field hash --rpc-url "$url") || return 1
  fork_hash=$(cast block "$block" --field hash --rpc-url "$url") || return 1
  events=$(rh_fork_events "$url" "$((block + 1))" "$latest") && [ -n "$events" ] || return 1
  # Adding nothing answers how far the node's clock is ahead of this machine's.
  offset=$(cast rpc --rpc-url "$url" evm_increaseTime 0) || return 1
  offset="${offset//\"/}"
  cast rpc --rpc-url "$url" anvil_dumpState false > "$out/$slug.state.rpc" || return 1
  node "$RH_FORKS_DIR/../rehearsal-save.mjs" state "$out/$slug.state.rpc" "$out/$slug.state.gz" || return 1
  rm -f "${out:?}/${slug:?}.state.rpc"
  jq -nc --arg chain "$slug" --argjson chainId "$chain_id" --argjson forkBlock "$block" --arg forkBlockHash "$fork_hash" \
    --arg url "$url" --argjson latestBlock "$latest" --arg latestHash "$hash" --argjson clockOffset "$((offset))" \
    --argjson events "${events%% *}" --arg eventsDigest "${events##* }" \
    '{chain:$chain,chainId:$chainId,forkBlock:$forkBlock,forkBlockHash:$forkBlockHash,url:$url,latestBlock:$latestBlock,latestHash:$latestHash,events:$events,eventsDigest:$eventsDigest,clockOffset:$clockOffset}'
}

# rh_fork_resume FACTS RPC_VAR SAVE_DIR LOG_DIR ADDRESS... — start the fork
# FACTS (rh_fork_save's object) describes, on the same source block and port,
# with its saved state. Refuses when the source chain no longer has that
# block, or the node is not where the save left it, or does not return every
# event it returned then. An impersonation is lost
# with a node, so every ADDRESS is allowed again; the clock goes to the saved
# time plus the time passed since. Call directly, never in `$(...)`.
rh_fork_resume() {
  local facts="$1" rpc_var="$2" save_dir="$3" log_dir="$4"
  shift 4
  local slug chain_id block fork_hash url latest hash events offset src state now_offset
  { read -r slug; read -r chain_id; read -r block; read -r fork_hash; read -r url; read -r latest; read -r hash; read -r events; read -r offset; } \
    < <(jq -r '.chain,.chainId,.forkBlock,.forkBlockHash,.url,.latestBlock,.latestHash,"\(.events) \(.eventsDigest)",.clockOffset' <<<"$facts")
  [ -n "$offset" ] || { echo "Error: the save does not describe this fork" >&2; return 1; }
  src="${!rpc_var:-}"
  [ -n "$src" ] || { echo "Error: $slug: $rpc_var is not set, so there is nothing to fork" >&2; return 1; }
  if [ "$(cast block "$block" --field hash --rpc-url "$src" 2>/dev/null)" != "$fork_hash" ]; then
    echo "Error: $slug: \$$rpc_var does not answer with block $block as it was when the run started" >&2
    return 1
  fi
  # Unpacked outside the save, which stays as it was sealed.
  state=$(mktemp) || return 1
  gunzip -c "$save_dir/$slug.state.gz" > "$state" || return 1
  rh_fork_launch "$slug" "$chain_id" "$src" "${url##*:}" "$log_dir" "$block" --load-state "$state" || { rm -f "$state"; return 1; }
  rm -f "$state"
  if [ "$(cast block-number --rpc-url "$url")" != "$latest" ] || [ "$(cast block "$latest" --field hash --rpc-url "$url")" != "$hash" ]; then
    echo "Error: $slug: the fork did not come back at block $latest as saved" >&2
    return 1
  fi
  if [ "$(rh_fork_events "$url" "$((block + 1))" "$latest")" != "$events" ]; then
    echo "Error: $slug: the fork did not come back with the events it had (${events%% *}), so a check that reads them would find too few" >&2
    return 1
  fi
  rehearsal_node_has_marker "$url" || { echo "Error: $slug: the fork came back without the local-node marker" >&2; return 1; }
  cast rpc --rpc-url "$url" anvil_mine "$(printf '0x%x' "$RH_SAVE_TAIL")" >/dev/null || return 1
  now_offset=$(cast rpc --rpc-url "$url" evm_increaseTime 0) || return 1
  now_offset="${now_offset//\"/}"
  if [ "$offset" -gt "$((now_offset))" ]; then
    cast rpc --rpc-url "$url" evm_increaseTime "$((offset - now_offset))" >/dev/null || return 1
  fi
  cast rpc --rpc-url "$url" evm_mine >/dev/null || return 1
  rh_fork_allow "$url" "$@" || return 1
  RH_LAST_URL="$url"
}

# rh_fork_stop_all — stop every fork this driver started. A node that has not
# ended RH_STOP_SECONDS after it was asked to is ended without asking: one with
# a read outstanding at its provider can otherwise hold the driver open for good.
RH_STOP_SECONDS="${RH_STOP_SECONDS:-15}"
rh_fork_stop_all() {
  local pid until_s=$((SECONDS + RH_STOP_SECONDS))
  for pid in "${RH_FORK_PIDS[@]+"${RH_FORK_PIDS[@]}"}"; do
    kill "$pid" 2>/dev/null || true
  done
  for pid in "${RH_FORK_PIDS[@]+"${RH_FORK_PIDS[@]}"}"; do
    while kill -0 "$pid" 2>/dev/null && [ "$SECONDS" -lt "$until_s" ]; do sleep 0.2; done
    kill -9 "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  done
  RH_FORK_PIDS=()
}

# rh_clock_set TIMESTAMP URL... — move every fork to the same time and mine a
# block there. The forks never drift apart: reward days on Base and on the
# mirrors are compared across chains. Refuses to move a fork backwards.
rh_clock_set() {
  local ts="$1" url now
  shift
  for url in "$@"; do
    now=$(cast block latest --field timestamp --rpc-url "$url" 2>/dev/null) || return 1
    if [ "$ts" -lt "$now" ]; then
      echo "Error: the clock cannot move a fork backwards ($ts < $now)" >&2
      return 1
    fi
  done
  for url in "$@"; do
    cast rpc --rpc-url "$url" evm_setNextBlockTimestamp "$ts" >/dev/null || return 1
    cast rpc --rpc-url "$url" evm_mine >/dev/null || return 1
  done
}

# rh_clock_now URL... — the latest of the forks' times. Between two clock steps
# each fork's blocks follow its own transactions, so only the latest of them is
# a time every fork can still be moved to.
rh_clock_now() {
  local url t max=0
  for url in "$@"; do
    t=$(cast block latest --field timestamp --rpc-url "$url" 2>/dev/null) || return 1
    if [ "$t" -gt "$max" ]; then max=$t; fi
  done
  echo "$max"
}

# rh_clock_align URL... — move every fork to the latest of their times, so a
# run starts, or is carried on, with one clock.
rh_clock_align() {
  local now
  now=$(rh_clock_now "$@") || return 1
  rh_clock_set "$((now + 1))" "$@"
}

# rh_feeds_restamp SLUG URL GUARD FROM_BLOCK STANDIN_CODE OUT_TSV — after a
# clock step, bring every price source the chain's guard holds to the fork's
# new time, changing nothing else (#3891, ruling on open item 4).
#
#   - The list is read from the fork (script/rehearsal/ListPriceFeeds.s.sol),
#     plus the asset direct feeds found from the guard's own change events
#     since FROM_BLOCK. Never kept by hand.
#   - A repo mock feed is re-stamped through its own setter; a feed already
#     replaced in this run gets its time slot written; any other feed is
#     REPLACED by the rehearsal stand-in carrying the same round, answer and
#     decimals, and is reported as replaced. A real aggregator's own storage is
#     never written.
#   - Each feed is proven after: round, answer and decimals equal to before,
#     the time equal to the fork's, and the guard reads it. A feed that fails
#     the proof fails the run by name.
#   - The sequencer status feed is left alone (moving its start time would put
#     the fork inside the recovery window). A source the rehearsal cannot
#     re-stamp (Pyth, a secondary query oracle) fails the run by name.
#
# Writes one line per feed to OUT_TSV: slug, address, label, mechanism, answer,
# time before, time after. Needs cast, jq and node; runs from contracts/.
rh_feeds_restamp() {
  local slug="$1" url="$2" guard="$3" from="$4" code="$5" out="$6"
  local ts list line addr label before after r0 a0 t0 r1 a1 t1 d0 d1 desc mech slot2 ok topic subj f
  ts=$(cast block latest --field timestamp --rpc-url "$url") || return 1
  if [ -n "${RH_FEED_LIST:-}" ]; then
    list="$RH_FEED_LIST" # tests only: stands for the list script's output
  else
    list=$(FOUNDRY_NO_STORAGE_CACHING=true forge script script/rehearsal/ListPriceFeeds.s.sol \
      --sig 'list(address)' "$guard" --rpc-url "$url" 2>&1) || { printf '%s\n' "$list" | tail -5 >&2; echo "Error: $slug: the price source list could not be read" >&2; return 1; }
  fi
  if printf '%s\n' "$list" | grep -q '^ *UNCOVERED '; then
    printf '%s\n' "$list" | sed -n 's/^ *UNCOVERED /Error: '"$slug"': cannot re-stamp /p' >&2
    return 1
  fi
  # Asset direct feeds: the guard keys them by asset; its ConfigSet events name the assets.
  topic=$(cast to-uint256 17)
  for subj in $(cast logs --rpc-url "$url" --from-block "$from" --address "$guard" \
      'ConfigSet(uint8 indexed,bytes32 indexed,bytes32)' "$topic" --json 2>/dev/null \
      | jq -r '.[]?.topics[2] // empty' | sort -u); do
    f=$(cast call "$guard" 'assetDirectFeed(address)(address)' "0x${subj: -40}" --rpc-url "$url") || return 1
    [ "$f" != 0x0000000000000000000000000000000000000000 ] && list+=$'\n'"FEED $f asset-direct-0x${subj: -40}"
  done
  while IFS= read -r line; do
    line="${line#"${line%%[![:space:]]*}"}"
    case "$line" in FEED\ *) ;; *) continue ;; esac
    read -r _ addr label <<<"$line"
    before=$(cast call "$addr" 'latestRoundData()(uint80,int256,uint256,uint256,uint80)' --rpc-url "$url" 2>/dev/null | cut -d' ' -f1) \
      || { echo "Error: $slug: feed $addr ($label) does not answer latestRoundData" >&2; return 1; }
    r0=$(sed -n 1p <<<"$before"); a0=$(sed -n 2p <<<"$before"); t0=$(sed -n 4p <<<"$before")
    d0=$(cast call "$addr" 'decimals()(uint8)' --rpc-url "$url" | cut -d' ' -f1) || return 1
    desc=$(cast call "$addr" 'description()(string)' --rpc-url "$url" 2>/dev/null || true)
    # A source that already answers with the present time stays as it is: the
    # testnet rig's own feeds always do, and their code is part of the deploy.
    [ "$t0" -ge "$ts" ] && desc=current
    case "$desc" in
      current) mech=current ;;
      '"MockChainlinkAggregator"')
        mech=mock-setter
        cast send --unlocked --from "$DEPLOYER_ADDRESS" "$addr" 'setUpdatedAt(uint256)' "$ts" --rpc-url "$url" >/dev/null || return 1 ;;
      '"RehearsalFeedStandIn"')
        mech=stand-in
        cast rpc --rpc-url "$url" anvil_setStorageAt "$addr" 0x1 "$(cast to-uint256 "$ts")" >/dev/null || return 1 ;;
      *)
        mech=replaced
        slot2=$(node -e 'console.log("0x" + ((BigInt(process.argv[2]) << 80n) | BigInt(process.argv[1])).toString(16).padStart(64, "0"))' "$r0" "$d0")
        cast rpc --rpc-url "$url" anvil_setCode "$addr" "$code" >/dev/null || return 1
        cast rpc --rpc-url "$url" anvil_setStorageAt "$addr" 0x0 "$(cast to-uint256 "$a0")" >/dev/null || return 1
        cast rpc --rpc-url "$url" anvil_setStorageAt "$addr" 0x1 "$(cast to-uint256 "$ts")" >/dev/null || return 1
        cast rpc --rpc-url "$url" anvil_setStorageAt "$addr" 0x2 "$slot2" >/dev/null || return 1 ;;
    esac
    after=$(cast call "$addr" 'latestRoundData()(uint80,int256,uint256,uint256,uint80)' --rpc-url "$url" | cut -d' ' -f1) || return 1
    r1=$(sed -n 1p <<<"$after"); a1=$(sed -n 2p <<<"$after"); t1=$(sed -n 4p <<<"$after")
    d1=$(cast call "$addr" 'decimals()(uint8)' --rpc-url "$url" | cut -d' ' -f1) || return 1
    if [ "$r1" != "$r0" ] || [ "$a1" != "$a0" ] || [ "$d1" != "$d0" ] || { [ "$t1" != "$ts" ] && [ "$mech" != current ]; }; then
      echo "Error: $slug: feed $addr ($label) moved more than its time (round $r0->$r1, answer $a0->$a1, decimals $d0->$d1, time $t1 not $ts)" >&2
      return 1
    fi
    ok=$(cast call "$guard" 'readFeed(address,bool)(bool,uint256,uint8)' "$addr" true --rpc-url "$url" | sed -n 1p)
    if [ "$ok" != true ]; then
      echo "Error: $slug: the price guard does not read feed $addr ($label) after the re-stamp" >&2
      return 1
    fi
    printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$slug" "$addr" "$label" "$mech" "$a0" "$t0" "$t1" >> "$out"
  done <<<"$list"
}
