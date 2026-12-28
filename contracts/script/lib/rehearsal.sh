# shellcheck shell=bash
# ── The shell half of a deploy rehearsal (#3891, design §11-§13) ──────────
#
# A deploy rehearsal runs the REAL deploy script, phase by phase, against a
# local fork of the target chain started by `script/rehearse.sh`. The fork
# keeps the real chain id, so every per-chain branch of the deploy takes the
# path it takes on the real chain. Six things differ, each declared once:
# the network (a fork), the signer (impersonated role addresses, no key), the
# output root (a scratch folder), the clock, CCIP (a local relay) and the
# off-chain publishing (dry runs). This file carries the first three for the
# shell; `script/lib/ArtifactRoot.sol` and `script/lib/Signers.sol` carry the
# same rules for Solidity, and the two halves must agree.
#
# Entering the mode needs BOTH tests, and either alone is refused:
#   - the flag: `--rehearse` on the deploy script, with the run's scratch
#     folder exported by the driver as VAIPAKAM_REHEARSAL_ROOT;
#   - the node: the RPC answers on a loopback address AND carries the
#     local-node marker (code at a keyless address only a dev node can place).
# Without the flag, a node carrying the marker is refused, so a real deploy
# can never run against a fork and a rehearsal can never reach a real chain.
#
# The functions below are the only places the deploy scripts:
#   - decide the mode (rehearsal_prescan, rehearsal_enter, rehearsal_refuse_marker_node);
#   - resolve where records and forge's outputs go (RECORDS_ROOT, BROADCAST_ROOT);
#   - send a transaction from the shell (vk_cast_send) or name a role's address
#     (vk_role_address);
#   - pin the gas price of a chain whose own estimate cannot be trusted
#     (vk_pin_gas_price);
#   - run `forge script` (the `forge` function, which adds forge's unlocked
#     sending to a broadcasting script in a rehearsal and, in a plan's hand
#     step, the chain's gas price; otherwise it changes nothing).
#
# Nothing here prints a key, an RPC URL or a value read from `.env`.

# The marker, byte for byte as in ArtifactRoot.sol and the harness's fixture.ts.
# Address: the low 20 bytes of keccak256("vaipakam.e2e.local-node-marker").
REHEARSAL_MARKER_ADDRESS="0x58d3f406f8290e7ca4c3867124476ec6d128985b"
REHEARSAL_MARKER_CODE="0xfe76616970616b616d20653265206c6f63616c206e6f6465"
REHEARSAL_SCRATCH_PREFIX="deployments/.forge-test/rehearsal/"

# Defaults for a real run. rehearsal_enter replaces them.
REHEARSE="${REHEARSE:-0}"
# Only a plan's own hand step names a chain (vk_pin_hand_step), after this file
# is loaded. One left in the operator's shell would pin another chain's price.
unset VK_CHAIN
_REHEARSAL_LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# rehearsal_prescan "$@" — sets REHEARSE=1 when the operator's arguments carry
# `--rehearse`. Read-only and run BEFORE `.env` is loaded, because the loader
# must already know whether to leave the key variables out (design §12). The
# argument parser still owns the flag; this only peeks.
rehearsal_prescan() {
  local a
  for a in "$@"; do
    [ "$a" = "--rehearse" ] && REHEARSE=1
  done
  return 0
}

# rehearsal_env_load_flags — the loader options this mode needs, one per line.
rehearsal_env_load_flags() {
  [ "$REHEARSE" = 1 ] && printf '%s\n' --drop-key-vars
  return 0
}

# rehearsal_is_loopback_url URL — the harness's assertLoopbackUrl, in shell:
# http(s) to 127.0.0.1, localhost or ::1, with an optional port and path.
rehearsal_is_loopback_url() {
  local url="$1" rest host
  case "$url" in
    http://*) rest="${url#http://}" ;;
    https://*) rest="${url#https://}" ;;
    *) return 1 ;;
  esac
  # No credentials in the authority: `http://127.0.0.1@evil.example` has the
  # host after the `@`.
  rest="${rest%%/*}"
  case "$rest" in *@*) return 1 ;; esac
  case "$rest" in
    \[::1\] | \[::1\]:*) return 0 ;;
  esac
  host="${rest%%:*}"
  if [ "$rest" != "$host" ]; then
    # Whatever follows the host must be a port and nothing else.
    case "${rest#*:}" in '' | *[!0-9]*) return 1 ;; esac
  fi
  case "$host" in
    127.0.0.1 | localhost) return 0 ;;
  esac
  return 1
}

# rehearsal_node_has_marker RPC — TRUE when the node carries the marker.
rehearsal_node_has_marker() {
  local code
  code=$(cast code "$REHEARSAL_MARKER_ADDRESS" --rpc-url "$1" 2>/dev/null) || return 1
  [ "$(printf '%s' "$code" | tr 'A-F' 'a-f')" = "$REHEARSAL_MARKER_CODE" ]
}

# rehearsal_root_ok ROOT — the Solidity rule's two total tests: under the
# rehearsal scratch prefix, and no `..` segment.
rehearsal_root_ok() {
  local root="$1"
  case "$root" in "$REHEARSAL_SCRATCH_PREFIX"?*) : ;; *) return 1 ;; esac
  case "/$root/" in */../*) return 1 ;; esac
  return 0
}

# rehearsal_refuse_marker_node RPC — a REAL run's check: refuse a node that
# carries the marker. Called by every phase that talks to a node.
rehearsal_refuse_marker_node() {
  [ "$REHEARSE" = 1 ] && return 0
  if rehearsal_node_has_marker "$1"; then
    echo "Error: this node carries the local-node marker, so it is a local fork, not the chain it presents." >&2
    echo "       A real deploy never runs against a fork; to rehearse, run script/rehearse.sh." >&2
    return 1
  fi
  return 0
}

# rehearsal_key_var_names ENV_FILE — every name ending in PRIVATE_KEY that the
# environment or the file carries, one per line, names only.
rehearsal_key_var_names() {
  {
    compgen -v | grep -E 'PRIVATE_KEY$' || true
    if [ -f "$1" ]; then
      sed -nE 's/^[[:space:]]*(export[[:space:]]+)?([A-Za-z_][A-Za-z0-9_]*PRIVATE_KEY)[[:space:]]*=.*/\2/p' "$1"
    fi
  } | sort -u
}

# rehearsal_enter RPC CONTRACTS_DIR ENV_FILE — enter rehearsal mode or refuse.
# Exports the flag, pins every key variable to zero, and points the record
# root and forge's broadcast and cache folders at the run's scratch folder.
rehearsal_enter() {
  local rpc="$1" contracts_dir="$2" env_file="$3" v
  [ "$REHEARSE" = 1 ] || return 0
  if ! rehearsal_root_ok "${VAIPAKAM_REHEARSAL_ROOT:-}"; then
    echo "Error: --rehearse needs VAIPAKAM_REHEARSAL_ROOT under $REHEARSAL_SCRATCH_PREFIX with no '..' segment." >&2
    echo "       Run the rehearsal through script/rehearse.sh, which prepares the folder." >&2
    return 1
  fi
  if ! rehearsal_is_loopback_url "$rpc"; then
    echo "Error: --rehearse refuses a node that is not on this machine (127.0.0.1, localhost or ::1)." >&2
    return 1
  fi
  if ! rehearsal_node_has_marker "$rpc"; then
    echo "Error: --rehearse refuses a node without the local-node marker; only a fork started by script/rehearse.sh carries it." >&2
    return 1
  fi
  for v in DEPLOYER_ADDRESS ADMIN_ADDRESS; do
    if [ -z "${!v:-}" ]; then
      echo "Error: --rehearse needs $v: a rehearsal signs as the role's stated address, never with a key." >&2
      return 1
    fi
  done
  export VAIPAKAM_REHEARSAL=1
  export VAIPAKAM_REHEARSAL_ROOT
  # Pin every key variable to zero. Forge reads `.env` by itself and keeps a
  # value already in the environment, so this is what keeps a key away from
  # forge, not only from this shell. A script that still asked for a key
  # would get zero, and Signers refuses a zero key outside a rehearsal.
  while IFS= read -r v; do
    [ -n "$v" ] && export "$v=0"
  done < <(rehearsal_key_var_names "$env_file")

  RECORDS_ROOT="$contracts_dir/$VAIPAKAM_REHEARSAL_ROOT"
  mkdir -p "$RECORDS_ROOT/.forge/broadcast" "$RECORDS_ROOT/.forge/cache"
  BROADCAST_ROOT="$RECORDS_ROOT/.forge/broadcast"
  export FOUNDRY_BROADCAST="$BROADCAST_ROOT"
  # Forge caches a forked chain's state on disk keyed by chain id and block
  # number. A fork keeps the real chain id, so a cached reading of the REAL
  # chain at the same block would stand in for the fork's state (without the
  # marker, without the run's own transactions). A rehearsal never uses it.
  export FOUNDRY_NO_STORAGE_CACHING=true
  export FOUNDRY_CACHE_PATH="$RECORDS_ROOT/.forge/cache"
  # Forge keeps a script's run file beside its compile cache, so the cache
  # moves with the broadcast folder. Seed the scratch cache with the real
  # compile index so nothing recompiles; the real cache is never written.
  if [ ! -f "$FOUNDRY_CACHE_PATH/solidity-files-cache.json" ] && [ -f "$contracts_dir/cache/solidity-files-cache.json" ]; then
    cp "$contracts_dir/cache/solidity-files-cache.json" "$FOUNDRY_CACHE_PATH/"
  fi
  echo "  · rehearsal: records, journals and forge's run cache go to $VAIPAKAM_REHEARSAL_ROOT"
  return 0
}

# rehearsal_set_roots CONTRACTS_DIR — the real run's roots. Call before
# rehearsal_enter, which replaces them.
rehearsal_set_roots() {
  RECORDS_ROOT="$1/deployments"
  BROADCAST_ROOT="${FOUNDRY_BROADCAST:-$1/broadcast}"
}

# vk_role_address ROLE — the role's address. A rehearsal reads only
# <ROLE>_ADDRESS. A real run derives it from <ROLE>_PRIVATE_KEY and requires it
# to equal <ROLE>_ADDRESS when that is set (Signers.sol enforces the stated
# address on a real chain; this mirrors it for the shell's own sends).
vk_role_address() {
  local role="$1" addr_var="${1}_ADDRESS" key_var="${1}_PRIVATE_KEY" derived stated
  stated="${!addr_var:-}"
  if [ "$REHEARSE" = 1 ]; then
    [ -n "$stated" ] || { echo "Error: a rehearsal needs $addr_var" >&2; return 1; }
    printf '%s\n' "$stated"
    return 0
  fi
  [ -n "${!key_var:-}" ] || { echo "Error: $key_var is not set" >&2; return 1; }
  derived=$(cast wallet address --private-key "${!key_var}" 2>/dev/null) || {
    echo "Error: $key_var is not a valid key (value withheld)" >&2; return 1; }
  if [ -n "$stated" ] && [ "$(printf '%s' "$stated" | tr 'A-F' 'a-f')" != "$(printf '%s' "$derived" | tr 'A-F' 'a-f')" ]; then
    echo "Error: $addr_var is not the address of $key_var" >&2
    return 1
  fi
  printf '%s\n' "$derived"
}

# vk_pin_gas_price CHAIN_SLUG — exports the gas price and priority tip every
# broadcast on that chain uses, where one is set or needed; says so on stderr.
#
# #2548: on 2026-10-18 forge estimated a 1-wei legacy gas price on BNB testnet
# (the node's minimum is 0.1 gwei), and the transaction sat unmined until it
# was replaced by hand. forge and cast both read ETH_GAS_PRICE, so one export
# covers every broadcast. `<CHAIN>_GAS_PRICE_WEI` in .env sets it for any chain
# (BNB_TESTNET_GAS_PRICE_WEI); BNB testnet defaults to 1 gwei when nothing is
# set. An ETH_GAS_PRICE already in the environment wins.
#
# Pinning the price alone is not enough (FreshDeployHardeningPlan lesson 8):
# forge sends EIP-1559 transactions, takes the pin as the MAX fee, and offered
# a 1 wei priority tip, which that node refused. So a pinned price pins the tip
# too: `<CHAIN>_PRIORITY_GAS_PRICE_WEI`, else the pinned price itself. An
# ETH_PRIORITY_GAS_PRICE already in the environment wins.
vk_pin_gas_price() {
  local prefix price_var tip_var
  prefix=$(printf '%s' "$1" | tr 'a-z-' 'A-Z_')
  price_var="${prefix}_GAS_PRICE_WEI"
  tip_var="${prefix}_PRIORITY_GAS_PRICE_WEI"
  if [ -z "${ETH_GAS_PRICE:-}" ]; then
    if [ -n "${!price_var:-}" ]; then
      export ETH_GAS_PRICE="${!price_var}"
    elif [ "$1" = bnb-testnet ]; then
      export ETH_GAS_PRICE=1000000000
    fi
  fi
  [ -n "${ETH_GAS_PRICE:-}" ] || return 0
  if [ -z "${ETH_PRIORITY_GAS_PRICE:-}" ]; then
    export ETH_PRIORITY_GAS_PRICE="${!tip_var:-$ETH_GAS_PRICE}"
  fi
  echo "  gas price pinned for this run: ${ETH_GAS_PRICE} wei (priority tip ${ETH_PRIORITY_GAS_PRICE} wei)" >&2
  if [ "$ETH_PRIORITY_GAS_PRICE" -gt "$ETH_GAS_PRICE" ] 2>/dev/null; then
    echo "Error: the priority tip (${ETH_PRIORITY_GAS_PRICE} wei) is above the pinned max fee (${ETH_GAS_PRICE} wei)." >&2
    return 1
  fi
}

# vk_pin_hand_step — the pin for one send of a plan's hand step. Such a step
# runs outside deploy-testnet.sh, so it names its chain in VK_CHAIN
# (deploy-plan.mjs) and each send pins for itself, in a subshell, so nothing
# carries over to a step on another chain. Without VK_CHAIN it does nothing:
# the deploy script has pinned the whole run already.
vk_pin_hand_step() {
  [ -z "${VK_CHAIN:-}" ] || vk_pin_gas_price "$VK_CHAIN"
}

# vk_cast_send ROLE cast-send-args... — the one way the deploy scripts send a
# transaction from the shell. A real run signs with <ROLE>_PRIVATE_KEY; a
# rehearsal sends from <ROLE>_ADDRESS, which the fork has impersonated. Under
# the sending program (DEPLOY_LEDGER_DIR) the send goes through its ledger, like
# every forge broadcast, so repeating a stopped line never sends it twice.
vk_cast_send() {
  local role="$1" key_var="${1}_PRIVATE_KEY" addr
  shift
  addr=$(vk_role_address "$role") || return 1
  (
    vk_pin_hand_step || exit 1
    if [ -n "${DEPLOY_LEDGER_DIR:-}" ]; then
      REHEARSE="$REHEARSE" node "$_REHEARSAL_LIB_DIR/../broadcast-ledger.mjs" send --dir "$DEPLOY_LEDGER_DIR" --from "$addr" -- "$@"
    elif [ "$REHEARSE" = 1 ]; then
      cast send --unlocked --from "$addr" "$@"
    else
      # cast's words can hold the node's address, whose path is its key.
      set -o pipefail
      { cast send --private-key "${!key_var}" "$@" 2>&1 >&3 3>&- \
          | sed -E "s#(https?|wss?)://[^[:space:]\"')]+#<url>#g" >&2; } 3>&1
    fi
  )
}

# rehearsal_copy_contracts_pkg PACKAGE_DIR COPY_DIR — the rehearsal's own copy
# of packages/contracts, which the abi-sync step exports into. The whole
# package is copied, never a list of its folders: a list went stale when the
# error meanings (`errors/`) were added. The installed dependencies are linked,
# because the export's scripts import them (viem) and Node looks for them from
# the script's own folder upwards. Either gap failed the last step of a
# rehearsal where the real run, which exports in place, does not.
rehearsal_copy_contracts_pkg() {
  local from="$1" to="$2" entry
  if [ ! -d "$from/node_modules" ]; then
    echo "Error: $from/node_modules missing — run \`pnpm install\` at the monorepo root first." >&2
    return 1
  fi
  # Each step names its own failure: a caller's `|| return` turns `set -e` off
  # in here.
  rm -rf "$to" || return 1
  mkdir -p "$to" || return 1
  for entry in "$from"/*; do
    [ "$(basename "$entry")" = node_modules ] && continue
    cp -R "$entry" "$to/" || return 1
  done
  ln -s "$from/node_modules" "$to/node_modules" || return 1
}

# rehearsal_build_bundle PACKAGE_DIR COPY_DIR EXPORT... — the abi-sync step of a
# rehearsal: copy the package, run each export script on the copy, and take the
# link to the installed dependencies away again, whether the exports passed or
# not. What stays is data. A run's folder is handed on to other machines, and
# they take plain files only (upload-check.mjs, plain-archive.mjs).
rehearsal_build_bundle() {
  local from="$1" to="$2" export rc=0
  shift 2
  rehearsal_copy_contracts_pkg "$from" "$to" || return 1
  for export in "$@"; do
    CONTRACTS_PKG_DIR="$to" bash "$export" || { rc=1; break; }
  done
  rm -f "$to/node_modules" || return 1
  return "$rc"
}

# forge — shadows the binary for the deploy scripts that source this file. In
# a rehearsal, a broadcasting `forge script` gets forge's unlocked sending with
# the deployer as the default sender; the script's own Signers calls choose
# each transaction's sender among the impersonated role addresses, and the
# fork refuses any other. A broadcasting script in a plan's hand step also gets
# its chain's gas price (vk_pin_hand_step), in a rehearsal and a real run
# alike.
#
# Every `forge script` runs with `--no-compile` (#5225 part 2), in a rehearsal
# and a real run: the output is built once, before the first step, and a step
# that would compile again is refused by forge, naming the sources, instead of
# deploying bytecode nobody rehearsed. A machine with no build runs
# `forge build --skip test` first. Every other forge call passes through
# unchanged.
forge() {
  local a broadcasting=0
  if [ "${1:-}" = script ]; then
    for a in "$@"; do [ "$a" = "--broadcast" ] && broadcasting=1; done
    set -- "$@" --no-compile
  fi
  if [ "$broadcasting" = 0 ]; then
    command forge "$@"
    return
  fi
  (
    vk_pin_hand_step || exit 1
    if [ "$REHEARSE" = 1 ]; then
      set -- "$@" --unlocked --sender "$DEPLOYER_ADDRESS"
    fi
    if [ -z "${DEPLOY_LEDGER_DIR:-}" ]; then
      command forge "$@"
      exit
    fi
    rehearsal_ledgered_forge "$@"
  )
}

# rehearsal_ledgered_forge ARGS... — one broadcast under the sending program's
# ledger (#5225 part 6, broadcast-ledger.mjs): a call a stopped run already
# made is not sent twice, and one it left half sent is finished from its
# journal. The runner (run-deploy.mjs) names the folder, live and in a
# rehearsal alike; a step run by hand has none, so nothing changes for it.
rehearsal_ledgered_forge() {
  local ledger answer key chain journals
  ledger="$_REHEARSAL_LIB_DIR/../broadcast-ledger.mjs"
  chain="${CHAIN_SLUG:-${VK_CHAIN:-}}"
  journals="${BROADCAST_ROOT:-${FOUNDRY_BROADCAST:-$_REHEARSAL_LIB_DIR/../../broadcast}}"
  answer=$(REHEARSE="$REHEARSE" node "$ledger" before --dir "$DEPLOY_LEDGER_DIR" --journals "$journals" \
    --cache "${FOUNDRY_CACHE_PATH:-$_REHEARSAL_LIB_DIR/../../cache}" ${chain:+--records "${RECORDS_ROOT:-$_REHEARSAL_LIB_DIR/../../deployments}/$chain"} -- "$@") || return 1
  key="${answer#* }"
  case "$answer" in
    "skip "*) return 0 ;;
    "run "*) ;;
    *) echo "Error: the broadcast ledger gave no answer; nothing was sent." >&2; return 1 ;;
  esac
  command forge "$@" || return
  node "$ledger" after --dir "$DEPLOY_LEDGER_DIR" --journals "$journals" --key "$key"
}
