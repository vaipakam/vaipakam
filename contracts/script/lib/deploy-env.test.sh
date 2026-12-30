#!/usr/bin/env bash
# Cases for lib/deploy-env.sh (#5225): the committed settings file, the
# secrets-only .env, and with-env.sh --network. Needs node; no network, no key.
# Run: bash contracts/script/lib/deploy-env.test.sh
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONTRACTS="$(cd "$SCRIPT_DIR/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
fails=0

printf 'ADMIN_ADDRESS=0x4444444444444444444444444444444444444444 # the admin\n' > "$WORK/settings.env"
printf 'ADMIN_PRIVATE_KEY=0xsecret\nBASE_SEPOLIA_RPC_URL=https://p.example/v2/KEY\n' > "$WORK/.env"

# check NAME WANT_STATUS WANT_OUT BODY — runs BODY in a fresh shell with both
# libraries sourced; stderr is kept in $WORK/stderr.
check() {
  local name="$1" want_status="$2" want_out="$3" body="$4" out status=0
  out="$(env -i PATH="$PATH" HOME="$WORK" SCRIPT_DIR="$SCRIPT_DIR" WORK="$WORK" bash -c '
    __lenv_baseline="$(declare -p $(compgen -v) 2>/dev/null)"
    source "$SCRIPT_DIR/lib/load-env.sh"
    source "$SCRIPT_DIR/lib/deploy-env.sh"
    S="$WORK/settings.env"; E="$WORK/.env"
    '"$body" 2>"$WORK/stderr")" || status=$?
  if [ "$status" = "$want_status" ] && [ "$out" = "$want_out" ]; then echo "ok    $name"
  else
    fails=$((fails + 1))
    echo "FAIL  $name"; echo "      expected $want_status [$want_out], got $status [$out]"; sed 's/^/      /' "$WORK/stderr"
  fi
}
# said NAME PATTERN / unsaid NAME PATTERN — what the last case put on stderr.
said() { if grep -q -- "$2" "$WORK/stderr"; then echo "ok    $1"; else fails=$((fails + 1)); echo "FAIL  $1"; fi; }
unsaid() { if grep -q -- "$2" "$WORK/stderr"; then fails=$((fails + 1)); echo "FAIL  $1"; else echo "ok    $1"; fi; }

SHOW='printf "%s|%s|%s" "${ADMIN_ADDRESS:-unset}" "${ADMIN_PRIVATE_KEY:-unset}" "${BASE_SEPOLIA_RPC_URL:-unset}"'
A=0x4444444444444444444444444444444444444444

check 'settings and secrets are both loaded' 0 "$A|0xsecret|https://p.example/v2/KEY" 'load_deploy_env "$S" "$E" && '"$SHOW"
check 'a rehearsal loads no key' 0 "$A|unset|https://p.example/v2/KEY" 'load_deploy_env --secrets-optional "$S" "$E" --drop-key-vars && '"$SHOW"
check 'a missing .env stops a deploy' 1 '' 'load_deploy_env "$S" "$WORK/none"'
check 'a rehearsal may do without a .env' 0 "$A|unset|unset" 'load_deploy_env --secrets-optional "$S" "$WORK/none" --drop-key-vars && '"$SHOW"
check 'a set of networks without a settings file is refused' 1 '' 'load_deploy_env "$WORK/mainnets.settings.env" "$E"'
said  'and the refusal says what is missing' 'mainnets.settings.env not found'

printf 'ADMIN_PRIVATE_KEY=0xsecret\nTREASURY_ADDRESS=0x5555555555555555555555555555555555555555\n' > "$WORK/mixed"
check 'a setting in .env is refused and nothing is loaded' 1 'unset' 'load_deploy_env "$S" "$WORK/mixed"; s=$?; printf %s "${ADMIN_ADDRESS:-unset}"; exit $s'
said  'by its line' 'mixed: line 2: not a secret'
unsaid 'never by name or value' 'TREASURY\|0x5555\|0xsecret'

printf 'ADMIN_PRIVATE_KEY=1\n' > "$WORK/bad"
check 'a key in the settings file is refused' 1 '' 'load_deploy_env "$WORK/bad" "$E"'

check 'a settings file is only for the two sets of networks' 1 '' 'deploy_settings_file devnet'
check 'the testnets have one' 0 "$CONTRACTS/deployments/testnets.settings.env" 'deploy_settings_file testnet'

# with-env.sh, run in a tree whose .env is a fixture and whose scripts are this one's.
mkdir -p "$WORK/tree/contracts"
ln -s "$CONTRACTS/script" "$WORK/tree/contracts/script"
printf 'ADMIN_PRIVATE_KEY=0xsecret\n' > "$WORK/tree/contracts/.env"
with() { (cd "$WORK/tree/contracts" && env -i PATH="$PATH" HOME="$WORK" bash script/with-env.sh "$@" 2>"$WORK/stderr"); }
want="$(sed -n 's/^ADMIN_ADDRESS=//p' "$CONTRACTS/deployments/testnets.settings.env")"
[ -n "$want" ] && [ "$(with --network testnet 'printf %s "$ADMIN_ADDRESS|$ADMIN_PRIVATE_KEY"')" = "$want|0xsecret" ] \
  && echo "ok    with-env --network: the command sees the committed settings and the secrets" \
  || { fails=$((fails + 1)); echo "FAIL  with-env --network"; cat "$WORK/stderr"; }
[ "$(with 'printf %s "${ADMIN_ADDRESS:-unset}"')" = unset ] \
  && echo "ok    with-env without --network loads .env only" || { fails=$((fails + 1)); echo "FAIL  with-env without --network"; }
with --network other 'true'; [ $? = 2 ] \
  && echo "ok    with-env refuses an unknown set" || { fails=$((fails + 1)); echo "FAIL  with-env unknown set"; }

# pause-all-chains.sh reads each chain's settings from the file of its networks.
T="$WORK/pause/contracts"; mkdir -p "$T/script/lib" "$T/deployments/base-sepolia" "$T/deployments/base" "$WORK/bin"
cp "$SCRIPT_DIR/pause-all-chains.sh" "$T/script/"; cp "$SCRIPT_DIR"/lib/{load-env,deploy-env,tied-unpause}.sh "$T/script/lib/"
for c in base-sepolia base; do echo '{"diamond":"0xd1","timelock":"0x71"}' > "$T/deployments/$c/addresses.json"; done
for t in bash dirname basename date mkdir find sort jq cat seq grep sed head tail printf realpath tr cut mktemp rm; do ln -sf "$(command -v "$t")" "$WORK/bin/$t"; done
pause() { # pause CHAIN [NAME=value...] -- ARGS
  local c="$1" e=(); shift; while [ "$1" != -- ]; do e+=("$1"); shift; done; shift
  env -i PATH="${P:-$WORK/bin}" HOME="$WORK" "${e[@]}" bash "$T/script/pause-all-chains.sh" --chains "$c" "$@" 2>&1
}
pcase() { local name="$1" want="$2" pat="$3" out st=0; shift 3; out="$(pause "$@")" || st=$?
  if [ "$st" = "$want" ] && grep -q -- "$pat" <<<"$out"; then echo "ok    $name"
  else fails=$((fails + 1)); echo "FAIL  $name (exit $st)"; sed 's/^/      /' <<<"$out" | tail -8; fi; }
printf 'POST_HANDOVER=1\nUNPAUSE_TIMELOCK_DELAY=172800\nUNPAUSE_TIMELOCK_SALT=0x5a\nPAUSER_ADDRESS=0xsafe\n' > "$T/deployments/testnets.settings.env"
pcase 'unpause without cast stops on a chain its settings call handed over' 1 "'cast' (foundry) is not installed" base-sepolia -- --unpause-calldata
pcase 'an explicit value in the environment wins' 0 'The direct calls above are' base-sepolia POST_HANDOVER=0 -- --unpause-calldata
pcase 'unpause stops when a chain has no settings file' 1 'settings of base could not be read' base -- --unpause-calldata
pcase 'unless the environment says it' 0 'The direct calls above are' base POST_HANDOVER=0 -- --unpause-calldata
pcase 'pause shows the settings file'"'"'s Pauser Safe' 0 'Pauser Safe: 0xsafe' base-sepolia -- --self-test
pcase 'pause never stops on a missing settings file' 0 'diamond  *to=0xd1' base -- --self-test
# Answers a paused Diamond's pause number, and says every other call back.
printf '#!/bin/sh\ncase "$*" in *pauseState*) printf "true\\n1\\n" ;; *) echo "cast:$*" ;; esac\n' > "$WORK/bin/cast"; chmod +x "$WORK/bin/cast"
pcase 'the timelock wait comes from the settings' 0 '0x5a 172800' base-sepolia BASE_SEPOLIA_RPC_URL=stub -- --unpause-calldata
printf 'not a line\n' > "$T/deployments/testnets.settings.env"
pcase 'unpause stops on a settings file that cannot be read' 1 'settings of base-sepolia could not be read' base-sepolia -- --unpause-calldata
pcase 'pause does not' 0 'diamond  *to=0xd1' base-sepolia -- --self-test

[ "$fails" -eq 0 ] || { echo "$fails failure(s)"; exit 1; }
echo "all passed"
