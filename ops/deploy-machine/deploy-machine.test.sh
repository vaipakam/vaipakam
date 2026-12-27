#!/usr/bin/env bash
# The sending machine's request, preparation and sending (README.md), against a
# repository made here and stand-ins for the programs of the tag's checkout.
# No key, no network, no systemd.
#
#   bash ops/deploy-machine/deploy-machine.test.sh
set -uo pipefail
KIT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
W=$(mktemp -d)
trap 'rm -rf "${W:?}"' EXIT
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.org GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.org
export DEPLOY_SPOOL="$W/spool" DEPLOY_HOME="$W/home" DEPLOY_REPO_URL="$W/origin"
mkdir -p "$DEPLOY_SPOOL" "$DEPLOY_HOME" "$W/cred"
fails=0
ok() { echo "ok    $1"; }
bad() { echo "FAIL  $1"; fails=$((fails + 1)); }
# expect RC PATTERN WHAT — the last command's exit code and output.
expect() { if [ "$RC" -eq "$1" ] && grep -q -- "$2" <<<"$OUT"; then ok "$3"; else bad "$3 (rc $RC): $(tail -2 <<<"$OUT")"; fi; }
ask() { OUT=$(bash "$KIT/request.sh" "$@" 2>&1); RC=$?; }
prepare() { OUT=$(bash "$KIT/prepare.sh" 2>&1); RC=$?; }
send() { OUT=$(CREDENTIALS_DIRECTORY="$W/cred" bash "$KIT/send.sh" 2>&1); RC=$?; }

# The repository: the two programs of the checkout are stand-ins that note
# their arguments.
G=(git -C "$W/origin")
git init -q -b main "$W/origin"
mkdir -p "$W/origin/contracts/script" "$W/origin/contracts/deployments"
echo '{}' > "$W/origin/contracts/deployments/a.json"
cat > "$W/origin/contracts/script/signed-result.mjs" <<'M'
import { appendFileSync } from 'node:fs';
appendFileSync(process.env.STUB_LOG, `signed-result ${process.argv.slice(2).join(' ')}\n`);
if (process.env.STUB_UNSIGNED) { console.error('  ✗ signed result: the signature does not cover this file'); process.exit(1); }
M
cat > "$W/origin/contracts/script/run-deploy.mjs" <<'M'
import { appendFileSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
const a = process.argv.slice(2);
appendFileSync(process.env.STUB_LOG, `run-deploy ${a.join(' ')}\n`);
appendFileSync(process.env.STUB_LOG, `home holds ${readdirSync(process.env.HOME).length}\n`);
writeFileSync(`${process.env.HOME}/left`, '');
const state = a[a.indexOf('--state') + 1];
mkdirSync(state, { recursive: true });
writeFileSync(`${state}/progress.jsonl`, `${process.env.STUB_LEAK ?? 'line 1 done'}\n`);
console.log('→ line 1: step base-sepolia preflight');
process.exit(Number(process.env.STUB_EXIT ?? 0));
M
# The real search for secrets, reached through the real loader.
REPO="$(cd "$KIT/../.." && pwd)"
cp -R "$REPO/contracts/script/lib" "$W/origin/contracts/script/lib"
cp "$REPO/contracts/script/with-env.sh" "$W/origin/contracts/script/"
for f in "$REPO"/contracts/script/*.mjs; do case "${f##*/}" in signed-result.mjs | run-deploy.mjs) ;; *) cp "$f" "$W/origin/contracts/script/" ;; esac; done
cp "$REPO/contracts/deploy-inputs.json" "$W/origin/contracts/"
cp "$REPO/contracts/deployments/testnets.settings.env" "$W/origin/contracts/deployments/"
"${G[@]}" add -A && "${G[@]}" commit -qm good && "${G[@]}" tag deploy/testnets-good
"${G[@]}" checkout -qb side && "${G[@]}" commit -q --allow-empty -m side && "${G[@]}" tag deploy/testnets-side && "${G[@]}" checkout -q main
export STUB_LOG="$W/stub.log"; : > "$STUB_LOG"
KEY=0x$(printf 'ab12%.0s' {1..16})
printf 'DEPLOYER_PRIVATE_KEY=%s\nADMIN_PRIVATE_KEY=0x%s\nBASE_SEPOLIA_RPC_URL=https://node.example/v2/ONLYFORTHISTESTKEY1\n' "$KEY" "$(printf 'cd34%.0s' {1..16})" > "$W/cred/deploy-secrets"

for t in main v1.0.0 deploy/mainnets-a 'deploy/testnets-a b' deploy/testnets-../x 'deploy/testnets-A' ''; do ask "$t"; expect 2 usage "a request for \"$t\" is not written"; done
ask deploy/testnets-good "line 3 skip"; expect 2 "the answer is" "an answer that is neither repeat nor done is not written"
prepare; expect 1 "there is no request" "with no request nothing starts"

raw() { printf "$1" > "$DEPLOY_SPOOL/request"; prepare; }
raw 'deploy/mainnets-good\n\n'; expect 1 "test networks" "a main network's tag is refused by the machine too"
raw 'deploy/testnets-good\nline 1 repeat; id\n'; expect 1 "second line" "an answer with more in it is refused"
raw 'deploy/testnets-good\n\nmore\n'; expect 1 "more than" "a longer request is refused"
grep -q "id" <<<"$OUT" && bad "the request's text is printed back" || ok "a refused request is not printed back"
ln -s "$W/cred/deploy-secrets" "$DEPLOY_SPOOL/request"; prepare; expect 1 "not a plain file" "a link is refused"
[ -s "$W/cred/deploy-secrets" ] && ok "what the link named is untouched" || bad "the link's target is gone"
raw 'deploy/testnets-none\n\n'; expect 1 "no tag" "a tag the public repository does not have is refused"
raw 'deploy/testnets-side\n\n'; expect 1 "not on the public main" "a tag on a commit outside main is refused"
[ ! -s "$STUB_LOG" ] && ok "none of a refused tag's code has run" || bad "code ran: $(cat "$STUB_LOG")"
grep -q "not on the public main" "$DEPLOY_HOME/public/refused" && ok "the reason is there to read" || bad "no reason was left"
ask deploy/testnets-good; STUB_UNSIGNED=1 prepare; expect 1 "signed result of" "an unsigned tag is refused"
[ ! -f "$DEPLOY_HOME/accepted" ] && ok "a refused request is never accepted" || bad "accepted all the same"

send; expect 1 "no accepted request" "the sender starts nothing by itself"
ask deploy/testnets-good; prepare; expect 0 "is ready to send" "a signed tag on main is prepared"
echo kept > "$DEPLOY_HOME/runs/testnets-good/repo/contracts/deployments/a.json"
STUB_EXIT=3 send; expect 3 "a line did not finish" "a line that did not finish stops the run"
[ -f "$DEPLOY_HOME/public/testnets-good/state/progress.jsonl" ] && [ -f "$DEPLOY_HOME/public/testnets-good/status.log" ] && ok "a stopped run publishes its records" || bad "nothing was published: $(cat "$DEPLOY_HOME/runs/testnets-good/publish.log")"
send; expect 1 "no accepted request" "after a stop nothing goes on by itself"
ask deploy/testnets-good "line 1 repeat"; prepare; expect 0 "is ready to send" "the same tag is taken up again"
[ "$(cat "$DEPLOY_HOME/runs/testnets-good/repo/contracts/deployments/a.json")" = kept ] && ok "its records are kept" || bad "its checkout was made again"
send; expect 0 "every line is done" "the run goes on to its end"
grep -q 'run-deploy run --tag deploy/testnets-good --state .* --answer line 1 repeat' "$STUB_LOG" && ok "the answer reaches the sending program" || bad "$(cat "$STUB_LOG")"
rm -rf "$DEPLOY_HOME/public/testnets-good"
ask deploy/testnets-good; prepare
STUB_LEAK="key $KEY" send; expect 1 "nothing was published" "records that hold a key are not published"
grep -q DEPLOYER_PRIVATE_KEY "$DEPLOY_HOME/runs/testnets-good/publish.log" && ok "the search names which value it found" || bad "$(tail -3 "$DEPLOY_HOME/runs/testnets-good/publish.log")"
[ ! -e "$DEPLOY_HOME/public/testnets-good" ] && ! grep -rq "${KEY#0x}" "$DEPLOY_HOME/public" && ok "no key is in what can be read" || bad "a key is readable"
ask deploy/testnets-good; (exec 9>"$DEPLOY_HOME/lock"; flock -n 9; prepare; expect 1 "a deploy is being sent" "a request during a deploy is refused"; exit "$fails") || fails=$?
OUT=$(bash "$KIT/send.sh" 2>&1); RC=$?; expect 1 "systemd service only" "the sender refuses to run outside its service"

if command -v systemd-analyze >/dev/null; then
  mkdir "$W/units"; cp "$KIT"/*.service "$KIT"/*.path "$W/units/"
  # Only what it says about our own units: this computer's other units have
  # complaints of their own. The programs are not installed here.
  said() { systemd-analyze verify "$W"/units/* 2>&1 | grep vaipakam-deploy | grep -v 'is not executable: No such file'; }
  OUT=$(said); [ -z "$OUT" ] && ok "systemd accepts the units" || bad "units: $OUT"
  echo 'NoSuchKey=1' >> "$W/units/vaipakam-deploy-send.service"
  said | grep -q NoSuchKey && ok "a mistake in a unit is seen" || bad "a mistake in a unit goes unseen"
fi
grep -L 'LoadCredential' "$KIT"/*.service | grep -q prepare && ok "the preparation is handed no key" || bad "the preparation is handed a key"
[ "$(grep -c '^home holds' "$STUB_LOG")" -ge 2 ] && ! grep '^home holds' "$STUB_LOG" | grep -qv '^home holds 0$' && ok "every sending starts with an empty home" || bad "a sending found a used home"

[ "$fails" -eq 0 ] && echo "All sending machine cases pass." || { echo "$fails case(s) failed."; exit 1; }
