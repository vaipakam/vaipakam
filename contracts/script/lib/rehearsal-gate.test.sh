#!/usr/bin/env bash
__lenv_baseline="$(declare -p $(compgen -v) 2>/dev/null)"
# Cases for lib/rehearsal-gate.sh (#3896, deploy rehearsal design §8, §18 and
# §20 test 10): the deploy scripts' side of the rehearsal gate. Needs node and
# git; no network, no key. Run: bash contracts/script/lib/rehearsal-gate.test.sh
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONTRACTS_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
WORK="$(mktemp -d)"
RUN="$CONTRACTS_DIR/deployments/.forge-test/rehearsal/t-gate-$$"
trap 'rm -rf "$WORK" "$RUN"' EXIT

# shellcheck source=load-env.sh
source "$SCRIPT_DIR/lib/load-env.sh"
# shellcheck source=deploy-env.sh
source "$SCRIPT_DIR/lib/deploy-env.sh"
# shellcheck source=rehearsal-gate.sh
source "$SCRIPT_DIR/lib/rehearsal-gate.sh"
# shellcheck source=predeploy-once.sh
source "$SCRIPT_DIR/lib/predeploy-once.sh"
fails=0
ok() { echo "ok    $1"; }
bad() { fails=$((fails + 1)); echo "FAIL  $1"; }

printf 'ADMIN_ADDRESS=0x4444444444444444444444444444444444444444\nCCIP_LANE_CHAIN_IDS=421614\n' > "$WORK/settings.env"
printf 'ADMIN_PRIVATE_KEY=0xsecret\nBASE_SEPOLIA_RPC_URL=https://p.example/v2/KEY\n' > "$WORK/.env"

# ── test 10: one input digest for a rehearsal and a real run ──
# The rehearsal driver loads both files without the key variables and digests in
# its own shell; the deploy script loads it whole and captures right after.
rehearsal_digest=$( (load_deploy_env "$WORK/settings.env" "$WORK/.env" --drop-key-vars >/dev/null 2>&1 \
  && node "$SCRIPT_DIR/rehearsal-inputs.mjs" digest "$WORK/settings.env") | sed -n 's/.*"inputDigest":"\([0-9a-f]*\)".*/\1/p')
real_digest=$( (load_deploy_env "$WORK/settings.env" "$WORK/.env" >/dev/null 2>&1 && rehearsal_gate_capture_inputs "$WORK/settings.env" && echo "$REHEARSAL_GATE_INPUT_DIGEST"))
[ -n "$real_digest" ] && [ "$rehearsal_digest" = "$real_digest" ] \
  && ok "test 10: a rehearsal and a real run with the same files have one input digest" || bad "input digests differ: $rehearsal_digest vs $real_digest"

load_deploy_env "$WORK/settings.env" "$WORK/.env" >/dev/null 2>&1
rehearsal_gate_capture_inputs "$WORK/settings.env"
[[ "$REHEARSAL_GATE_INPUT_DIGEST" =~ ^[0-9a-f]{64}$ ]] && ok "the deploy captures the input digest after loading its files" || bad "no input digest captured"

# ── a plan and a verdict as the driver writes them ──
echo '{"network":"testnet"}' > "$WORK/desired.json"
printf '# desired %s sha256 %s\nchains base-sepolia arb-sepolia\nstep base-sepolia contracts --confirm-i-have-multisig-ready --fresh\n' \
  "$WORK/desired.json" "$(sha256sum "$WORK/desired.json" | cut -d' ' -f1)" > "$WORK/plan"
tree=$(node "$SCRIPT_DIR/rehearsal-tree.mjs" digest)
commit=$(printf '%s' "$tree" | sed -n 's/.*"commit":"\([0-9a-f]*\)".*/\1/p')
tdig=$(printf '%s' "$tree" | sed -n 's/.*"treeDigest":"\([0-9a-f]*\)".*/\1/p')
# A small build in the layout the gate reads: the output folders and their
# compile indexes.
B="$WORK/build"
mkdir -p "$B/out/A.sol" "$B/out-storage-layout/A.sol" "$B/cache" "$B/cache-storage-layout"
echo '{"bytecode":"0x01"}' > "$B/out/A.sol/A.json"
echo '{"storage":[]}' > "$B/out-storage-layout/A.sol/A.json"
echo '{"files":{"src/A.sol":{"lastModificationDate":1,"contentHash":"aa"}}}' | tee "$B/cache/solidity-files-cache.json" > "$B/cache-storage-layout/solidity-files-cache.json"
REHEARSAL_GATE_BUILD="$B"
bdig=$(node -e 'import(process.argv[2]).then((m) => console.log(m.buildDigest(m.buildFiles(process.argv[3]))))' digest "$SCRIPT_DIR/build-output.mjs" "$B")
write_verdict() { # <input digest> <fork taken at>
  mkdir -p "$RUN"
  cat > "$RUN/verdict.json" <<JSON
{"kind":"vaipakam-deploy-rehearsal-verdict","version":1,"result":"pass","failedStage":"","network":"testnet",
 "commit":"$commit","treeDigest":"$tdig","buildDigest":"$bdig","inputDigest":"$1","planDigest":"$(sha256sum "$WORK/plan" | cut -d' ' -f1)",
 "chains":["base-sepolia","arb-sepolia"],"forks":[],"forkTakenAt":$2,"maxAgeHours":24,"createdAt":"x"}
JSON
}

reset() { REHEARSAL_GATE_PLAN=""; REHEARSAL_GATE_SIGNED=""; REHEARSAL_GATE_OVERRIDE_SET=0; REHEARSAL_GATE_OVERRIDE_REASON=""; REHEARSAL_GATE_RESULT=""; REHEARSE=0; }

# ── a rehearsal never runs the gate ──
reset; REHEARSE=1
rehearsal_gate_check testnet base-sepolia && [ -z "$REHEARSAL_GATE_RESULT" ] \
  && ok "a rehearsal run skips the gate (it is what makes the verdict)" || bad "the gate ran inside a rehearsal"

# ── a covering verdict passes; its record lands in the markers and history ──
reset; REHEARSAL_GATE_PLAN="$WORK/plan"
write_verdict "$REHEARSAL_GATE_INPUT_DIGEST" "$(date +%s)"
if rehearsal_gate_check testnet base-sepolia 2>"$WORK/err"; then
  ok "a green verdict of this tree, inputs and plan passes the gate"
else
  bad "a covering verdict was refused: $(cat "$WORK/err")"
fi
rehearsal_gate_record "$WORK/m" "$WORK/h"
grep -q '"gate":"passed"' "$WORK/m/rehearsal-gate.json" && ls "$WORK/h"/rehearsal-gate-*.json >/dev/null 2>&1 \
  && ok "the gate's record is written to the markers and the history record" || bad "no gate record"
echo stamp > "$WORK/m/phase-contracts.done"
rehearsal_gate_mark_phase "$WORK/m/phase-contracts.done"
[ "$(wc -l < "$WORK/m/phase-contracts.done")" -eq 1 ] && ok "a passed gate adds nothing to the phase marker" || bad "phase marker changed"

# ── other inputs are refused, and the refusal says why ──
reset; REHEARSAL_GATE_PLAN="$WORK/plan"
write_verdict "$(printf 'e%.0s' $(seq 64))" "$(date +%s)"
if rehearsal_gate_check testnet base-sepolia 2>"$WORK/err"; then
  bad "a verdict of other inputs passed"
else
  grep -q "inputDigest: rehearsed" "$WORK/err" && grep -q "local file" "$WORK/err" \
    && ok "a verdict of other inputs is refused, naming the input digest" || bad "refusal unclear: $(cat "$WORK/err")"
fi

# ── a changed or missing output file stops the deploy ──
write_verdict "$REHEARSAL_GATE_INPUT_DIGEST" "$(date +%s)"
echo '{"bytecode":"0x02"}' > "$B/out/A.sol/A.json"
reset; REHEARSAL_GATE_PLAN="$WORK/plan"
if rehearsal_gate_check testnet base-sepolia 2>"$WORK/err"; then bad "a changed output file passed the gate"
else grep -q "buildDigest: rehearsed $bdig, now [0-9a-f]\{64\}" "$WORK/err" && ok "a changed output file stops the deploy, naming the build digest" || bad "refusal unclear: $(cat "$WORK/err")"; fi
rm -r "$B/out"
if rehearsal_gate_check testnet base-sepolia 2>"$WORK/err"; then bad "a deploy with no build passed the gate"
else grep -q "out/ is missing" "$WORK/err" && ok "with no build on disk the gate refuses and says so" || bad "refusal unclear: $(cat "$WORK/err")"; fi
mkdir -p "$B/out/A.sol"; echo '{"bytecode":"0x01"}' > "$B/out/A.sol/A.json"

# ── the build step: only a deploy no rehearsal covers compiles ──
forge() { echo "forge $*"; }
reset; REHEARSAL_GATE_PLAN="$WORK/plan"; rehearsal_gate_check testnet base-sepolia 2>/dev/null
[[ "$(rehearsal_gate_build)" != *"forge "* ]] && [[ "$REHEARSAL_GATE_RESULT" == *'"gate":"passed"'* ]] \
  && ok "a covered deploy keeps the rehearsed build and compiles nothing" || bad "a covered deploy built again"
reset; REHEARSE=1
[[ "$(rehearsal_gate_build)" != *"forge "* ]] && ok "a rehearsal step keeps the driver's build" || bad "a rehearsal step built again"
reset; [ "$(rehearsal_gate_build)" = "forge build --skip test" ] && ok "with no gate result the phase builds" || bad "no build without a gate result"
reset; REHEARSAL_GATE_RESULT='{"gate":"overridden","reason":"x"}'
[ "$(rehearsal_gate_build)" = "forge build --skip test" ] && ok "an overridden gate builds" || bad "no build after an override"
unset -f forge

# ── an old rehearsal is refused ──
reset; REHEARSAL_GATE_PLAN="$WORK/plan"
write_verdict "$REHEARSAL_GATE_INPUT_DIGEST" "$(( $(date +%s) - 25 * 3600 ))"
if rehearsal_gate_check testnet base-sepolia 2>"$WORK/err"; then bad "a 25-hour-old rehearsal passed"
else grep -q "hours old" "$WORK/err" && ok "a rehearsal forked 25 hours ago is refused" || bad "age refusal unclear"; fi

# ── the override needs a reason, and the reason is recorded ──
reset; REHEARSAL_GATE_OVERRIDE_SET=1; REHEARSAL_GATE_OVERRIDE_REASON=""
if rehearsal_gate_check testnet base-sepolia 2>"$WORK/err"; then bad "an override with no reason passed"
else ok "--without-rehearsal with no reason is refused"; fi
reset; REHEARSAL_GATE_OVERRIDE_SET=1; REHEARSAL_GATE_OVERRIDE_REASON="incident fix, forks unavailable"
rm -rf "$WORK/m" "$WORK/h"
if rehearsal_gate_check testnet base-sepolia 2>"$WORK/err"; then
  rehearsal_gate_record "$WORK/m" "$WORK/h"
  echo stamp > "$WORK/m/phase-contracts.done"
  rehearsal_gate_mark_phase "$WORK/m/phase-contracts.done"
  grep -q '"gate":"overridden"' "$WORK/m/rehearsal-gate.json" && grep -q '"reason":"incident fix, forks unavailable"' "$WORK/h"/rehearsal-gate-*.json \
    && grep -qx "without-rehearsal: incident fix, forks unavailable" "$WORK/m/phase-contracts.done" \
    && ok "an override's reason goes into the phase marker and the history record" || bad "override not recorded"
else
  bad "an override with a reason was refused: $(cat "$WORK/err")"
fi

# ── a later run that did not check keeps the recorded gate result ──
saved_result="$REHEARSAL_GATE_RESULT"; REHEARSAL_GATE_RESULT=""
[ "$(rehearsal_gate_source_value "$WORK/m" | jq -r .reason)" = "incident fix, forks unavailable" ] \
  && ok "a resumed run writes the Diamond's recorded gate result, not null" || bad "a resumed run erased the gate record"
[ "$(rehearsal_gate_source_value "$WORK/none")" = null ] && ok "with no record and no check the source value is null" || bad "source value without a record"
REHEARSAL_GATE_RESULT="$saved_result"
[ "$(rehearsal_gate_source_value "$WORK/none" | jq -r .gate)" = overridden ] && ok "this run's own result wins" || bad "this run's result not used"

# ── --signed reaches the gate, and an unfetched result is never replaced ──
reset; REHEARSAL_GATE_PLAN="$WORK/plan"; REHEARSAL_GATE_SIGNED="deploy/testnets-not-fetched"
write_verdict "$REHEARSAL_GATE_INPUT_DIGEST" "$(date +%s)"
if rehearsal_gate_check testnet base-sepolia 2>"$WORK/err"; then bad "a signed result nobody fetched passed on the local verdict"
else grep -q "fetch the tag's signed result first" "$WORK/err" && ok "a named signed result that is not here is refused, green local verdict or not" || bad "refusal unclear: $(cat "$WORK/err")"; fi
reset; REHEARSAL_GATE_PLAN="$WORK/plan"; REHEARSAL_GATE_OVERRIDE_SET=1; REHEARSAL_GATE_OVERRIDE_REASON="urgent fix of a live network"
if rehearsal_gate_check mainnet base 2>"$WORK/err"; then bad "a main network was deployed without a rehearsal"
else grep -q "goes through the Timelock" "$WORK/err" && ok "a main network has no override" || bad "refusal unclear: $(cat "$WORK/err")"; fi
if (
  REHEARSAL_GATE_SIGNED=x
  source "$SCRIPT_DIR/lib/rehearsal-gate.sh"
  [ -z "$REHEARSAL_GATE_SIGNED" ]
); then ok "a tag is named by the flag, never by the environment"; else bad "the environment names the signed result"; fi
if predeploy_check_once_with "$WORK/never" --full --signed deploy/mainnets-not-fetched >"$WORK/err" 2>&1; then bad "an unfetched signed check covered the full check"
else grep -q "fetch the tag's signed result first" "$WORK/err" && ok "with --signed the pre-deploy step takes the signed check or refuses" || bad "refusal unclear: $(cat "$WORK/err")"; fi
if STORAGE_LAYOUT_BASE="$WORK/base.json" predeploy_check_once_with "$WORK/never" --signed deploy/testnets-not-fetched >"$WORK/err" 2>&1; then bad "a requested baseline comparison was skipped"
else grep -q "did not compare the storage layout" "$WORK/err" && ok "a signed check never answers for a requested storage-layout baseline" || bad "refusal unclear: $(cat "$WORK/err")"; fi
# ── the pre-deploy check never writes to the build a deploy sends ──
# A copy of the library in a small tree with a build; the check stands in for
# forge: it writes where forge's own variables point. Whatever the caller set
# them to, the build's folders must be as they were.
APART="$WORK/apart/contracts"
mkdir -p "$APART/script/lib" "$APART/out" "$APART/cache"
cp "$SCRIPT_DIR/lib/predeploy-once.sh" "$APART/script/lib/"
echo built > "$APART/out/A.json"
echo '{"paths":{"artifacts":"out","build_infos":"out/build-info"},"files":{}}' > "$APART/cache/solidity-files-cache.json"
cat > "$WORK/check.sh" <<'CHECK'
[ "$(jq -r .paths.artifacts "${FOUNDRY_CACHE_PATH:-cache}/solidity-files-cache.json")" = "${FOUNDRY_OUT:-out}" ] || exit 3
echo tests >> "${FOUNDRY_OUT:-out}/A.json"
echo '{}' > "${FOUNDRY_CACHE_PATH:-cache}/solidity-files-cache.json"
exit "${CHECK_RC:-0}"
CHECK
apart_state() { (cd "$APART" && find . -path ./script -prune -o -type f -print0 | sort -z | xargs -0 sha256sum); }
apart_before=$(apart_state)
for set_to in "" "FOUNDRY_OUT=out" "FOUNDRY_CACHE_PATH=cache" "FOUNDRY_OUT=out FOUNDRY_CACHE_PATH=cache" "FOUNDRY_CACHE_PATH=cache-run"; do
  for rc in 0 1; do
    # shellcheck disable=SC2086 # the assignments are separate words on purpose
    (cd "$APART" && env -u FOUNDRY_OUT -u FOUNDRY_CACHE_PATH CHECK_RC=$rc $set_to bash -c 'source script/lib/predeploy-once.sh; predeploy_check_once_with "$1" --full' _ "$WORK/check.sh"); got=$?
    [ "$got" = "$rc" ] && [ "$(apart_state)" = "$apart_before" ] && ok "the check (result $rc) leaves the build alone with '${set_to:-nothing set}'" || bad "with '${set_to:-nothing set}' the check changed the build or its result (got $got, want $rc)"
  done
done

# ── no program a deploy calls forces its exit (rehearsal-gate.mjs says why) ──
forced=$(grep -lE 'process\.exit\((await )?main\(' "$SCRIPT_DIR"/*.mjs "$SCRIPT_DIR/../../packages/contracts/scripts/archive-manifest.mjs")
[ -z "$forced" ] && ok "no deploy program ends with a forced exit" || bad "a forced exit can freeze: $forced"

# ── no input digest, no gate ──
reset; REHEARSAL_GATE_PLAN="$WORK/plan"; saved="$REHEARSAL_GATE_INPUT_DIGEST"; REHEARSAL_GATE_INPUT_DIGEST=""
if rehearsal_gate_check testnet base-sepolia 2>"$WORK/err"; then bad "the gate passed with no input digest"
else ok "with no input digest the gate refuses"; fi
REHEARSAL_GATE_INPUT_DIGEST="$saved"

echo
if [ "$fails" -gt 0 ]; then echo "$fails rehearsal gate case(s) failed." >&2; exit 1; fi
echo "All rehearsal gate cases pass."
