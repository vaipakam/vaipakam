#!/usr/bin/env bash
# rehearse.test.sh — the deploy rehearsal driver's plan and stages, with stub
# commands (#3891, deploy rehearsal design §20 tests 6 and 11). No node, no
# network, no key: forge, the pre-deploy check, the layout guard and the deploy
# script are stubs, and the forks are fake URLs (RH_SKIP_FORKS=1).
# Run (from anywhere): bash contracts/script/rehearse.test.sh
set -uo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONTRACTS_DIR="$(cd "$HERE/.." && pwd)"
WORK="$(mktemp -d)"
RUNS=()
PROBE="$CONTRACTS_DIR/deployments/base-sepolia/.markers/rehearse-test-probe-$$"
cleanup() {
  rm -rf "$WORK" "$PROBE" "$CONTRACTS_DIR/script/rehearse-test-probe-$$"
  local r
  for r in "${RUNS[@]+"${RUNS[@]}"}"; do rm -rf "$CONTRACTS_DIR/deployments/.forge-test/rehearsal/$r"; done
}
trap cleanup EXIT

mkdir -p "$WORK/bin"
cat > "$WORK/bin/stub-ok" <<'S'
#!/usr/bin/env bash
exit 0
S
# The deploy-script stub records its arguments and the rehearsal env it saw,
# writes a record inside the scratch folder, and obeys STUB_* switches.
cat > "$WORK/deploy" <<'S'
#!/usr/bin/env bash
echo "ARGS $*"
echo "ROOT $VAIPAKAM_REHEARSAL_ROOT"
echo "RPC $VAIPAKAM_REHEARSAL_RPC_URL"
echo "KEY ${DEPLOYER_PRIVATE_KEY:-unset}"
mkdir -p "contracts/$VAIPAKAM_REHEARSAL_ROOT/$1"
echo "{}" > "contracts/$VAIPAKAM_REHEARSAL_ROOT/$1/$3.json"
[ -n "${STUB_FAIL_PHASE:-}" ] && [ "$3" = "$STUB_FAIL_PHASE" ] && { echo "phase failed"; exit 7; }
# abi-sync builds the run's bundle in the scratch folder, as the real phase does.
if [ "$3" = abi-sync ] && [ -z "${STUB_NO_BUNDLE:-}" ]; then
  mkdir -p "contracts/$VAIPAKAM_REHEARSAL_ROOT/.bundle/contracts-pkg/src"
  echo "{}" > "contracts/$VAIPAKAM_REHEARSAL_ROOT/.bundle/contracts-pkg/src/deployments.json"
fi
[ -n "${STUB_WRITE_OUTSIDE:-}" ] && echo x > "$STUB_WRITE_OUTSIDE"
exit 0
S
# The off-chain runners' stubs (#3894): each records the env it saw and writes
# the report the real runner writes; STUB_OFFCHAIN_FAIL=<chain>,
# STUB_D1_FAIL and STUB_PUBLISH_FAIL make one fail.
cat > "$WORK/bin/d1" <<'S'
#!/usr/bin/env bash
echo "D1 root=$VAIPAKAM_REHEARSAL_ROOT rehearsal=$VAIPAKAM_REHEARSAL"
[ -n "${STUB_D1_FAIL:-}" ] && { echo "migration 0099 failed"; exit 1; }
exit 0
S
cat > "$WORK/bin/offchain" <<'S'
#!/usr/bin/env bash
case "$VAIPAKAM_REHEARSAL_RPC_URL" in *:1) slug=base-sepolia ;; *:2) slug=arb-sepolia ;; *) slug=unknown ;; esac
echo "OFFCHAIN rpc=$VAIPAKAM_REHEARSAL_RPC_URL root=$VAIPAKAM_REHEARSAL_ROOT desired=$VAIPAKAM_REHEARSAL_DESIRED_STATE"
mkdir -p "$VAIPAKAM_REHEARSAL_ROOT/reports"
passed=true; [ "${STUB_OFFCHAIN_FAIL:-}" = "$slug" ] && passed=false
cat > "$VAIPAKAM_REHEARSAL_ROOT/reports/offchain-$slug.json" <<J
{"passed":$passed,"keeper":{"passes":[{"pass":"graceDefault","result":"ran","ms":1},
 {"pass":"assetRankings","result":"not-rehearsed","ms":1,"services":["api.coingecko.com"],"detail":null},
 {"pass":"priceCheckpoint","result":"$([ "$passed" = true ] && echo ran || echo failed)","ms":1,"detail":"reverted"}]},
 "failures":[],"forkChanges":{"blocksMined":3,"botKeys":{"funded":[{"address":"0x1","wei":"1"}],"roleGrants":[{"role":"KEEPER_ROLE"}]}}}
J
[ "$passed" = true ] || exit 1
exit 0
S
cat > "$WORK/bin/publish" <<'S'
#!/usr/bin/env bash
mkdir -p "$VAIPAKAM_REHEARSAL_ROOT/reports"
ok=true; [ -n "${STUB_PUBLISH_FAIL:-}" ] && ok=false
echo "{\"results\":[{\"worker\":\"@vaipakam/keeper\",\"ok\":$ok,\"exit\":$([ $ok = true ] && echo 0 || echo 1)}],\"passed\":$ok}" \
  > "$VAIPAKAM_REHEARSAL_ROOT/reports/publish-dry.json"
[ "$ok" = true ]
S
# The smoke stage's stubs (#3896): cast answers the key, address, balance and
# block calls offline; the module runner records what it was handed and
# prints a test key, which the redactor must replace. STUB_SMOKE_FAIL=<module>
# and STUB_FUND_FAIL make one fail.
cat > "$WORK/bin/cast" <<'S'
#!/usr/bin/env bash
case "$1 $2" in
  "wallet new") printf '{"schema_version":1,"success":true,"data":[{"address":"0x0","private_key":"0x%064x"}]}\n' "$RANDOM$RANDOM$RANDOM" ;;
  "wallet address") k="${4#0x}"; echo "0x${k: -40}" ;;
  "block latest") echo 1700000000 ;;
  rpc*) echo "$*" >> "$STUB_CAST_LOG"
    case "$*" in *evm_snapshot*) echo '"0x7"' ;; *evm_revert*) echo "${STUB_REVERT:-true}" ;; esac
    [ -z "${STUB_FUND_FAIL:-}" ] ;;
  *) exit 3 ;;
esac
S
cat > "$WORK/bin/smoke" <<'S'
#!/usr/bin/env bash
echo "SMOKE url=$1 module=$2 clock=$STAGED_CLOCK_CMD urls=$RH_CLOCK_URLS root=$VAIPAKAM_REHEARSAL_ROOT"
echo "LENDER KEY $SMOKE_LENDER_PRIVATE_KEY"
echo "smoke $2" >> "$STUB_CAST_LOG"
[ "${STUB_SMOKE_FAIL:-}" = "$2" ] && { echo "stage reverted"; exit 1; }
[ "${STUB_SMOKE_SILENT:-}" = "$2" ] && exit 0
if [ "${STUB_SMOKE_SKIP:-}" = "$2" ]; then
  # A staged run prints a skip in the stage that met it and again at the end.
  echo "  [PF-250] SKIP not set here | nothing to check"; echo "  [PF-250] SKIP not set here | nothing to check"
  echo "  === $2 (staged): 2 passed, 1 skipped ==="
else
  echo "  === $2 (staged): 3 passed, 0 skipped ==="
fi
exit 0
S
cat > "$WORK/bin/scenarios" <<'S'
#!/usr/bin/env bash
echo "SCENARIOS url=$FORK_RPC_URL chain=$FORK_CHAIN_SLUG root=$VAIPAKAM_REHEARSAL_ROOT"
echo "scenarios $FORK_CHAIN_SLUG" >> "$STUB_CAST_LOG"
[ -z "${STUB_SCENARIOS_FAIL:-}" ]
S
mkdir -p "$WORK/flows"
echo 'contract FlowsA is PositiveFlowsStaged {}' > "$WORK/flows/FlowsA.s.sol"
echo 'contract FlowsB is PositiveFlowsStaged {}' > "$WORK/flows/FlowsB.s.sol"
echo 'contract NotStaged {}' > "$WORK/flows/NotStaged.s.sol"
chmod +x "$WORK/bin/stub-ok" "$WORK/deploy" "$WORK/bin/d1" "$WORK/bin/offchain" "$WORK/bin/publish" "$WORK/bin/cast" "$WORK/bin/smoke" "$WORK/bin/scenarios"
printf 'DEPLOYER_ADDRESS=0x3333333333333333333333333333333333333333\nADMIN_ADDRESS=0x4444444444444444444444444444444444444444\nCCIP_ROUTER_BASE_SEPOLIA="0x00000000000000000000000000000000000000a0" # the router\n' > "$WORK/settings.env"
printf 'DEPLOYER_PRIVATE_KEY=0xnotloaded\nBASE_SEPOLIA_RPC_URL=https://p.example/v2/SECRETKEY\n' > "$WORK/.env"

fails=0
ok() { echo "ok    $1"; }
bad() { fails=$((fails + 1)); echo "FAIL  $1"; }

# drive NAME PLAN_TEXT [ENV...] — runs the driver; sets RC, OUT and RUNDIR.
# DRIVE_ARGS adds arguments to it.
DRIVE_ARGS=()
drive() {
  local name="$1" plan="$2"
  shift 2
  printf '%s\n' "$plan" > "$WORK/plan-$name"
  RUNS+=("t-$name-$$")
  RUNDIR="$CONTRACTS_DIR/deployments/.forge-test/rehearsal/t-$name-$$"
  driver "$@" -- --plan "$WORK/plan-$name" --run "t-$name-$$" "${DRIVE_ARGS[@]+"${DRIVE_ARGS[@]}"}"
}
# carry_on NAME [ENV...] -- [ARG...] — carries the saved run NAME on. The
# fake forks have no feeds to bring to the present; RH_SKIP_FEED_RESTAMP=0 asks.
carry_on() {
  local name="$1"
  shift
  RUNDIR="$CONTRACTS_DIR/deployments/.forge-test/rehearsal/t-$name-$$"
  local envs=()
  while [ "$1" != -- ]; do envs+=("$1"); shift; done
  shift
  driver RH_SKIP_FEED_RESTAMP=1 "${envs[@]+"${envs[@]}"}" -- --continue "t-$name-$$" "$@"
}
# driver [ENV...] -- ARG... — the driver with every outside command stubbed.
driver() {
  local envs=()
  while [ "$1" != -- ]; do envs+=("$1"); shift; done
  shift
  OUT=$(env "${envs[@]+"${envs[@]}"}" RH_SKIP_FORKS=1 RH_FAKE_FORKS="base-sepolia=http://127.0.0.1:1 arb-sepolia=http://127.0.0.1:2" \
    RH_FORGE="$WORK/bin/stub-ok" RH_PREDEPLOY="$WORK/bin/stub-ok" RH_LAYOUT_GUARD="$WORK/bin/stub-ok.mjs" \
    RH_BUILD_OUTPUT="$WORK/bin/build-output.mjs" RH_NODE=node RH_DEPLOY_SCRIPT="$WORK/deploy" RH_ENV_FILE="$WORK/.env" RH_SETTINGS_FILE="$WORK/settings.env" RH_READBACK="$WORK/bin/readback.mjs" RH_LIVE_CODE="$WORK/bin/live-code.mjs" \
    RH_CAST="$WORK/bin/cast" RH_SMOKE_RUN="$WORK/bin/smoke" RH_SCENARIOS_RUN="$WORK/bin/scenarios" RH_FLOWS_DIR="$WORK/flows" STUB_CAST_LOG="$WORK/cast.log" \
    RH_INDEXER_DB="${RH_INDEXER_DB:-$WORK/bin/d1}" RH_OFFCHAIN="${RH_OFFCHAIN:-$WORK/bin/offchain}" RH_PUBLISH_DRY="${RH_PUBLISH_DRY:-$WORK/bin/publish}" \
    bash "$HERE/rehearse.sh" "$@" 2>&1)
  RC=$?
}
echo 'process.exit(0)' > "$WORK/bin/stub-ok.mjs"
# The code at each address, read off a fork: live-code.test.mjs tests the real one.
cat > "$WORK/bin/live-code.mjs" <<'S'
import { writeFileSync } from 'node:fs';
writeFileSync(process.argv[process.argv.indexOf('--out') + 1], '{"kind":"vaipakam-rehearsed-code","chains":{}}\n');
console.log('stub');
S
# The build-output stub: this test builds nothing, so it answers for a build of
# one file. The real script is tested in build-output.test.mjs.
cat > "$WORK/bin/build-output.mjs" <<'S'
import { writeFileSync } from 'node:fs';
if (process.argv[2] === 'list') writeFileSync(process.argv[3], `${'a'.repeat(64)}  out/A.sol/A.json\n`);
console.log(JSON.stringify({ buildDigest: (process.env.STUB_BUILD ?? 'b').repeat(64), files: 1 }));
S
# The readback stub records its arguments and fails on STUB_READBACK_FAIL.
cat > "$WORK/bin/readback.mjs" <<'S'
console.log(`ARGS ${process.argv.slice(2).join(' ')}`);
if (process.env.STUB_READBACK_FAIL) {
  console.log('not met    base-sepolia  launch.paused  expected false | found true');
  console.log('\n  2 rows: 1 met or info, 1 not met or unreadable');
  process.exit(1);
}
console.log('\n  2 rows: 2 met or info, 0 not met or unreadable');
S
echo '{"network":"testnet"}' > "$WORK/desired.json"
DESIRED_LINE="# desired $WORK/desired.json sha256 $(sha256sum "$WORK/desired.json" | cut -d' ' -f1)"

GOOD="$DESIRED_LINE"'
chains base-sepolia arb-sepolia
step base-sepolia preflight
step base-sepolia contracts --confirm-i-have-multisig-ready
step arb-sepolia contracts --confirm-i-have-multisig-ready
step base-sepolia ccip-wire
step base-sepolia abi-sync'

drive good "$GOOD"
[ "$RC" -eq 0 ] && ok "a good plan passes" || { bad "a good plan failed (rc $RC)"; echo "$OUT" | tail -20; }
[ -f "$RUNDIR/verdict.json" ] && ok "a verdict is written" || bad "no verdict"
if node -e '
  const v = require(process.argv[1]);
  const ok = v.result === "pass" && /^[0-9a-f]{64}$/.test(v.treeDigest) && /^[0-9a-f]{64}$/.test(v.inputDigest)
    && v.buildDigest === "b".repeat(64)
    && /^[0-9a-f]{64}$/.test(v.planDigest) && /^[0-9a-f]{40}$/.test(v.commit) && v.chains.join() === "base-sepolia,arb-sepolia";
  process.exit(ok ? 0 : 1);' "$RUNDIR/verdict.json"; then
  ok "the verdict carries the commit, the four digests and the chain set"
else
  bad "the verdict is incomplete: $(cat "$RUNDIR/verdict.json" 2>/dev/null)"
fi
[ -s "$RUNDIR/build-files.txt" ] && ok "the run keeps the list of every built file" || bad "no list of built files"
log1="$RUNDIR/logs/002-base-sepolia-contracts.log"
grep -q "ARGS base-sepolia --phase contracts --confirm-i-have-multisig-ready --rehearse" "$log1" && ok "each step runs the deploy phase with --rehearse" || bad "step arguments: $(head -2 "$log1")"
grep -q "RPC http://127.0.0.1:1" "$log1" && ok "each step reaches its own chain's fork" || bad "wrong fork"
grep -q "KEY unset" "$log1" && ok "no key reaches a step" || bad "a key reached the step"
grep -q "ROOT deployments/.forge-test/rehearsal/t-good-$$" "$log1" && ok "each step gets the run's scratch root" || bad "wrong root"
[ -f "$RUNDIR/base-sepolia/contracts.json" ] && ok "a step writes inside the scratch folder" || bad "no scratch write"
if grep -rq SECRETKEY "$RUNDIR" 2>/dev/null; then bad "an RPC value reached the run folder"; else ok "no RPC value reaches the logs, report or verdict"; fi
d1=$(node -e 'console.log(require(process.argv[1]).planDigest)' "$RUNDIR/verdict.json")
rb="$RUNDIR/logs/readback.log"
grep -q "ARGS $WORK/desired.json --records deployments/.forge-test/rehearsal/t-good-$$ --json $RUNDIR/readback.json --env-file $WORK/settings.env --rpc base-sepolia=http://127.0.0.1:1 --rpc arb-sepolia=http://127.0.0.1:2" "$rb" \
  && ok "the readback reads the plan's desired file, the scratch records and every fork" || bad "readback arguments: $(head -1 "$rb" 2>/dev/null)"
grep -q "2 rows: 2 met or info" "$RUNDIR/report.md" && ok "the report carries the readback's summary" || bad "no readback summary in the report"

# The off-chain stage (#3896 wiring the #3894 runners).
grep -q "D1 root=deployments/.forge-test/rehearsal/t-good-$$ rehearsal=1" "$RUNDIR/logs/offchain-d1.log" \
  && ok "the off-chain stage builds the indexer's local database under the run's root" || bad "d1: $(head -1 "$RUNDIR/logs/offchain-d1.log" 2>/dev/null)"
grep -q "OFFCHAIN rpc=http://127.0.0.1:1 root=deployments/.forge-test/rehearsal/t-good-$$ desired=$WORK/desired.json" "$RUNDIR/logs/offchain-base-sepolia.log" \
  && grep -q "OFFCHAIN rpc=http://127.0.0.1:2 " "$RUNDIR/logs/offchain-arb-sepolia.log" \
  && ok "the off-chain runner runs once per fork, with the run's root and the desired file" || bad "offchain: $(cat "$RUNDIR"/logs/offchain-*-sepolia.log 2>/dev/null | head -2)"
grep -q "## Off-chain stage" "$RUNDIR/report.md" && grep -q "base-sepolia: passed. Keeper passes: 2 ran, 0 not armed, 1 not rehearsed, 0 failed" "$RUNDIR/report.md" \
  && ok "the report counts each chain's keeper passes" || bad "no off-chain section: $(grep -A3 'Off-chain' "$RUNDIR/report.md")"
grep -q "not rehearsed: assetRankings, which reaches api.coingecko.com" "$RUNDIR/report.md" \
  && ok "a pass that reaches an outside service is named as not rehearsed" || bad "not-rehearsed pass not named"
grep -q "changed on the fork: 1 bot key(s) made for the run and funded, 1 role grant(s), 3 block(s) mined" "$RUNDIR/report.md" \
  && ok "the report lists what the stage changed on the fork" || bad "fork changes not listed"
grep -q "Publish dry runs: 1 of 1 Worker(s) built, nothing published" "$RUNDIR/report.md" \
  && ok "the report carries the publish dry runs" || bad "publish dry runs not reported"
! grep -q "the run stopped before the off-chain stage" "$RUNDIR/report.md" \
  && ok "a run that reached the stage does not list it as not run" || bad "the stage is listed as not run"

# The smoke stage (#3896).
grep -q "SMOKE url=http://127.0.0.1:2 module=FlowsB clock=.*rehearsal-clock.sh urls=http://127.0.0.1:1 http://127.0.0.1:2 root=deployments/.forge-test/rehearsal/t-good-$$" "$RUNDIR/logs/smoke-arb-sepolia-FlowsB.log" \
  && ok "each flow module runs on each fork, with the all-forks clock" || bad "smoke: $(head -1 "$RUNDIR/logs/smoke-arb-sepolia-FlowsB.log" 2>/dev/null)"
[ ! -e "$RUNDIR/logs/smoke-base-sepolia-NotStaged.log" ] && ok "only the staged modules run" || bad "a module that is not staged ran"
if grep -q "LENDER KEY \${SMOKE_LENDER_PRIVATE_KEY}" "$RUNDIR/logs/smoke-base-sepolia-FlowsA.log" && ! grep -rqE "LENDER KEY 0x[0-9a-f]{64}" "$RUNDIR"; then
  ok "the actors' keys made for the run never reach a log"
else
  bad "an actor key reached a log: $(grep 'LENDER KEY' "$RUNDIR/logs/smoke-base-sepolia-FlowsA.log")"
fi
grep -q "| base-sepolia | FlowsA | passed |" "$RUNDIR/report.md" && grep -q "four test actors made for the run" "$RUNDIR/report.md" \
  && ok "the report lists each flow's result and what the stage changed" || bad "no smoke section in the report"
! grep -q "the run stopped before the smoke stage" "$RUNDIR/report.md" && ok "a run that reached the smoke stage does not list it as not run" || bad "smoke listed as not run"

[ ! -e "$RUNDIR/logs/fork-scenarios-base-sepolia.log" ] && ok "the fork scenarios run only when asked for" || bad "the fork scenarios ran unasked"

# The fork scenarios (RH_FORK_SCENARIOS=1): once per fork that has the
# fixtures, on the run's own records, before the flows; the fork is restored.
: > "$WORK/cast.log"
drive scenarios "$GOOD" RH_FORK_SCENARIOS=1 STUB_SCENARIOS_FAIL=1
grep -q "SCENARIOS url=http://127.0.0.1:1 chain=base-sepolia root=deployments/.forge-test/rehearsal/t-scenarios-$$" "$RUNDIR/logs/fork-scenarios-base-sepolia.log" \
  && grep -q "evm_revert 0x7" "$WORK/cast.log" && [ -f "$RUNDIR/logs/smoke-base-sepolia-FlowsA.log" ] \
  && ok "the fork scenarios drive the run's own records and the fork is restored for the flows" || bad "fork scenarios: $(cat "$RUNDIR/logs/fork-scenarios-base-sepolia.log" 2>&1 | head -1)"
[ "$RC" -eq 0 ] && grep -q "| base-sepolia | fork scenarios (does not decide the verdict) | \*\*not clean, read the log\*\* |" "$RUNDIR/report.md" \
  && ok "scenarios that were not clean are reported and do not decide the verdict" || bad "scenarios not clean: rc $RC"
[ "$(grep -E '^(scenarios|smoke) ' "$WORK/cast.log" | head -3 | paste -sd,)" = "scenarios base-sepolia,scenarios arb-sepolia,smoke FlowsA" ] \
  && ok "every fork's scenarios run before the first flow moves the clocks" || bad "order: $(grep -E '^(scenarios|smoke) ' "$WORK/cast.log" | paste -sd,)"
drive scenrevert "$GOOD" RH_FORK_SCENARIOS=1 STUB_REVERT=false
[ "$RC" -ne 0 ] && grep -q '"failedStage": "smoke (restoring base-sepolia' "$RUNDIR/verdict.json" \
  && ok "a fork that is not restored after the scenarios stops the run" || bad "an unrestored fork passed: rc $RC"

drive smokefail "$GOOD" STUB_SMOKE_FAIL=FlowsA
[ "$RC" -ne 0 ] && grep -q '"failedStage": "smoke (base-sepolia:FlowsA arb-sepolia:FlowsA)"' "$RUNDIR/verdict.json" \
  && [ -f "$RUNDIR/logs/smoke-arb-sepolia-FlowsB.log" ] \
  && ok "a failing flow fails the run, named by chain and module, after every flow ran" || bad "a failing flow: rc $RC $(grep failedStage "$RUNDIR/verdict.json")"
grep -q "| base-sepolia | FlowsA | \*\*failed\*\* |" "$RUNDIR/report.md" && ok "the report marks the failed flow" || bad "failed flow not marked"

drive smokeskip "$GOOD" STUB_SMOKE_SKIP=FlowsB
[ "$RC" -eq 0 ] && grep -qF "| base-sepolia | FlowsB | passed, **1 skipped**: [PF-250] not set here / nothing to check |" "$RUNDIR/report.md" \
  && grep -q "| base-sepolia | FlowsA | passed |" "$RUNDIR/report.md" \
  && ok "a skipped scenario is shown as skipped, with its reason" || bad "skips: rc $RC $(grep FlowsB "$RUNDIR/report.md")"

drive smokesilent "$GOOD" STUB_SMOKE_SILENT=FlowsB
[ "$RC" -ne 0 ] && grep -q "| base-sepolia | FlowsB | \*\*failed\*\* |" "$RUNDIR/report.md" \
  && ok "a module that prints no result line is not a pass" || bad "a silent module passed: rc $RC"

drive narrowed "$GOOD" RH_SMOKE_MODULES=FlowsA
[ "$RC" -ne 0 ] && grep -q "the smoke stage ran only the modules RH_SMOKE_MODULES named (FlowsA)" "$RUNDIR/report.md" \
  && [ ! -f "$RUNDIR/logs/smoke-base-sepolia-FlowsB.log" ] \
  && ok "a narrowed smoke run runs only its modules and is never green" || bad "a narrowed smoke run passed: rc $RC"

drive fundfail "$GOOD" STUB_FUND_FAIL=1
[ "$RC" -ne 0 ] && grep -q '"failedStage": "smoke (funding' "$RUNDIR/verdict.json" \
  && ok "an actor that cannot be funded stops the stage" || bad "a funding failure passed: rc $RC"

drive offfail "$GOOD" STUB_OFFCHAIN_FAIL=base-sepolia
[ "$RC" -ne 0 ] && grep -q '"failedStage": "offchain (base-sepolia)"' "$RUNDIR/verdict.json" \
  && ok "a failing keeper pass on one fork fails the run, named by chain" || bad "an off-chain failure passed: rc $RC $(grep failedStage "$RUNDIR/verdict.json")"
[ -f "$RUNDIR/logs/offchain-arb-sepolia.log" ] && grep -q "failed: priceCheckpoint: reverted" "$RUNDIR/report.md" \
  && ok "every fork runs after a failed one, and the failed pass is named" || bad "later forks skipped or the failure unnamed"

drive d1fail "$GOOD" STUB_D1_FAIL=1
[ "$RC" -ne 0 ] && grep -q '"failedStage": "offchain (the indexer.s local database)"' "$RUNDIR/verdict.json" \
  && [ ! -f "$RUNDIR/logs/offchain-base-sepolia.log" ] \
  && ok "a database that does not build stops the stage before any fork" || bad "a failed database build: rc $RC"

drive pubfail "$GOOD" STUB_PUBLISH_FAIL=1
[ "$RC" -ne 0 ] && grep -q '"failedStage": "offchain (publish dry runs)"' "$RUNDIR/verdict.json" \
  && ok "a publish dry run that fails fails the run" || bad "a failed dry run passed: rc $RC"

drive nobundle "$GOOD" STUB_NO_BUNDLE=1
[ "$RC" -ne 0 ] && grep -q "the plan built no deployments bundle" "$RUNDIR/report.md" \
  && ok "a plan that builds no bundle leaves the off-chain stage not covered, never green" || bad "no bundle passed: rc $RC"

drive rbfail "$GOOD" STUB_READBACK_FAIL=1
[ "$RC" -ne 0 ] && grep -q '"failedStage": "readback' "$RUNDIR/verdict.json" \
  && ok "a readback row not met fails the run" || bad "a failing readback passed: rc $RC"
echo "$OUT" | grep -q "launch.paused" && ok "the failing rows are shown" || bad "failing rows not shown"

drive nodesired $'chains base-sepolia\nstep base-sepolia preflight'
[ "$RC" -ne 0 ] && grep -q "the plan names no desired file" "$RUNDIR/verdict.json" "$RUNDIR/report.md" \
  && ok "a plan naming no desired file is not covered, never green" || bad "a plan without a desired file passed: rc $RC"

printf '%s\n' "$GOOD" > "$WORK/plan-moved"
echo '{"network":"testnet","changed":1}' > "$WORK/desired.json"
drive moved "$GOOD"
[ "$RC" -ne 0 ] && grep -q "changed since the plan was made" "$RUNDIR/verdict.json" \
  && ok "a desired file changed after the plan is refused" || bad "a changed desired file was read: rc $RC"
echo '{"network":"testnet"}' > "$WORK/desired.json"

drive fail "$GOOD" STUB_FAIL_PHASE=contracts
[ "$RC" -ne 0 ] && ok "a failing step fails the run" || bad "a failing step passed"
grep -q '"result": "fail"' "$RUNDIR/verdict.json" && ok "the verdict records the failure" || bad "no failing verdict"
grep -q "plan:4 base-sepolia contracts" "$RUNDIR/verdict.json" && ok "the failure names the plan line" || bad "failure not located: $(grep failedStage "$RUNDIR/verdict.json")"
[ ! -f "$RUNDIR/logs/004-arb-sepolia-contracts.log" ] && ok "no step runs after a failure" || bad "a later step ran"

made_markers=0
[ -d "$(dirname "$PROBE")" ] || { mkdir -p "$(dirname "$PROBE")"; made_markers=1; }
drive outside "$GOOD" STUB_WRITE_OUTSIDE="$PROBE"
[ "$RC" -ne 0 ] && ok "test 6: a write outside the scratch folder fails the run" || bad "a write outside the scratch passed"
echo "$OUT" | grep -q "added outside the scratch folder: contracts/deployments/base-sepolia/.markers/rehearse-test-probe" \
  && ok "the write is listed" || bad "the write was not listed"
rm -f "$PROBE"
[ "$made_markers" = 1 ] && rmdir "$(dirname "$PROBE")"

drive manual $'chains base-sepolia\nstep base-sepolia preflight\nmanual base-sepolia -- close the first reward day by hand'
[ "$RC" -ne 0 ] && ok "a manual step with no command fails the run" || bad "a manual step passed"
grep -q "not covered" "$RUNDIR/verdict.json" && ok "the verdict says the step is not covered" || bad "verdict: $(grep failedStage "$RUNDIR/verdict.json")"
grep -q "close the first reward day by hand" "$RUNDIR/report.md" && ok "the report lists the uncovered step" || bad "report misses the uncovered step"
[ -f "$RUNDIR/logs/001-base-sepolia-preflight.log" ] && ok "the steps before it still run" || bad "earlier steps did not run"

# The relay stub records each call; `report` prints a section, and
# STUB_RELAY_FAIL=<command> makes that command fail.
cat > "$WORK/bin/relay" <<'S'
#!/usr/bin/env bash
echo "RELAY $*"
[ "$1" = install ] && echo "ROUTER ${CCIP_ROUTER_BASE_SEPOLIA:-unset}"
[ "${STUB_RELAY_FAIL:-}" = "$1" ] && { echo "relay: $1 refused"; exit 1; }
[ "$1" = report ] && printf '## Cross-chain relay\n\nstub lanes\n'
exit 0
S
chmod +x "$WORK/bin/relay"
RELAY_PLAN="$DESIRED_LINE"$'\nchains base-sepolia arb-sepolia\nrelay base-sepolia arb-sepolia\nstep base-sepolia abi-sync'
drive relay "$RELAY_PLAN" RH_RELAY="$WORK/bin/relay"
[ "$RC" -eq 0 ] && grep -q "RELAY install --state $RUNDIR/relay base-sepolia=http://127.0.0.1:1@0 arb-sepolia=http://127.0.0.1:2@0" "$RUNDIR/logs/relay-install.log" \
  && ok "the relay is installed once across every fork before the steps" || { bad "relay install: rc $RC $(head -1 "$RUNDIR/logs/relay-install.log" 2>/dev/null)"; echo "$OUT" | tail -5; }
grep -qx "ROUTER 0x00000000000000000000000000000000000000a0" "$RUNDIR/logs/relay-install.log" \
  && ok "the relay reads each router as the deploy's env reader set it (quoted, trailing comment)" || bad "router seen by the relay: $(grep ROUTER "$RUNDIR/logs/relay-install.log")"
grep -q "RELAY deliver --state $RUNDIR/relay base-sepolia arb-sepolia" "$RUNDIR/logs/001-relay-base-sepolia-arb-sepolia.log" \
  && ok "a relay step delivers from the saved relay" || bad "relay deliver: $(head -1 "$RUNDIR/logs/001-relay-base-sepolia-arb-sepolia.log" 2>/dev/null)"
grep -q "## Cross-chain relay" "$RUNDIR/report.md" && ! grep -q "the plan has no relay step" "$RUNDIR/report.md" \
  && ok "the report carries the relay's section" || bad "no relay section in the report"

drive relayinstall "$RELAY_PLAN" RH_RELAY="$WORK/bin/relay" STUB_RELAY_FAIL=install
[ "$RC" -ne 0 ] && grep -q '"failedStage": "steps (relay install)"' "$RUNDIR/verdict.json" \
  && ok "a relay install that fails stops the run" || bad "a failed relay install passed: rc $RC"
[ ! -f "$RUNDIR/logs/001-relay-base-sepolia-arb-sepolia.log" ] && ok "no relay step runs without the install" || bad "a relay step ran after a failed install"

drive relaydeliver "$RELAY_PLAN" RH_RELAY="$WORK/bin/relay" STUB_RELAY_FAIL=deliver
[ "$RC" -ne 0 ] && grep -q '"failedStage": "steps (plan:3 relay base-sepolia to arb-sepolia)"' "$RUNDIR/verdict.json" \
  && ok "a delivery that fails fails the step" || bad "a failed delivery passed: rc $RC $(grep failedStage "$RUNDIR/verdict.json")"

drive relayreport "$RELAY_PLAN" RH_RELAY="$WORK/bin/relay" STUB_RELAY_FAIL=report
[ "$RC" -ne 0 ] && grep -q '"failedStage": "steps (relay report)"' "$RUNDIR/verdict.json" \
  && ok "a relay report that cannot be written fails the run" || bad "a failed relay report passed: rc $RC"
grep -q "The relay report could not be written" "$RUNDIR/report.md" && ! grep -q "stub lanes" "$RUNDIR/report.md" \
  && ok "the report says the relay section is unavailable, never an older one" || bad "relay report failure not disclosed"

drive norelay "$GOOD" RH_RELAY="$WORK/bin/relay"
[ ! -f "$RUNDIR/logs/relay-install.log" ] && grep -q "the plan has no relay step" "$RUNDIR/report.md" \
  && ok "a plan with no relay step installs nothing and says so" || bad "relay installed for a plan without relay steps"

# ── Saving a run and carrying it on (#5225, part 3) ──
# With no time allowed, every process runs one step and saves: the run is cut
# at every possible point in turn, and must end as the uncut one did. A real
# run is saved only after the off-chain stage (its own case below); here the
# stages are stubs that read no past state.
export RH_SAVE_ANYWHERE=1
CUT_PLAN="$GOOD"$'\nrelay base-sepolia arb-sepolia'
# records DIR — what a run leaves behind that must not depend on the cuts: the
# records, each step's own log, and the verdict without its times and saves.
records() {
  (cd "$1" && find . -type f ! -name driver.log ! -name times.tsv ! -name 'tree.*' ! -name report.md ! -name verdict.json ! -name build.log | sort \
    | while IFS= read -r f; do printf '%s ' "$f"; sed -E "s/t-(uncut|cut)-$$/RUN/g; s/clock=[^ ]*//; s/\"at\":\"[^\"]*\"//" "$f" | sha256sum; done)
  jq -S 'del(.createdAt, .forkTakenAt, .saves)' "$1/verdict.json"
}
drive uncut "$CUT_PLAN" RH_RELAY="$WORK/bin/relay" RH_FORK_SCENARIOS=1
[ "$RC" -eq 0 ] && ok "the uncut run passes" || { bad "the uncut run failed (rc $RC)"; echo "$OUT" | tail -5; }
UNCUT="$RUNDIR"
grep -q "^| contracts | 2 |" "$UNCUT/report.md" && ok "the report gives the time of each kind of step" || bad "no time table in the report"
DRIVE_ARGS=(--save-at-budget 0)
drive cut "$CUT_PLAN" RH_RELAY="$WORK/bin/relay" RH_FORK_SCENARIOS=1
DRIVE_ARGS=()
CUT="$RUNDIR"
[ "$RC" -eq 3 ] && [ "$(jq -r .result "$CUT/verdict.json")" = saved ] && ok "a saved run exits 3 and its verdict says saved, never pass" || bad "a saved run: rc $RC $(jq -c '[.result,.failedStage]' "$CUT/verdict.json")"
digest=$(printf '%s\n' "$OUT" | sed -n 's/^save digest: //p')
[ "$digest" = "$(sha256sum "$CUT/save/save.json" | cut -d' ' -f1)" ] && ok "the saving run prints its save's digest" || bad "save digest: $digest"

# Refusals leave the save as it was.
refused() { # refused WHAT PATTERN — the last run refused, for that reason, without touching the save
  if [ "$RC" -ne 0 ] && [ "$RC" -ne 3 ] && printf '%s' "$OUT" | grep -q -- "$2" \
    && [ "$(sha256sum "$CUT/save/save.json" | cut -d' ' -f1)" = "$digest" ]; then ok "refused: $1"; else bad "not refused: $1 (rc $RC) $(printf '%s' "$OUT" | tail -2)"; fi
}
carry_on cut -- --save-digest "$(printf 'c%.0s' {1..64})"
refused "another save than the one named" "not the save asked for"
carry_on cut STUB_BUILD=d --
refused "another build" "compiled files here are not the ones"
cp "$WORK/settings.env" "$WORK/settings.kept"; echo 'TREASURY_ADDRESS=0x5555555555555555555555555555555555555555' >> "$WORK/settings.env"
carry_on cut --
refused "other settings" "settings are not the ones"
cp "$WORK/settings.kept" "$WORK/settings.env"
echo x > "$CONTRACTS_DIR/script/rehearse-test-probe-$$"
carry_on cut --
refused "another tree" "not the tree the run was saved with"
rm -f "$CONTRACTS_DIR/script/rehearse-test-probe-$$"
cp "$CUT/plan.txt" "$WORK/plan.kept"; echo '# more' >> "$CUT/plan.txt"
carry_on cut --
refused "a changed file in the saved run" "changed: plan.txt"
cp "$WORK/plan.kept" "$CUT/plan.txt"
echo x > "$CUT/extra"
carry_on cut --
refused "a file added to the saved run" "added: extra"
rm -f "$CUT/extra"
carry_on cut -- --port-base 20000
refused "a new run's argument on a saved run" "belongs to a new run"
carry_on uncut --
[ "$RC" -eq 2 ] && printf '%s' "$OUT" | grep -q "no save in this run folder" && ok "a run that ended has nothing to carry on" || bad "an ended run was carried on: rc $RC"

cuts=1
while [ "$cuts" -lt 40 ]; do
  carry_on cut RH_RELAY="$WORK/bin/relay" RH_FORK_SCENARIOS=1 -- --save-digest "$digest" --save-at-budget 0
  [ "$RC" -eq 3 ] || break
  cuts=$((cuts + 1))
  digest=$(printf '%s\n' "$OUT" | sed -n 's/^save digest: //p')
done
steps=$(wc -l < "$UNCUT/times.tsv")
[ "$RC" -eq 0 ] && [ "$cuts" -eq "$((steps - 1))" ] && ok "the run was cut between every two of its $steps steps and passes" || { bad "cut run: rc $RC after $cuts cuts of $steps steps"; echo "$OUT" | tail -5; }
if diff <(records "$UNCUT") <(records "$CUT") > "$WORK/cut.diff"; then ok "its records, logs and verdict are the uncut run's"; else bad "the cut run ended differently"; head -20 "$WORK/cut.diff"; fi
[ "$(jq '.saves | length' "$CUT/verdict.json")" -eq "$cuts" ] && [ "$(jq '.saves | length' "$UNCUT/verdict.json")" -eq 0 ] \
  && ok "the verdict names every save the run went through" || bad "saves in the verdict: $(jq -c .saves "$CUT/verdict.json")"
[ "$(cut -f1,3 "$UNCUT/times.tsv")" = "$(cut -f1,3 "$CUT/times.tsv")" ] && ok "each step ran once, in the plan's order" || bad "steps differ"
[ ! -e "$CUT/save" ] && ok "a finished run holds no save" || bad "a finished run still holds a save"

# A real run: no save before the off-chain stage, which reads past states.
DRIVE_ARGS=(--save-at-budget 0)
drive afteroff "$GOOD" RH_SAVE_ANYWHERE=0
DRIVE_ARGS=()
[ "$RC" -eq 3 ] && [ "$(jq -r .lastUnit "$RUNDIR/save/save.json")" = offchain ] \
  && [ "$(printf '%s' "$OUT" | grep -c "a run is saved only after the off-chain stage; going on")" -eq 1 ] \
  && ok "with no time left a run goes on to the end of the off-chain stage and is saved there" || { bad "the first save: rc $RC $(jq -c '[.lastUnit,.next]' "$RUNDIR/save/save.json" 2>&1)"; echo "$OUT" | tail -5; }
carry_on afteroff --
[ "$RC" -eq 0 ] && ok "and passes when it is carried on" || { bad "carried on after the off-chain stage: rc $RC"; echo "$OUT" | tail -5; }

# A run that could not be sealed is a failed run, not a saved one.
cat > "$WORK/bin/no-seal.mjs" <<'S'
console.error(`rehearsal-save: ${process.argv[2]} refused`);
process.exit(1);
S
DRIVE_ARGS=(--save-at-budget 0)
drive noseal "$GOOD" RH_SAVE="$WORK/bin/no-seal.mjs"
[ "$RC" -eq 1 ] && [ "$(jq -r .result "$RUNDIR/verdict.json")" = fail ] && grep -q '"failedStage": "save (before ' "$RUNDIR/verdict.json" \
  && ok "a save that cannot be sealed fails the run" || bad "an unsealed save: rc $RC $(jq -c '[.result,.failedStage]' "$RUNDIR/verdict.json")"

# Each part of a run answers for the checkout it ran on.
PROBE="$CONTRACTS_DIR/script/rehearse-test-probe-$$"
printf '#!/usr/bin/env bash\necho x > "%s"\nexec "%s" "$@"\n' "$PROBE" "$WORK/bin/relay" > "$WORK/bin/writes"
chmod +x "$WORK/bin/writes"
drive writes "$CUT_PLAN" RH_RELAY="$WORK/bin/writes"
rm -f "$PROBE"
[ "$RC" -eq 1 ] && printf '%s' "$OUT" | grep -q "outside the scratch folder: contracts/script/rehearse-test-probe-" \
  && ok "a run that wrote outside its folder is not saved" || { bad "a write outside the folder was saved: rc $RC"; echo "$OUT" | tail -8; }
drive elsewhere "$GOOD"
DRIVE_ARGS=()
# Files git ignores are no part of the tree digest, so another checkout may
# hold others.
IGNORED="$CONTRACTS_DIR/broadcast/rehearse-test-$$"
mkdir -p "$CONTRACTS_DIR/broadcast" && echo x > "$IGNORED"
carry_on elsewhere --
rm -f "$IGNORED"
[ "$RC" -eq 0 ] && ok "a run carried on in a checkout with other ignored files passes" || { bad "other ignored files: rc $RC"; echo "$OUT" | tail -8; }

# The time between two parts passes on the forks too, so their feeds follow.
DRIVE_ARGS=(--save-at-budget 0)
drive feedsnow "$GOOD"
DRIVE_ARGS=()
carry_on feedsnow RH_SKIP_FEED_RESTAMP=0 --
[ "$RC" -eq 1 ] && grep -q '"failedStage": "steps (continue feed re-stamp' "$RUNDIR/verdict.json" \
  && ok "carrying a run on brings the feeds to the present before the next step" || bad "feeds on carrying on: rc $RC $(grep failedStage "$RUNDIR/verdict.json")"

# --for-signing: no pre-deploy check here, and a second provider must agree.
cat > "$WORK/bin/agree.mjs" <<'S'
import { writeFileSync } from 'node:fs';
const a = process.argv;
console.log(`AGREE ${a.slice(-2).join(' ')}`);
writeFileSync(a[a.indexOf('--out') + 1], '[]');
process.exit(Number(process.env.STUB_AGREE_RC ?? 0));
S
DRIVE_ARGS=(--for-signing --save-at-budget 0)
drive sign "$GOOD" RH_FORK_AGREEMENT="$WORK/bin/agree.mjs"
[ "$RC" -eq 3 ] && grep -q "AGREE base-sepolia=BASE_SEPOLIA_RPC_URL arb-sepolia=ARB_SEPOLIA_RPC_URL" "$RUNDIR/logs/driver.log" \
  && ok "a run for signing asks a second provider about every fork" || bad "sign: rc $RC"
carry_on sign -- --save-digest "$(printf '%s\n' "$OUT" | sed -n 's/^save digest: //p')"
[ "$RC" -eq 0 ] && [ "$(jq -r .predeploy "$RUNDIR/verdict.json")" = elsewhere ] && [ -f "$RUNDIR/fork-agreement.json" ] \
  && ok "its verdict says the pre-deploy check is another job's, also after a save" || bad "sign carried on: rc $RC $(jq -r .predeploy "$RUNDIR/verdict.json")"
DRIVE_ARGS=(--for-signing)
drive disagree "$GOOD" RH_FORK_AGREEMENT="$WORK/bin/agree.mjs" STUB_AGREE_RC=1
[ "$RC" -ne 0 ] && grep -q 'forks (second provider)' "$RUNDIR/verdict.json" && ok "a second provider that disagrees stops the run" || bad "disagree: rc $RC"
DRIVE_ARGS=()
[ "$(jq -r .predeploy "$UNCUT/verdict.json")" = here ] && ok "any other run runs the check itself and says so" || bad "predeploy field of an ordinary run"

drive armed $'chains base-sepolia\nclock armed base-sepolia'
# The fake fork answers nothing, so the armed day cannot be read: the run
# stops at that line rather than moving the clock a guessed distance.
[ "$RC" -ne 0 ] && grep -q "plan:2 clock armed: base-sepolia has no launch timestamp or armed day\|plan:2 clock armed: no Diamond recorded on base-sepolia" "$RUNDIR/verdict.json" \
  && ok "clock armed reads the armed day from the chain; unreadable, the run stops there" || bad "clock armed unreadable: rc $RC $(grep failedStage "$RUNDIR/verdict.json")"

drive grace $'chains base-sepolia\nclock grace base-sepolia'
[ "$RC" -ne 0 ] && grep -q "plan:2 clock grace: base-sepolia's reward grace is unreadable\|plan:2 clock grace: no Diamond recorded on base-sepolia" "$RUNDIR/verdict.json" \
  && ok "clock grace reads the grace from the chain; unreadable, the run stops there" || bad "clock grace unreadable: rc $RC $(grep failedStage "$RUNDIR/verdict.json")"

drive cmdmark $'chains base-sepolia\ncmd base-sepolia -- echo reached'
[ "$RC" -ne 0 ] && ! grep -q "^reached" "$RUNDIR/logs/001-base-sepolia-cmd.log" \
  && ok "a hand step enters rehearsal mode first (a node without the marker is refused)" || bad "a hand step ran against a node without the marker"

for bad_plan in 'step base-sepolia preflight' \
  $'chains base-sepolia\nstep arb-sepolia preflight' \
  $'chains base-sepolia\nstep base-sepolia cf-app' \
  $'chains base-sepolia\nstep base-sepolia contracts --rehearse' \
  $'chains base-sepolia\nclock soon' \
  $'chains base-sepolia\nclock armed' \
  $'chains base-sepolia\nclock armed arb-sepolia' \
  $'chains base-sepolia\nclock armed base-sepolia extra' \
  $'chains base-sepolia\nclock grace' \
  $'chains base-sepolia\nclock grace arb-sepolia' \
  $'chains base-sepolia\nwhatever x' \
  $'chains base-sepolia\nrelay base-sepolia arb-sepolia' \
  $'chains base-sepolia\nmanual base-sepolia' \
  $'chains base'; do
  drive plan "$bad_plan"
  if [ "$RC" -ne 0 ] && grep -q '"failedStage": "plan"' "$RUNDIR/verdict.json" 2>/dev/null; then
    ok "plan refused: $(printf '%s' "$bad_plan" | tr '\n' ';')"
  else
    bad "plan accepted: $(printf '%s' "$bad_plan" | tr '\n' ';') (rc $RC)"
  fi
done

drive good2 "$GOOD"
d2=$(node -e 'console.log(require(process.argv[1]).planDigest)' "$RUNDIR/verdict.json")
[ "$d1" = "$d2" ] && ok "one plan, one digest" || bad "the plan digest moved"
drive other $'chains base-sepolia\nstep base-sepolia preflight'
d3=$(node -e 'console.log(require(process.argv[1]).planDigest)' "$RUNDIR/verdict.json")
[ "$d1" != "$d3" ] && ok "another plan, another digest" || bad "two plans share a digest"

echo
if [ "$fails" -gt 0 ]; then echo "$fails driver case(s) failed." >&2; exit 1; fi
echo "All driver cases pass."
