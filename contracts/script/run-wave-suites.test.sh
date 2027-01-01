#!/usr/bin/env bash
# run-wave-suites.test.sh — the wave-suite runner's chunking, with a stub
# forge and a stub selection (seconds, no compile).
#
#   bash script/run-wave-suites.test.sh
set -euo pipefail
cd "$(dirname "$0")/.."
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
fails=0
bad() { echo "  ✗ $1"; fails=$((fails + 1)); }
ok() { echo "  ✓ $1"; }

# Selection: the stems named in $T/stems.
cat > "$T/select" <<'S'
#!/usr/bin/env bash
cat "$STUB_DIR/stems"
S
# Forge: records each glob; a glob with more than $STUB_MAX suites stops on
# solc's tag error; a glob naming Red fails as a test failure.
cat > "$T/forge" <<'S'
#!/usr/bin/env bash
glob="$3"
echo "$glob" >> "$STUB_DIR/calls"
n=$(tr ',' '\n' <<<"$glob" | wc -l)
if (( n > STUB_MAX )); then echo "Error: Internal exception in StandardCompiler::compile: Tag too large for reserved space"; exit 1; fi
if [[ "$glob" == *Red* ]]; then echo "[FAIL] test_x()"; exit 1; fi
echo "Suite result: ok"
S
chmod +x "$T/select" "$T/forge"
run() { STUB_DIR="$T" FORGE="$T/forge" WAVE_SUITES_SELECT="$T/select" bash script/run-wave-suites.sh origin/main > "$T/out" 2>&1; }

echo "Case 1: a chunk too large for solc is split until it compiles"
printf '%s\n' A B C D E F > "$T/stems"; : > "$T/calls"
if STUB_MAX=2 CHUNK_SIZE=6 run; then
  grep -q "all green (" "$T/out" && ok "green, and the split is reported" || bad "no split note: $(tail -1 "$T/out")"
  # 6 -> 3+3 -> (2+1)+(2+1): 1 + 2 + 4 runs.
  [ "$(wc -l < "$T/calls")" = 7 ] && ok "seven runs" || bad "runs: $(wc -l < "$T/calls")"
  sort "$T/calls" | grep -qx 'test/{A,B}.t.sol' && grep -qx 'test/C.t.sol' "$T/calls" && ok "halves as expected" || bad "calls: $(tr '\n' ' ' < "$T/calls")"
else bad "red: $(tail -3 "$T/out")"; fi

echo "Case 2: a test failure is red, never split"
printf '%s\n' A Red C > "$T/stems"; : > "$T/calls"
if STUB_MAX=5 CHUNK_SIZE=3 run; then bad "green on a failing test"
else
  [ "$(wc -l < "$T/calls")" = 1 ] && ok "one run, not split" || bad "runs: $(wc -l < "$T/calls")"
  grep -q "1 of 1 chunk(s) red" "$T/out" && ok "named red" || bad "$(tail -2 "$T/out")"
fi

echo "Case 3: a single suite that still hits the tag error is red"
printf '%s\n' A > "$T/stems"; : > "$T/calls"
if STUB_MAX=0 CHUNK_SIZE=4 run; then bad "green on a compile error"; else ok "red"; fi

echo "Case 4: a split half with a failing test is red, the other half green"
printf '%s\n' A B Red D > "$T/stems"; : > "$T/calls"
if STUB_MAX=2 CHUNK_SIZE=4 run; then bad "green on a failing test"
else grep -q "1 of 3 chunk(s) red" "$T/out" && ok "only the failing half is red" || bad "$(tail -3 "$T/out")"; fi

echo "Case 5: a bad chunk size runs nothing"
printf '%s\n' A > "$T/stems"; : > "$T/calls"
if STUB_MAX=5 CHUNK_SIZE=x run; then bad "accepted"; else [ -s "$T/calls" ] && bad "ran forge" || ok "refused"; fi

echo "Case 6: a cap runs the edited suites first and names what it left out"
printf '%s\n' A B C D > "$T/stems"; : > "$T/calls"
printf '#!/usr/bin/env bash\necho test/D.t.sol\necho test/mocks/B.sol\n' > "$T/edited"; chmod +x "$T/edited"
if STUB_MAX=5 CHUNK_SIZE=5 WAVE_SUITES_MAX=2 WAVE_SUITES_EDITED="$T/edited" run; then
  [ "$(cat "$T/calls")" = 'test/{D,A}.t.sol' ] && ok "the edited suite and one more ran" || bad "calls: $(cat "$T/calls")"
  grep -qx '  B' "$T/out" && grep -qx '  C' "$T/out" && ok "the rest is named" || bad "$(cat "$T/out")"
else bad "red: $(tail -3 "$T/out")"; fi

echo "Case 7: a bad cap, or an unreadable change, runs nothing"
: > "$T/calls"
if STUB_MAX=5 WAVE_SUITES_MAX=x run; then bad "accepted"; else [ -s "$T/calls" ] && bad "ran forge" || ok "bad cap refused"; fi
if STUB_MAX=5 WAVE_SUITES_MAX=2 WAVE_SUITES_EDITED=false run; then bad "accepted"; else [ -s "$T/calls" ] && bad "ran forge" || ok "unreadable change refused"; fi

if (( fails > 0 )); then echo "$fails failure(s)"; exit 1; fi
echo "All wave-suite runner cases pass"
