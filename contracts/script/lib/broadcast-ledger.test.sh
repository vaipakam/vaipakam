#!/usr/bin/env bash
# A broadcast that is killed in the middle and gone on with, against a real
# node with the real forge (#5225 part 6, broadcast-ledger.mjs). The rules
# themselves are tested without a node in
# packages/contracts/scripts/broadcast-ledger.test.mjs.
# Run: bash contracts/script/lib/broadcast-ledger.test.sh
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="$(mktemp -d)"
PORT="${LEDGER_TEST_PORT:-18631}"
URL="http://127.0.0.1:$PORT"
node_pid=""
cleanup() { [ -n "$node_pid" ] && kill "$node_pid" 2>/dev/null; rm -rf "$WORK"; }
trap cleanup EXIT
fails=0
check() { if eval "$2"; then echo "ok    $1"; else fails=$((fails + 1)); echo "FAIL  $1"; fi; }

# The local node's own published test keys: nothing here is a secret.
export DEPLOYER_PRIVATE_KEY=0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80
export ADMIN_PRIVATE_KEY=0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d
DEPLOYER=0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266
ADMIN=0x70997970C51812dc3A010C7d01b50e0d17dc79C8

mkdir -p "$WORK/project/script" "$WORK/records/testchain" "$WORK/ledger"
cd "$WORK/project" || exit 1
printf '[profile.default]\nsrc = "src"\nout = "out"\nsolc = "0.8.29"\n' > foundry.toml
cat > script/Count.s.sol <<'SOL'
// SPDX-License-Identifier: MIT
pragma solidity ^0.8.29;

interface Vm {
    function startBroadcast(uint256 key) external;
    function stopBroadcast() external;
    function envUint(string calldata name) external returns (uint256);
}

contract Counter {
    uint256 public count;
    address public last;

    function add() external {
        count += 1;
        last = msg.sender;
    }
}

contract Count {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function run() external {
        uint256 deployer = vm.envUint("DEPLOYER_PRIVATE_KEY");
        vm.startBroadcast(deployer);
        Counter c = new Counter();
        c.add();
        c.add();
        vm.stopBroadcast();
        vm.startBroadcast(vm.envUint("ADMIN_PRIVATE_KEY"));
        c.add();
        vm.stopBroadcast();
        vm.startBroadcast(deployer);
        c.add();
        new Counter();
        vm.stopBroadcast();
    }
}
SOL
command forge build >/dev/null || { echo "FAIL  the test project does not build"; exit 1; }

anvil --port "$PORT" --chain-id 84532 --block-time 1 --silent &
node_pid=$!
for _ in $(seq 50); do cast chain-id --rpc-url "$URL" >/dev/null 2>&1 && break; sleep 0.1; done

REHEARSE=0
# shellcheck source=rehearsal.sh
source "$HERE/rehearsal.sh"
RECORDS_ROOT="$WORK/records" BROADCAST_ROOT="$WORK/project/broadcast" CHAIN_SLUG=testchain
export FOUNDRY_CACHE_PATH="$WORK/project/cache"
export DEPLOY_LEDGER_DIR="$WORK/ledger"
echo before > "$RECORDS_ROOT/testchain/addresses.json"
line() { rm -f "$DEPLOY_LEDGER_DIR/seen.json"; forge script script/Count.s.sol:Count --rpc-url "$URL" --broadcast --slow; }
nonces() { echo "$(cast nonce "$DEPLOYER" --rpc-url "$URL")/$(cast nonce "$ADMIN" --rpc-url "$URL")"; }
JOURNAL="$BROADCAST_ROOT/Count.s.sol/84532/run-latest.json"

# ── killed in the middle ──
setsid bash -c "$(declare -f forge rehearsal_ledgered_forge vk_pin_hand_step line)
  _REHEARSAL_LIB_DIR='$HERE' REHEARSE=0 RECORDS_ROOT='$RECORDS_ROOT' BROADCAST_ROOT='$BROADCAST_ROOT' CHAIN_SLUG=testchain URL='$URL'; line" >"$WORK/first.log" 2>&1 &
first=$!
for _ in $(seq 200); do [ "$(nonces)" = 2/0 ] && break; sleep 0.1; done
kill -9 -- "-$first" 2>/dev/null
wait "$first" 2>/dev/null
sleep 2.5
cut_at=$(nonces)
check "the run is stopped in the middle ($cut_at of 5/1)" '[ "$cut_at" != 5/1 ] && [ "$cut_at" != 0/0 ]'
check "the call is recorded as begun" 'grep -q "\"state\":\"begun\"" "$WORK"/ledger/Count-*-1.json'

# ── going on ──
out=$(line 2>&1); rc=$?
check "going on finishes it (rc $rc)" '[ "$rc" = 0 ]'
[ "$rc" = 0 ] || echo "$out"
check "every transaction is there once: $(nonces)" '[ "$(nonces)" = 5/1 ]'
counter=$(jq -r '.transactions[0].contractAddress' "$JOURNAL")
check "the calls counted once each" '[ "$(cast call "$counter" "count()(uint256)" --rpc-url "$URL")" = 4 ]'
check "the journal holds a successful receipt for each" '[ "$(jq "[.receipts[] | select(.status == \"0x1\")] | length" "$JOURNAL")" = 6 ]'
check "no key and no address of the node in the output" '[[ "$out" != *"$URL"* && "$out" != *"$DEPLOYER_PRIVATE_KEY"* ]]'

# ── a finished call is not sent again ──
out=$(line 2>&1); rc=$?
check "a finished call is skipped" '[ "$rc" = 0 ] && [ "$(nonces)" = 5/1 ] && [[ "$out" == *"not sent again"* ]]'

# ── the same call a second time in one line is a new call ──
forge script script/Count.s.sol:Count --rpc-url "$URL" --broadcast --slow >/dev/null 2>&1
check "the same arguments again in one run are sent: $(nonces)" '[ "$(nonces)" = 10/2 ]'

# ── begun, but nothing sent: records go back and it runs ──
rm -rf "$DEPLOY_LEDGER_DIR"/*
( command() { return 1; }; line ) >/dev/null 2>&1
echo half-written > "$RECORDS_ROOT/testchain/addresses.json"
line >/dev/null 2>&1; rc=$?
check "a call that sent nothing runs again" '[ "$rc" = 0 ] && [ "$(nonces)" = 15/3 ]'
check "after the chain's records are put back" '[ "$(cat "$RECORDS_ROOT/testchain/addresses.json")" = before ]'

# ── a wallet that was used in between is refused ──
rm -rf "$DEPLOY_LEDGER_DIR"/*
( command() { return 1; }; line ) >/dev/null 2>&1
cast send --private-key "$ADMIN_PRIVATE_KEY" --rpc-url "$URL" "$DEPLOYER" --value 1 >/dev/null 2>&1
out=$(line 2>&1); rc=$?
check "a wallet used in between stops it" '[ "$rc" != 0 ] && [[ "$out" == *"has sent something since"* ]] && [ "$(nonces)" = 15/4 ]'

# ── a single send from the shell, repeated ──
rm -rf "$DEPLOY_LEDGER_DIR"/*
n=$(cast nonce "$ADMIN" --rpc-url "$URL")
add() { rm -f "$DEPLOY_LEDGER_DIR/seen.json"; ADMIN_ADDRESS=$ADMIN vk_cast_send ADMIN "$counter" 'add()' --rpc-url "$URL"; }
out=$(add 2>&1); rc=$?
check "a single send goes through (rc $rc)" '[ "$rc" = 0 ] && [ "$(cast nonce "$ADMIN" --rpc-url "$URL")" = $((n + 1)) ] && [ "$(cast call "$counter" "count()(uint256)" --rpc-url "$URL")" = 5 ]'
[ "$rc" = 0 ] || echo "$out"
sed -i 's/"state":"done"/"state":"begun"/' "$DEPLOY_LEDGER_DIR"/send-*.json
out=$(add 2>&1); rc=$?
check "stopped after sending, it is found and not sent again" '[ "$rc" = 0 ] && [[ "$out" == *"not sent again"* ]] && [ "$(cast call "$counter" "count()(uint256)" --rpc-url "$URL")" = 5 ]'
check "no key and no address of the node in its output" '[[ "$out" != *"$URL"* && "$out" != *"$ADMIN_PRIVATE_KEY"* ]]'
REHEARSE=1 node "$HERE/../broadcast-ledger.mjs" send --dir "$DEPLOY_LEDGER_DIR" --from "$DEPLOYER" -- "$counter" 'add()' --rpc-url "$URL" >/dev/null 2>&1
check "a rehearsal sends from the wallet the node holds" '[ "$(cast call "$counter" "count()(uint256)" --rpc-url "$URL")" = 6 ]'

echo
[ "$fails" = 0 ] && echo "all passed" || { echo "$fails failed"; exit 1; }
