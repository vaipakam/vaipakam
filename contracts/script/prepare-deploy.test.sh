#!/usr/bin/env bash
# Tests for prepare-deploy.sh (#5225 part 5): the rehearsal reaches only the
# read-only forwarder, nothing with a provider address in it is packed, and
# the last line says how the part ended. No forge, no network.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONTRACTS_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
RUN="test-$$"
RUNDIR="$CONTRACTS_DIR/deployments/.forge-test/rehearsal/$RUN"
WORK="$(mktemp -d)"
trap 'rm -rf "${WORK:?}" "${RUNDIR:?}"' EXIT
fails=0
ok() { echo "ok   $1"; }
bad() { echo "FAIL $1"; fails=$((fails + 1)); }
PD="$SCRIPT_DIR/prepare-deploy.sh"
SECRET="https://rpc.example/v2/s3cretKey0123456789abcdef-$RUN" # this run's own
RPCS="BASE_SEPOLIA_RPC_URL=$SECRET
ARB_SEPOLIA_RPC_URL=
"
echo "chains base-sepolia" > "$WORK/plan"

# The driver stub records what it was given and what it could see.
cat > "$WORK/rehearse" <<'S'
printf '%s\n' "$*" > "$STUB_SEEN"
cat "$RH_ENV_FILE" >> "$STUB_SEEN"
env >> "$STUB_SEEN"
echo "a step"
[ -z "${STUB_DIGEST:-}" ] || echo "save digest: $STUB_DIGEST"
exit "${STUB_RC:-0}"
S
part() { env PD_REHEARSE="$WORK/rehearse" STUB_SEEN="$WORK/seen" "${ENVS[@]+"${ENVS[@]}"}" bash "$PD" rehearse "$RUN" 9 "$@" <<< "$RPCS" 2>"$WORK/err"; }

ENVS=()
out="$(part --plan "$WORK/plan" --network testnet)"
[ "$(tail -1 <<< "$out")" = passed ] && grep -q "a step" <<< "$out" && ok "a part that finished says passed" || bad "passed: $out $(cat "$WORK/err")"
grep -q -- "--plan $WORK/plan --network testnet --run $RUN --for-signing --save-at-budget 9" "$WORK/seen" && ok "it starts a run for signing, with the time limit" || bad "arguments: $(head -1 "$WORK/seen")"
grep -q "^BASE_SEPOLIA_RPC_URL=http://127.0.0.1:" "$WORK/seen" && ! grep -q "s3cretKey" "$WORK/seen" && ok "the rehearsal sees the forwarder, never the provider's address" || bad "what the rehearsal sees"
grep -q "ARB_SEPOLIA" "$WORK/seen" && bad "an address that is not set was passed on" || ok "an address that is not set is left out"

D=$(printf 'd%.0s' $(seq 64))
ENVS=(STUB_RC=3 STUB_DIGEST="$D")
[ "$(part --save-digest "$D" | tail -1)" = "saved $D" ] && grep -q -- "--continue $RUN --save-digest $D --save-at-budget 9" "$WORK/seen" \
  && ok "a part carried on names the save, and says which one it left" || bad "saved: $(cat "$WORK/err")"
ENVS=(STUB_RC=3)
part --save-digest "$D" > /dev/null && bad "a save without a digest was accepted" || ok "a save without a digest is refused"
ENVS=(STUB_RC=1)
part --plan "$WORK/plan" --network testnet > "$WORK/out" && bad "a failed rehearsal passed" || { grep -q passed "$WORK/out" && bad "a failed rehearsal says passed" || ok "a failed rehearsal fails"; }
ENVS=()
RPCS="BASE_SEPOLIA_RPC_URL=https://sepolia.base.org"
part --plan "$WORK/plan" --network testnet > /dev/null && bad "the second provider was taken as the first" || ok "an address the forwarder refuses stops the part"
RPCS="BASE_SEPOLIA_RPC_URL=$SECRET"

mkdir -p "$RUNDIR/logs"
echo "fine" > "$RUNDIR/logs/a.log"
bash "$PD" pack-run "$RUN" "$WORK/run.tar.gz" <<< "$RPCS" > /dev/null 2>&1 && ok "a clean run is packed" || bad "pack-run refused a clean run"
rm -rf "${RUNDIR:?}"
bash "$PD" open-run "$RUN" "$WORK/run.tar.gz" && [ "$(cat "$RUNDIR/logs/a.log")" = fine ] && ok "and comes back as it was" || bad "open-run"
bash "$PD" open-run "$RUN" "$WORK/run.tar.gz" 2>/dev/null && bad "a run was opened over another" || ok "a run is never opened over another"
bash "$PD" open-run "other-$RUN" "$WORK/run.tar.gz" 2>/dev/null && bad "another run's folder was accepted" || ok "a pack of another run is refused"
rm -f "$WORK/run.tar.gz"
echo "cast failed at $SECRET" > "$RUNDIR/logs/a.log"
if bash "$PD" pack-run "$RUN" "$WORK/run.tar.gz" <<< "$RPCS" > "$WORK/out" 2>&1 || [ -e "$WORK/run.tar.gz" ]; then bad "a run holding a provider address was packed"
else grep -q "s3cretKey" "$WORK/out" && bad "the refusal prints the address" || ok "a run holding a provider address is not packed, and the refusal does not print it"; fi

# A link is refused whatever it is called: a later copy would read through it.
rm -rf "${RUNDIR:?}"
for kind in symbolic hard; do
  mkdir -p "$WORK/made/$RUN"
  echo "fine" > "$WORK/made/$RUN/verdict.json"
  if [ "$kind" = symbolic ]; then ln -s /proc/self/environ "$WORK/made/$RUN/report.md"; else ln "$WORK/made/$RUN/verdict.json" "$WORK/made/$RUN/report.md"; fi
  tar -czf "$WORK/links.tar.gz" -C "$WORK/made" "$RUN"
  if bash "$PD" open-run "$RUN" "$WORK/links.tar.gz" 2> "$WORK/err" || [ -e "$RUNDIR" ]; then bad "a pack with a $kind link was opened"
  else grep -q "only plain files" "$WORK/err" && ok "a pack with a $kind link is refused before anything is unpacked" || bad "$kind link: $(cat "$WORK/err")"; fi
  rm -rf "${WORK:?}/made"
done

# One part as the workflow starts it: the addresses are in no environment
# another process could read.
cat > "$WORK/rehearse" <<'S'
grep -lz "^RPCS=.*s3cretKey[0-9a-f]*-$RUN" /proc/[0-9]*/environ 2>/dev/null > "$STUB_SEEN" || true
cat 2>/dev/null >> "$STUB_SEEN"
S
env RPCS="$RPCS" PART=2 SAVE="$D" PD_REHEARSE="$WORK/rehearse" STUB_SEEN="$WORK/seen" GITHUB_OUTPUT="$WORK/output" WORK="$WORK" PD="$PD" RUN="$RUN" bash -c '
  mkdir -p "$WORK/before/rehearsal-1/$RUN"; echo x > "$WORK/before/rehearsal-1/$RUN/a"
  tar -czf "$WORK/before/rehearsal-1/run.tar.gz" -C "$WORK/before/rehearsal-1" "$RUN"
  exec env -u RPCS bash "$PD" part "$RUN" 9 "$WORK/before" <<< "$RPCS"' > /dev/null 2> "$WORK/err" || bad "part: $(cat "$WORK/err")"
[ ! -s "$WORK/seen" ] && ok "no running process has the addresses in its environment" || bad "the addresses can be read: $(cat "$WORK/seen")"
[ "$(cat "$WORK/output")" = "state=passed
save-digest=" ] && ok "a part tells the workflow how it ended" || bad "output: $(cat "$WORK/output")"

# The build, as its job runs it: a small checkout of its own, and an
# environment with no secret in it.
TREE="$WORK/tree/contracts"
mkdir -p "$TREE"
cp -R "$SCRIPT_DIR" "$TREE/script"
cp "$SCRIPT_DIR/../deploy-inputs.json" "$TREE/"
cat > "$WORK/forge" <<'S'
#!/usr/bin/env bash
mkdir -p out cache
echo '{"a":"'"${BUILT:-fine}"'"}' > out/A.json
echo '{"files":{}}' > cache/solidity-files-cache.json
S
chmod +x "$WORK/forge"
cat > "$WORK/guard.mjs" <<'S'
import { mkdirSync, writeFileSync } from 'node:fs';
for (const d of ['out-storage-layout', 'cache-storage-layout']) mkdirSync(d);
writeFileSync('out-storage-layout/A.json', '{}');
writeFileSync('cache-storage-layout/solidity-files-cache.json', '{"files":{}}');
S
build() { env -i PATH="$PATH" PD_FORGE="$WORK/forge" PD_LAYOUT_GUARD="$WORK/guard.mjs" "$@" bash "$TREE/script/prepare-deploy.sh" build "$WORK/built" 2> "$WORK/err"; }
digest="$(build | tail -1)" || true
[[ "$digest" =~ ^[0-9a-f]{64}$ ]] && [ -s "$WORK/built/build.tar.gz" ] && ok "a job with no secret builds and packs" || bad "build: $digest $(cat "$WORK/err")"
build > /dev/null && bad "a second build in the same checkout was accepted" || ok "a checkout that has a build is refused"
rm -rf "${TREE:?}"/{out,cache,out-storage-layout,cache-storage-layout} "${WORK:?}/built"
if build SOME_RPC_URL="$SECRET" BUILT="$SECRET" > "$WORK/out" || [ -e "$WORK/built/build.tar.gz" ]; then bad "a build holding a secret of its job was packed"
else grep -q "holds SOME_RPC_URL" "$WORK/err" && ok "a build that holds a secret of its job is not packed" || bad "refusal unclear: $(cat "$WORK/err")"; fi

[ "$fails" -eq 0 ] || { echo "$fails case(s) failed"; exit 1; }
echo "All prepare-deploy cases pass."
