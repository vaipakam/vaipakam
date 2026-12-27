#!/usr/bin/env bash
# The first of the sending machine's two services (README.md): takes one
# request, and gets the tag's code and signed build ready. It holds no key.
#
# Every start reads /var/spool/vaipakam-deploy/request, which the login account
# writes. That text is untrusted: it has to be one deploy tag of a test
# network, and at most one answer about an unfinished line. What it says is
# never printed back.
#
# The tag is checked HERE, by this installed program, before anything of the
# tag's own code runs: its commit has to be on the public main, so it is
# reviewed code. That code then downloads its signed result and refuses it
# unless GitHub signed it for exactly this tag and commit
# (contracts/script/signed-result.mjs), and unpacks the build it carries.
set -euo pipefail
umask 022

REPO_URL="${DEPLOY_REPO_URL:-https://github.com/vaipakam/vaipakam.git}"
SPOOL="${DEPLOY_SPOOL:-/var/spool/vaipakam-deploy}"
HOME_DIR="${DEPLOY_HOME:-/var/lib/vaipakam-deploy}"

# A refusal is also left where the login account can read it (status.sh).
die() { echo "✗ $*" >&2; [ ! -d "$HOME_DIR/public" ] || echo "✗ $*" > "$HOME_DIR/public/refused"; exit 1; }

main() {
  local request="$SPOOL/request" text tag answer extra name run commit
  mkdir -p "$HOME_DIR/runs" "$HOME_DIR/public"
  rm -f "$HOME_DIR/public/refused"
  if [ -L "$request" ] || [ ! -f "$request" ]; then rm -f "$request"; die "there is no request, or it is not a plain file"; fi
  # Taken first and by its own copy, so a second request cannot change this one.
  text=$(head -c 300 "$request" | tr -d '\0'; echo .)
  rm -f "$request"
  { IFS= read -r tag; IFS= read -r answer; IFS= read -r extra; } <<<"$text" || true
  [[ "$tag" =~ ^deploy/testnets-[a-z0-9][a-z0-9.-]{0,60}$ ]] || die "the request does not name a deploy tag of the test networks"
  [ -z "$answer" ] || [[ "$answer" =~ ^line\ [0-9]{1,4}\ (repeat|done)$ ]] || die "the request's second line is not \"line <n> repeat|done\""
  [ "$extra" = . ] || die "the request holds more than a tag and an answer"
  name="${tag#deploy/}"

  exec 9>"$HOME_DIR/lock"
  flock -n 9 || die "a deploy is being sent; ask again when it has stopped"

  run="$HOME_DIR/runs/$name"
  # A run that was prepared keeps its checkout: its journals and records are in
  # there, and going on needs exactly them.
  if [ ! -f "$run/prepared" ]; then
    [ ! -e "$run/sending" ] || die "$name has begun to send but its preparation is not complete: do not start it again"
    rm -rf "${run:?}"
    mkdir -p "$run"
    git clone --quiet --no-checkout "$REPO_URL" "$run/repo"
    commit=$(git -C "$run/repo" rev-parse --verify --quiet "refs/tags/$tag^{commit}") || die "the public repository has no tag $tag"
    git -C "$run/repo" merge-base --is-ancestor "$commit" refs/remotes/origin/main || die "the commit of $tag is not on the public main"
    git -C "$run/repo" checkout --quiet --detach "$commit"
    git -C "$run/repo" submodule --quiet update --init --recursive
    node "$run/repo/contracts/script/signed-result.mjs" fetch "$tag" || die "the signed result of $tag was refused"
    node "$run/repo/contracts/script/signed-result.mjs" unpack "$tag" || die "the signed build of $tag was refused"
    printf '%s\n' "$commit" > "$run/prepared"
  else
    [ "$(git -C "$run/repo" rev-parse HEAD)" = "$(cat "$run/prepared")" ] || die "the checkout of $name is no longer at the commit it was prepared at"
  fi
  printf '%s\n%s\n' "$tag" "$answer" > "$HOME_DIR/accepted.new"
  mv -T "$HOME_DIR/accepted.new" "$HOME_DIR/accepted"
  echo "✓ $tag at $(cat "$run/prepared") is ready to send"
}

main "$@"
