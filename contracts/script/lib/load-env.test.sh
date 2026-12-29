#!/usr/bin/env bash
# Cases for lib/load-env.sh's two modes (#1939). Bash only, no network.
#
# Each case runs in a FRESH bash, because the loader compares against the
# declarations the calling script started with (`__lenv_baseline`), exactly as
# a wrapper does on its first line.
#
# Run: bash contracts/script/lib/load-env.test.sh
# shellcheck disable=SC2016 # every case body is a script for the inner bash
set -euo pipefail

LIB="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/load-env.sh"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

fails=0
# case NAME EXPECTED_STATUS EXPECTED_STDOUT ENV_FILE_BODY SCRIPT [ENV...]
check() {
  local name="$1" want_status="$2" want_out="$3" body="$4" script="$5"
  shift 5
  printf '%s\n' "$body" > "$WORK/.env"
  local out status=0
  out="$(env -i PATH="$PATH" HOME="$WORK" "$@" bash -c '
    __lenv_baseline="$(declare -p $(compgen -v) 2>/dev/null)"
    SCRIPT_DIR="$1"
    source "$SCRIPT_DIR/lib/load-env.sh"
    ENVF="$2"
    '"$script" _ "$(dirname "$(dirname "$LIB")")" "$WORK/.env" 2>/dev/null)" || status=$?
  if [ "$status" = "$want_status" ] && [ "$out" = "$want_out" ]; then
    echo "ok    $name"
  else
    fails=$((fails + 1))
    echo "FAIL  $name"
    echo "      expected status $want_status, output [$want_out]"
    echo "      got      status $status, output [$out]"
  fi
}

# Default mode: the file replaces an exported value (the wrappers' rule).
check 'default mode: the file replaces an exported value' 0 'from-file' \
  'RPC_X=from-file' 'load_env_file "$ENVF" && printf %s "$RPC_X"' RPC_X=exported

check 'default mode: an unset name is filled' 0 'from-file' \
  'RPC_X=from-file' 'load_env_file "$ENVF" && printf %s "$RPC_X"'

# --fill-gaps: the operator's exported value wins; the file fills only gaps.
check '--fill-gaps: a non-empty exported value is kept' 0 'exported' \
  'RPC_X=from-file' 'load_env_file "$ENVF" --fill-gaps && printf %s "$RPC_X"' RPC_X=exported

check '--fill-gaps: an unset name is filled' 0 'from-file' \
  'RPC_X=from-file' 'load_env_file "$ENVF" --fill-gaps && printf %s "$RPC_X"'

check '--fill-gaps: an exported EMPTY value is filled' 0 'from-file' \
  'RPC_X=from-file' 'load_env_file "$ENVF" --fill-gaps && printf %s "$RPC_X"' RPC_X=

# --drop-key-vars (#3891, a deploy rehearsal): no key variable is exported,
# every other name is, and a malformed file is still refused.
check '--drop-key-vars: key variables are not loaded' 0 'unset|unset|rpc' \
  $'DEPLOYER_PRIVATE_KEY=0xabc\nADMIN_PRIVATE_KEY=0xdef\nRPC_X=rpc' \
  'load_env_file "$ENVF" --drop-key-vars && printf %s "${DEPLOYER_PRIVATE_KEY:-unset}|${ADMIN_PRIVATE_KEY:-unset}|$RPC_X"'

check '--drop-key-vars combines with --fill-gaps' 0 'unset|exported' \
  $'DEPLOYER_PRIVATE_KEY=0xabc\nRPC_X=from-file' \
  'load_env_file "$ENVF" --fill-gaps --drop-key-vars && printf %s "${DEPLOYER_PRIVATE_KEY:-unset}|$RPC_X"' RPC_X=exported

check '--drop-key-vars still refuses a malformed key line' 1 '' \
  'DEPLOYER_PRIVATE_KEY="0xabc' 'load_env_file "$ENVF" --drop-key-vars'

check 'a rehearsal variable in .env is refused' 1 '' \
  'VAIPAKAM_REHEARSAL=1' 'load_env_file "$ENVF"'

check 'an unknown option is refused' 1 '' \
  'RPC_X=rpc' 'load_env_file "$ENVF" --nope'

# The mode decides which acceptable value wins, never whether a refused name
# is let through.
check '--fill-gaps still refuses a startup hook' 1 '' \
  'BASH_ENV=/tmp/x' 'load_env_file "$ENVF" --fill-gaps'

check '--fill-gaps still refuses a startup hook the operator also exported' 1 '' \
  'NODE_OPTIONS=--require=/tmp/x' 'load_env_file "$ENVF" --fill-gaps' NODE_OPTIONS=

check '--fill-gaps still refuses a name the script created' 1 '' \
  'MINE=from-file' 'MINE=script; load_env_file "$ENVF" --fill-gaps'

check '--fill-gaps is atomic: a bad line exports nothing' 1 '' \
  $'RPC_X=ok\nnot a setting' 'load_env_file "$ENVF" --fill-gaps; s=$?; printf %s "${RPC_X:-}"; exit $s'

check 'an unknown option is refused before the file is read' 1 '' \
  'RPC_X=from-file' 'load_env_file "$ENVF" --keep; s=$?; printf %s "${RPC_X:-}"; exit $s'

# with-env.sh: the runbooks' replacement for `set -a; source .env`, run
# against a copy of the tree whose contracts/.env is a fixture.
TREE="$WORK/tree"
mkdir -p "$TREE/contracts/script/lib"
cp "$LIB" "$(dirname "$LIB")/deploy-env.sh" "$TREE/contracts/script/lib/"
cp "$(dirname "$(dirname "$LIB")")/with-env.sh" "$TREE/contracts/script/"
wrap_case() {
  local name="$1" want_status="$2" want_out="$3" body="$4"
  shift 4
  printf '%s\n' "$body" > "$TREE/contracts/.env"
  local out status=0
  out="$(cd "$TREE/contracts" && env -i PATH="$PATH" HOME="$WORK" \
    bash script/with-env.sh "$@" 2>"$WORK/stderr")" || status=$?
  if [ "$status" = "$want_status" ] && [ "$out" = "$want_out" ]; then
    echo "ok    $name"
  else
    fails=$((fails + 1))
    echo "FAIL  $name"
    echo "      expected status $want_status, output [$want_out]"
    echo "      got      status $status, output [$out]"
  fi
}

wrap_case 'with-env: the command sees the settings, expanded after the load' 0 'from-file' \
  'RPC_X=from-file' 'printf %s "$RPC_X"'

wrap_case 'with-env: the file is data, never executed' 0 'absent' \
  'RPC_X=$(touch pwned)' 'test -e pwned && printf pwned || printf absent'

wrap_case 'with-env: a refused file runs nothing' 1 '' \
  $'RPC_X=ok\nBASH_ENV=/tmp/x' 'printf ran'

wrap_case 'with-env: the loader state does not reach the command' 0 '' \
  'RPC_X=ok' 'printf %s "${__lenv_baseline:-}"'

wrap_case 'with-env: more than one argument is refused' 2 '' \
  'RPC_X=ok' 'printf' 'ran'

# No interactive mode: an interactive bash would run a prompt hook taken from
# the loaded settings. With no command the wrapper refuses before loading.
wrap_case 'with-env: no command is refused, and no prompt hook runs' 2 '' \
  'PROMPT_COMMAND=touch hook'
if [ -e "$TREE/contracts/hook" ]; then
  fails=$((fails + 1)); echo "FAIL  a prompt hook from .env ran"
else
  echo "ok    no prompt hook from .env ran"
fi

# A refusal names a line, never its content: a pasted secret with a stray `=`
# reads as a name, so neither the name nor the value may reach the terminal.
wrap_case 'with-env: a refused line is not echoed' 1 '' \
  '0xSECRETKEYMATERIAL nope' 'printf ran'
if grep -q SECRETKEYMATERIAL "$WORK/stderr"; then
  fails=$((fails + 1)); echo "FAIL  the refused line's content reached stderr"
else
  echo "ok    the refused line's content stays off stderr"
fi

# Every script that loads a settings file takes the baseline as its first
# statement; the loader refuses the file without it. A script that only warns
# when the load fails would otherwise run on with no settings at all.
CONTRACTS_REAL="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
loaders=0
while IFS= read -r f; do
  case "$f" in */load-env.sh | */deploy-env.sh | *.test.sh) continue ;; esac
  loaders=$((loaders + 1))
  first="$(grep -vE '^[[:space:]]*(#|$)' "$f" | sed -n 1p)"
  case "$first" in
    '__lenv_baseline="$(declare -p '*) ;;
    *) fails=$((fails + 1)); echo "FAIL  ${f#"$CONTRACTS_REAL"/} loads a settings file but its first statement is not the baseline" ;;
  esac
done < <(grep -rlE '^[^#]*(load_env_file|load_deploy_env)[[:space:]]' "$CONTRACTS_REAL/script" --include='*.sh')
if [ "$loaders" -lt 5 ]; then
  fails=$((fails + 1)); echo "FAIL  only $loaders scripts found that load a settings file"
else
  echo "ok    $loaders scripts load a settings file, each checked for the baseline"
fi

# The two incident tools really get their node address from the file, and
# never a signing key. A stub `cast` stands for the network.
INC="$WORK/incident/contracts"
mkdir -p "$INC/script/lib" "$INC/deployments/base-sepolia" "$INC/deployments/arb-sepolia" "$WORK/stub"
cp "$CONTRACTS_REAL"/script/{close-network,stop-sale-venue}.sh "$INC/script/"
cp "$CONTRACTS_REAL"/script/lib/{close-network,stop-sale-venue,load-env}.sh "$CONTRACTS_REAL/script/lib/Deployments.sol" "$INC/script/lib/"
A=0x00000000000000000000000000000000000000aa
printf '{"chainId":84532,"diamond":"%s","ccipMessenger":"%s"}\n' "$A" "$A" > "$INC/deployments/base-sepolia/addresses.json"
printf '{"chainId":421614,"diamond":"%s","ccipMessenger":"%s"}\n' "$A" "$A" > "$INC/deployments/arb-sepolia/addresses.json"
printf '%s\n' BASE_SEPOLIA_RPC_URL=http://from-file ARB_SEPOLIA_RPC_URL=http://from-file ADMIN_PRIVATE_KEY=0x1 > "$INC/.env"
cat > "$WORK/stub/cast" <<'STUB'
#!/usr/bin/env bash
case "$*" in *http://from-file*) ;; *) exit 1 ;; esac
[ -z "${ADMIN_PRIVATE_KEY:-}" ] || { echo key; exit 0; }
case "$*" in *getSwapAdapters*) echo '[]' ;; *laneClosing*) printf 'true\n3\n' ;; *) exit 1 ;; esac
STUB
chmod +x "$WORK/stub/cast"
incident() { # incident <what> <expected line> <script and arguments>
  local what="$1" want="$2" out; shift 2
  out="$(env -u BASE_SEPOLIA_RPC_URL -u ARB_SEPOLIA_RPC_URL -u ADMIN_PRIVATE_KEY PATH="$WORK/stub:$PATH" bash "$INC/script/$1" "${@:2}" 2>&1)" || true
  if grep -qF "$want" <<<"$out" && ! grep -q 'was not loaded' <<<"$out"; then
    echo "ok    $what"
  else
    fails=$((fails + 1)); echo "FAIL  $what"; printf '%s\n' "$out"
  fi
}
incident 'close-network --check reads its node address from the file' 'arb-sepolia is shut off on every other network' close-network.sh arb-sepolia --check
incident 'stop-sale-venue reads its node address from the file' 'none registered' stop-sale-venue.sh base-sepolia

if [ "$fails" -gt 0 ]; then
  echo "$fails load-env case(s) failed." >&2
  exit 1
fi
echo "All load-env cases pass."
