# shellcheck shell=bash
# ── A deploy's settings and its secrets, from two files ───────────────────
#
# Design docs/DesignsAndPlans/DeployRehearsalDesign.md section 18 (#5225).
#
#   deployments/<testnets|mainnets>.settings.env
#       Every value that is no secret: role addresses, network settings,
#       chosen options. Committed, so it is reviewed like code, a rehearsal
#       and the deploy after it read the same one, and the input digest is
#       worked out from it.
#   contracts/.env
#       Secrets only: signing keys, RPC addresses, provider credentials. Never
#       committed. A name that is no secret is refused there, so a setting
#       cannot change on one machine without a review.
#
# Both are read as DATA by `load_env_file` (lib/load-env.sh). The caller
# sources that file and takes `__lenv_baseline` on its first line.
#
# Used by deploy-testnet.sh, deploy-mainnet.sh, deploy-chain.sh, rehearse.sh
# and with-env.sh.

# The physical path: node decides whether a module is the program by it.
DEPLOY_ENV_LIB_DIR="$(cd -P "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"

# deploy_settings_file <testnet|mainnet>: the path of that set's settings file.
deploy_settings_file() {
  case "$1" in
    testnet | mainnet) printf '%s/deployments/%ss.settings.env\n' "$(cd "$DEPLOY_ENV_LIB_DIR/../.." && pwd)" "$1" ;;
    *) echo "Error: a settings file is for testnet or mainnet, not '$1'." >&2; return 1 ;;
  esac
}

# deploy_secrets_file <default .env>: where this machine keeps the secrets. On
# the sending machine (#5225 part 6) systemd decrypts them into a folder only
# the running service can read and names it in CREDENTIALS_DIRECTORY; anywhere
# else they are in the .env.
deploy_secrets_file() {
  if [ -n "${CREDENTIALS_DIRECTORY:-}" ] && [ -f "$CREDENTIALS_DIRECTORY/deploy-secrets" ]; then
    printf '%s/deploy-secrets\n' "$CREDENTIALS_DIRECTORY"
  else
    printf '%s\n' "$1"
  fi
}

# load_deploy_env [--secrets-optional] <settings file> <.env> [load_env_file options]
#   Checks the two files' names against deploy-inputs.json, then loads the
#   settings and after them the secrets. The options go to the secrets file.
#   --secrets-optional lets the .env be absent, for a rehearsal: it signs
#   nothing and may be given its RPC addresses in the environment.
load_deploy_env() {
  local __denv_optional=0 __denv_settings __denv_secrets
  if [ "${1:-}" = "--secrets-optional" ]; then __denv_optional=1; shift; fi
  __denv_settings="$1"; __denv_secrets="$2"; shift 2
  if [ ! -f "$__denv_settings" ]; then
    echo "Error: $__denv_settings not found. It holds this deploy's settings and is committed" >&2
    echo "       with the scripts; a set of networks with no such file cannot be deployed." >&2
    return 1
  fi
  if [ ! -f "$__denv_secrets" ]; then
    if [ "$__denv_optional" = 0 ]; then
      echo "Error: $__denv_secrets not found. Copy .env.example to .env and fill in the keys and RPC addresses." >&2
      return 1
    fi
    node "$DEPLOY_ENV_LIB_DIR/../rehearsal-inputs.mjs" check-files "$__denv_settings" || return 1
    load_env_file "$__denv_settings"
    return
  fi
  node "$DEPLOY_ENV_LIB_DIR/../rehearsal-inputs.mjs" check-files "$__denv_settings" "$__denv_secrets" || return 1
  load_env_file "$__denv_settings" || return 1
  load_env_file "$__denv_secrets" "$@"
}
