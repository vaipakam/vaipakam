#!/usr/bin/env bash
# The status branch, read and written in one place (#4430).
#
#   status-branch.sh read    <remote> <branch> <dir>
#   status-branch.sh publish <remote> <branch> <files dir> <commit body>
#
# Whether the branch exists is asked of the remote and is one of three
# answers: it does, it does not, or the remote did not say. Only "does not"
# starts a history; "did not say" fails, here and so in the job, because the
# differences the last run confirmed would otherwise be forgotten. Neither
# command ever replaces the branch: publish adds one commit to the head it
# read, and a push the remote refuses fails.
#
# GIT_AUTH_HEADER, when set, is sent as the request's extra header (publish).
set -euo pipefail

cmd="${1:?read or publish}"; remote="${2:?remote}"; branch="${3:?branch}"; dir="${4:?folder}"
attempts="${STATUS_BRANCH_ATTEMPTS:-3}"
pause="${STATUS_BRANCH_PAUSE_SECONDS:-5}"

remote_git() {
  if [ -n "${GIT_AUTH_HEADER:-}" ]; then
    GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=http.extraheader GIT_CONFIG_VALUE_0="$GIT_AUTH_HEADER" git "$@"
  else
    git "$@"
  fi
}

# Prints `present` or `absent`; fails when the remote gave neither answer.
branch_state() {
  local i code
  for ((i = 1; i <= attempts; i++)); do
    code=0
    remote_git ls-remote --quiet --exit-code --heads "$remote" "refs/heads/$branch" > /dev/null || code=$?
    case "$code" in
      0) echo present; return 0 ;;
      2) echo absent; return 0 ;;
    esac
    [ "$i" -lt "$attempts" ] && sleep "$pause"
  done
  echo "The remote did not say whether $branch exists." >&2
  return 1
}

state="$(branch_state)"
case "$cmd" in
  read)
    if [ "$state" = absent ]; then
      mkdir -p "$dir"
      echo "No previous status: $branch does not exist (first run)."
    else
      remote_git clone --quiet --depth 1 --branch "$branch" "$remote" "$dir"
      echo "Previous status read from $branch."
    fi
    ;;
  publish)
    body="${5:?commit body}"
    [ -f "$dir/summary.json" ] || { echo "There is no summary.json to publish." >&2; exit 1; }
    src="$(cd "$dir" && pwd)"
    work="$(mktemp -d)"
    trap 'rm -rf "$work"' EXIT
    git init --quiet "$work"
    cd "$work"
    git remote add origin "$remote"
    if [ "$state" = present ]; then
      remote_git fetch --quiet --depth 1 origin "$branch"
      git checkout --quiet -B "$branch" FETCH_HEAD
      git rm --quiet -r --ignore-unmatch . > /dev/null
    else
      git checkout --quiet --orphan "$branch"
    fi
    cp "$src"/*.json .
    git add -A
    if git diff --cached --quiet; then
      echo "Status unchanged."
      exit 0
    fi
    git -c user.name='github-actions[bot]' -c user.email='41898282+github-actions[bot]@users.noreply.github.com' \
      commit --quiet -m "Chain checker status" -m "$body"
    remote_git push --quiet origin "HEAD:refs/heads/$branch"
    echo "Published to $branch."
    ;;
  *) echo "unknown command $cmd" >&2; exit 2 ;;
esac
