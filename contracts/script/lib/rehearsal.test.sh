#!/usr/bin/env bash
# Cases for lib/rehearsal.sh (#3891, deploy rehearsal design §11-§13).
# Bash only: forge and cast are stubs on PATH that print their arguments, so
# no node, network or key is involved. Run: bash contracts/script/lib/rehearsal.test.sh
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LIB="$SCRIPT_DIR/lib/rehearsal.sh"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/bin" "$WORK/contracts/cache"
echo '{}' > "$WORK/contracts/cache/solidity-files-cache.json"

# Stubs. `cast code` answers with whatever $STUB_MARKER_CODE holds; every other
# call prints its arguments with any 0x-prefixed 64-hex key masked.
cat > "$WORK/bin/forge" <<'S'
#!/usr/bin/env bash
echo "forge $*"
S
cat > "$WORK/bin/cast" <<'S'
#!/usr/bin/env bash
case "$1" in
  code) echo "${STUB_MARKER_CODE:-0x}" ;;
  wallet) echo 0x1111111111111111111111111111111111111111 ;;
  *) echo "cast $*" ;;
esac
S
chmod +x "$WORK/bin/forge" "$WORK/bin/cast"
export PATH="$WORK/bin:$PATH"

# shellcheck source=rehearsal.sh
source "$SCRIPT_DIR/lib/rehearsal.sh"
fails=0
ok() { echo "ok    $1"; }
bad() { fails=$((fails + 1)); echo "FAIL  $1"; }
expect_true() { if eval "$2"; then ok "$1"; else bad "$1"; fi; }
expect_false() { if eval "$2"; then bad "$1"; else ok "$1"; fi; }

# ── loopback ──
for u in http://127.0.0.1:8545 http://localhost:8545/ http://[::1]:8545 https://127.0.0.1 http://127.0.0.1:18545/rpc; do
  expect_true "loopback: $u" "rehearsal_is_loopback_url '$u'"
done
for u in http://10.0.0.1:8545 https://base-sepolia.example/v2/key http://127.0.0.1@evil.example:80 \
  http://127.0.0.1.evil.example http://localhost:8545x ws://127.0.0.1:8545 http://127.0.0.2:8545 ''; do
  expect_false "not loopback: ${u:-<empty>}" "rehearsal_is_loopback_url '$u'"
done

# ── scratch root ──
expect_true "root under the rehearsal prefix" "rehearsal_root_ok deployments/.forge-test/rehearsal/run-1"
for r in deployments/base-sepolia deployments/.forge-test/e2e deployments/.forge-test/rehearsal/ \
  deployments/.forge-test/rehearsal/../../base-sepolia /tmp/x ''; do
  expect_false "root refused: ${r:-<empty>}" "rehearsal_root_ok '$r'"
done

# ── prescan ──
REHEARSE=0; rehearsal_prescan base-sepolia --phase contracts
expect_true "prescan: no flag, real run" '[ "$REHEARSE" = 0 ]'
rehearsal_prescan base-sepolia --phase contracts --rehearse
expect_true "prescan: --rehearse sets the mode" '[ "$REHEARSE" = 1 ]'
expect_true "the loader leaves keys out in a rehearsal" '[ "$(rehearsal_env_load_flags)" = --drop-key-vars ]'
REHEARSE=0
expect_true "the loader loads everything in a real run" '[ -z "$(rehearsal_env_load_flags)" ]'

# ── real run: forge and cast pass through ──
out=$(forge script script/X.s.sol --rpc-url http://x --broadcast)
expect_true "real run: forge script only gets --no-compile" '[ "$out" = "forge script script/X.s.sol --rpc-url http://x --broadcast --no-compile" ]'
expect_true "real run: a simulation gets --no-compile too" '[ "$(forge script X)" = "forge script X --no-compile" ]'
expect_true "other forge commands are unchanged" '[ "$(forge build --skip test)" = "forge build --skip test" ]'
ADMIN_PRIVATE_KEY=0xabc out=$(ADMIN_PRIVATE_KEY=0xabc vk_cast_send ADMIN 0xdiamond "f()")
expect_true "real run: cast send signs with the role's key" '[[ "$out" == "cast send --private-key 0xabc 0xdiamond f()" ]]'
out=$(ADMIN_PRIVATE_KEY=0xabc ADMIN_ADDRESS=0x2222222222222222222222222222222222222222 vk_cast_send ADMIN 0xd "f()" 2>&1)
expect_true "real run: a key for another address is refused" '[[ "$out" == *"is not the address of ADMIN_PRIVATE_KEY"* && "$out" != *0xabc* ]]'
out=$(cast() { [ "$1" = send ] || { command cast "$@"; return; }; echo receipt; echo "error sending request for url (https://node.example/v2/KEY)" >&2; return 3; }
  ADMIN_PRIVATE_KEY=0xabc vk_cast_send ADMIN 0xd "f()" 2>"$WORK/send.err"; echo "rc $?")
expect_true "real run: a failed send keeps its result and never shows the node's address" '[ "$out" = "$(printf "receipt\nrc 3")" ] && [ "$(cat "$WORK/send.err")" = "error sending request for url (<url>)" ]'
STUB_MARKER_CODE=$REHEARSAL_MARKER_CODE
export STUB_MARKER_CODE
expect_false "real run: a marker node is refused" "rehearsal_refuse_marker_node http://127.0.0.1:8545 2>/dev/null"
STUB_MARKER_CODE=0x
expect_true "real run: a node without the marker is accepted" "rehearsal_refuse_marker_node http://127.0.0.1:8545"

# ── the chain's gas price ──
# The stubs show the two variables forge and cast read. Each case runs in its
# own subshell with both unset.
cat > "$WORK/bin/gas" <<'S'
#!/usr/bin/env bash
echo "${ETH_GAS_PRICE:-none}/${ETH_PRIORITY_GAS_PRICE:-none}"
S
chmod +x "$WORK/bin/gas"
unset ETH_GAS_PRICE ETH_PRIORITY_GAS_PRICE VK_CHAIN
pinned() { ( vk_pin_gas_price "$1" 2>/dev/null && gas ); }
expect_true "gas: BNB testnet pins 1 gwei for the price and the tip" '[ "$(pinned bnb-testnet)" = 1000000000/1000000000 ]'
expect_true "gas: another chain keeps the node's own estimate" '[ "$(pinned base-sepolia)" = none/none ]'
expect_true "gas: the chain's own variables set the pin" '[ "$(ARB_SEPOLIA_GAS_PRICE_WEI=9 ARB_SEPOLIA_PRIORITY_GAS_PRICE_WEI=4 pinned arb-sepolia)" = 9/4 ]'
expect_true "gas: a price already in the environment wins" '[ "$(ETH_GAS_PRICE=7 pinned bnb-testnet)" = 7/7 ]'
expect_false "gas: a tip above the price is refused" '( ETH_GAS_PRICE=7 ETH_PRIORITY_GAS_PRICE=8 vk_pin_gas_price bnb-testnet ) 2>/dev/null'
mkdir -p "$WORK/gasbin"
for t in forge cast; do printf '#!/usr/bin/env bash\n[ "$1" = wallet ] && echo 0x1111111111111111111111111111111111111111 || gas\n' > "$WORK/gasbin/$t"; done
chmod +x "$WORK/gasbin/forge" "$WORK/gasbin/cast"
hand() { ( PATH="$WORK/gasbin:$PATH"; hash -r; VK_CHAIN="$1"; shift; "$@" 2>/dev/null ); }
expect_true "gas: a hand step's send is pinned by its chain" '[ "$(ADMIN_PRIVATE_KEY=0xabc hand bnb-testnet vk_cast_send ADMIN 0xd "f()")" = 1000000000/1000000000 ]'
expect_true "gas: a hand step's broadcast is pinned by its chain" '[ "$(hand bnb-testnet forge script X --broadcast)" = 1000000000/1000000000 ]'
expect_true "gas: a hand step's simulation is not pinned" '[ "$(hand bnb-testnet forge script X)" = none/none ]'
two_chains() { VK_CHAIN=bnb-testnet; forge script X --broadcast; VK_CHAIN=base-sepolia; forge script X --broadcast; }
expect_true "gas: one step's pin does not reach the next chain" '[ "$(hand - two_chains | paste -sd,)" = 1000000000/1000000000,none/none ]'
expect_true "gas: a chain named in the caller's environment is dropped when the file is loaded" '[ -z "$(VK_CHAIN=bnb-testnet bash -c "source \"$SCRIPT_DIR/lib/rehearsal.sh\"; echo \"\${VK_CHAIN:-}\"")" ]'
expect_true "gas: deploy-testnet.sh pins through the one rule" 'grep -q "^vk_pin_gas_price " "$SCRIPT_DIR/deploy-testnet.sh" && ! grep -q "export ETH_GAS_PRICE" "$SCRIPT_DIR/deploy-testnet.sh"'

# ── entering the mode ──
enter() {
  ( REHEARSE=1; cd "$WORK"; rehearsal_enter "$1" "$WORK/contracts" "$WORK/.env" >/dev/null 2>&1 && echo entered )
}
printf 'DEPLOYER_PRIVATE_KEY=0xsecret\nexport OTHER_PRIVATE_KEY=0xsecret\nRPC=x\n' > "$WORK/.env"
export DEPLOYER_ADDRESS=0x3333333333333333333333333333333333333333 ADMIN_ADDRESS=0x4444444444444444444444444444444444444444
export VAIPAKAM_REHEARSAL_ROOT=deployments/.forge-test/rehearsal/t1
STUB_MARKER_CODE=0x
expect_true "test 1: a loopback node without the marker is refused" '[ -z "$(enter http://127.0.0.1:8545)" ]'
STUB_MARKER_CODE=$REHEARSAL_MARKER_CODE
expect_true "test 1: a marker but a non-loopback URL is refused" '[ -z "$(enter https://rpc.example/v2/k)" ]'
expect_true "loopback + marker + scratch root enters" '[ "$(enter http://127.0.0.1:8545)" = entered ]'
VAIPAKAM_REHEARSAL_ROOT=deployments/base-sepolia
expect_true "a root outside the scratch is refused" '[ -z "$(enter http://127.0.0.1:8545)" ]'
VAIPAKAM_REHEARSAL_ROOT=deployments/.forge-test/rehearsal/t1
expect_true "no DEPLOYER_ADDRESS is refused" '[ -z "$(DEPLOYER_ADDRESS= enter http://127.0.0.1:8545)" ]'

# Inside the mode: keys pinned, roots moved, forge and cast unlocked.
REHEARSE=1
DEPLOYER_PRIVATE_KEY=0xsecret
rehearsal_enter http://127.0.0.1:8545 "$WORK/contracts" "$WORK/.env" >/dev/null
expect_true "every key variable is pinned to zero" '[ "$DEPLOYER_PRIVATE_KEY" = 0 ] && [ "$OTHER_PRIVATE_KEY" = 0 ]'
expect_true "the flag is exported" '[ "$VAIPAKAM_REHEARSAL" = 1 ]'
expect_true "forge never reads a cached view of the real chain" '[ "$FOUNDRY_NO_STORAGE_CACHING" = true ]'
expect_true "records go to the scratch root" '[ "$RECORDS_ROOT" = "$WORK/contracts/deployments/.forge-test/rehearsal/t1" ]'
expect_true "forge broadcast and cache go to scratch" '[[ "$FOUNDRY_BROADCAST" == "$RECORDS_ROOT"/* && "$FOUNDRY_CACHE_PATH" == "$RECORDS_ROOT"/* ]]'
expect_true "the scratch cache is seeded from the real index" '[ -f "$FOUNDRY_CACHE_PATH/solidity-files-cache.json" ]'
out=$(forge script script/X.s.sol --rpc-url http://x --broadcast)
expect_true "rehearsal: a broadcasting script is unlocked as the deployer" '[ "$out" = "forge script script/X.s.sol --rpc-url http://x --broadcast --no-compile --unlocked --sender $DEPLOYER_ADDRESS" ]'
out=$(forge script script/X.s.sol --sig "preflight()")
expect_true "rehearsal: a simulation only gets --no-compile" '[ "$out" = "forge script script/X.s.sol --sig preflight() --no-compile" ]'
out=$(vk_cast_send ADMIN 0xd "f()")
expect_true "rehearsal: cast send goes from the impersonated address, no key" '[ "$out" = "cast send --unlocked --from $ADMIN_ADDRESS 0xd f()" ]'
# shellcheck source=retired-deployment.sh
source "$SCRIPT_DIR/lib/retired-deployment.sh"
out=$(seed_retired_deployments_now "$WORK/no-repo")
expect_true "rehearsal: the real indexer database is never seeded" '[[ "$out" == *"not seeded"* ]]'

# The abi-sync step's copy of packages/contracts: its scripts import installed
# packages, so an import from the copy must resolve as it does in the package.
P="$WORK/pkg"
mkdir -p "$P/src" "$P/scripts" "$P/errors" "$P/node_modules/dep"
echo '{}' > "$P/errors/meanings.json"
echo '{}' > "$P/package.json"
echo 'export const x = 1;' > "$P/node_modules/dep/index.mjs"
echo '{"name":"dep","exports":"./index.mjs"}' > "$P/node_modules/dep/package.json"
echo "import { x } from 'dep'; console.log(x);" > "$P/scripts/a.mjs"
COPY="$WORK/run/.bundle/contracts-pkg"
mkdir -p "$COPY/src"; echo stale > "$COPY/src/old.json"
rehearsal_copy_contracts_pkg "$P" "$COPY"
expect_true "the package copy's scripts find the installed packages" '[ "$(node "$COPY/scripts/a.mjs")" = 1 ]'
expect_true "every folder of the package is copied" '[ -f "$COPY/errors/meanings.json" ] && [ -f "$COPY/package.json" ]'
expect_true "the package copy starts clean" '[ ! -e "$COPY/src/old.json" ]'
rehearsal_copy_contracts_pkg "$P" "$COPY"
expect_true "a second copy leaves the package's own dependencies in place" '[ -f "$P/node_modules/dep/index.mjs" ]'
# The whole step: every export gets the copy, and no link is left in a folder
# that other machines are handed, after a failed export either.
echo 'node "$CONTRACTS_PKG_DIR/scripts/a.mjs" > "$CONTRACTS_PKG_DIR/src/made"' > "$WORK/export-ok.sh"
echo 'exit 7' > "$WORK/export-bad.sh"
expect_true "the bundle step runs its exports on the copy" 'rehearsal_build_bundle "$P" "$COPY" "$WORK/export-ok.sh" && [ "$(cat "$COPY/src/made")" = 1 ]'
expect_true "the bundle step leaves no link behind" '[ -z "$(find "$COPY" -type l)" ] && [ -f "$P/node_modules/dep/index.mjs" ]'
expect_false "a failed export fails the bundle step, and what follows it does not run" 'rehearsal_build_bundle "$P" "$COPY" "$WORK/export-bad.sh" "$WORK/export-ok.sh"'
expect_true "nor does a failed one leave a link" '[ -z "$(find "$COPY" -type l)" ] && [ ! -e "$COPY/src/made" ]'
rm -rf "$P/node_modules"
expect_false "a package without installed dependencies is refused" 'rehearsal_copy_contracts_pkg "$P" "$COPY" 2>/dev/null'
for s in deploy-testnet.sh deploy-mainnet.sh; do
  expect_true "$s builds the bundle through the one helper" 'grep -q "rehearsal_build_bundle \"" "$SCRIPT_DIR/$s" && ! grep -q "rehearsal_copy_contracts_pkg" "$SCRIPT_DIR/$s"'
done

# The deployments export on a rehearsal's own records, exactly as the driver
# lays them out: the per-chain folders in the scratch root and nothing beside
# them. The reviewed files it checks against come from the repository.
CONTRACTS="$(cd "$SCRIPT_DIR/.." && pwd)"
XROOT="deployments/.forge-test/rehearsal/export-test-$$"
trap 'rm -rf "$WORK" "$CONTRACTS/deployments/.forge-test/rehearsal/export-test-$$"' EXIT
mkdir -p "$CONTRACTS/$XROOT/.bundle/contracts-pkg/src"
for d in "$CONTRACTS"/deployments/*/; do cp -R "$d" "$CONTRACTS/$XROOT/"; done
if VAIPAKAM_REHEARSAL=1 VAIPAKAM_REHEARSAL_ROOT="$XROOT" CONTRACTS_PKG_DIR="$CONTRACTS/$XROOT/.bundle/contracts-pkg" \
  bash "$SCRIPT_DIR/exportFrontendDeployments.sh" > "$WORK/export.log" 2>&1; then
  ok "a rehearsal's records export"
else
  bad "a rehearsal's records export"; tail -5 "$WORK/export.log"
fi
expect_true "the rehearsal's bundle names the active chains only" '[ "$(python3 -c "import json,sys;print(sorted(map(int,json.load(open(sys.argv[1])))))" "$CONTRACTS/$XROOT/.bundle/contracts-pkg/src/deployments.json")" = "$(python3 -c "import json,sys;print(sorted(map(int,json.load(open(sys.argv[1])))))" "$CONTRACTS/../packages/contracts/src/deployments.json")" ]'

# ── no forge script goes around the wrapper ──
# `forge script` reaches the binary only through forge() in lib/rehearsal.sh,
# which adds --no-compile. A bare word `forge` in a shell that sourced that file
# is the function; `command forge`, a path or variable holding the binary, or a
# program that starts it itself (env, xargs, nice, bash -c) is not. The files:
# the deploy scripts, the driver, the staged runner, and every library.
# around FILE... — each line that starts `forge script` or `forge create` some
# other way than as a plain command, as file:line:text.
around() {
  awk '
    /^[[:space:]]*#/ { next }
    {
      line = $0
      # Text the script prints or searches for, not runs.
      if (line ~ /^[[:space:]]*(echo|printf|warn|log|bad|ok|expect_[a-z]+) /) next
      if (line ~ /forge"?[[:space:]]+create([[:space:]]|$)/ ||
          line ~ /(command|env|xargs|nice|ionice|exec|time|timeout[[:space:]]+[^[:space:]]+)[[:space:]]+([^;|&]*[[:space:]])?"?forge"?[[:space:]]+script/ ||
          line ~ /(FORGE\}?|FORGE_BIN\}?|\/forge|[A-Z]+\[@\]\}"[[:space:]]+forge)"?[[:space:]]+script/)
        print FILENAME ":" FNR ":" line
    }' "$@"
}
printf '%s\n' 'command forge script X' '"$RH_FORGE" script X' '/usr/bin/forge script X' 'env A=1 forge script X' \
  '"${NICE[@]}" forge script X' 'forge create X' 'A=1 forge script X' '# command forge script X' 'forge build' > "$WORK/around.sh"
expect_true "the bypass search finds each way around, and only those" '[ "$(around "$WORK/around.sh" | cut -d: -f2 | paste -sd,)" = 1,2,3,4,5,6 ]'
scanned=("$SCRIPT_DIR/deploy-testnet.sh" "$SCRIPT_DIR/deploy-mainnet.sh" "$SCRIPT_DIR/rehearse.sh" "$SCRIPT_DIR/positive-flows/run-staged.sh")
for f in "$SCRIPT_DIR"/lib/*.sh; do [[ "$f" == *.test.sh ]] || scanned+=("$f"); done
expect_true "no deploy or rehearsal script starts forge script around the wrapper" '[ -z "$(around "${scanned[@]}" | tee /dev/stderr)" ]'
for f in deploy-testnet.sh deploy-mainnet.sh positive-flows/run-staged.sh lib/rehearsal-forks.sh; do
  expect_true "$f reads the wrapper" 'grep -qE "^ *source .*rehearsal\.sh\"?$" "$SCRIPT_DIR/$f"'
done

echo
if [ "$fails" -gt 0 ]; then echo "$fails rehearsal case(s) failed." >&2; exit 1; fi
echo "All rehearsal cases pass."
