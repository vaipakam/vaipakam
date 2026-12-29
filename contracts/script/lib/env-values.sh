#!/usr/bin/env bash
# env-values.sh ENV_FILE... -- NAME... — prints each named variable as the
# deploy resolves it: the files read in order by the deploy loader
# (load-env.sh) over this process's environment, key variables dropped. Output
# is NUL-separated name/value pairs, only for names that are set. Used by
# deploy-plan.mjs so the plan and the deploy share one env parser (#3891).
# Exit 3: the loader could not be sourced; 4: the loader refused a file.
__lenv_baseline="$(declare -p $(compgen -v) 2>/dev/null)"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=load-env.sh
source "$SCRIPT_DIR/lib/load-env.sh" || exit 3
while [ $# -gt 0 ] && [ "$1" != -- ]; do
  load_env_file "$1" --drop-key-vars >&2 || exit 4
  shift
done
shift
for n in "$@"; do
  if [ -n "${!n+set}" ]; then printf '%s\0%s\0' "$n" "${!n}"; fi
done
