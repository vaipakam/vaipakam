#!/usr/bin/env bash
# Makes the sending machine's keys and keeps them encrypted (README.md). Runs
# as root, once, on the machine.
#
#   deploy-keys make            new deployer, admin and plan caller keys, and
#                               the node addresses, asked for one at a time.
#                               Prints the three ADDRESSES and nothing else.
#   deploy-keys rpc             asks for the node addresses again
#   deploy-keys addresses       prints the three addresses again
#   deploy-keys backup admin|plan-caller
#                               shows one key once, on this terminal only, to
#                               be written down and kept offline
#
# The one file it writes is /etc/credstore.encrypted/deploy-secrets, encrypted
# by systemd-creds with this machine's own key (its TPM's too, where it has
# one). The plain text only ever exists in memory: in a root-only folder under
# /run, removed when this program ends. No key is an argument of a program,
# because any user may read those.
set -euo pipefail
umask 077

STORE="${DEPLOY_STORE:-/etc/credstore.encrypted/deploy-secrets}"
CAST="${DEPLOY_CAST:-/usr/local/bin/cast}"
RPCS=(BASE_SEPOLIA_RPC_URL ARB_SEPOLIA_RPC_URL BNB_TESTNET_RPC_URL)
ADDRESSES="${DEPLOY_ADDRESSES:-/etc/vaipakam-deploy/addresses}"
TMP=""

die() { echo "✗ $*" >&2; exit 1; }
value() { sed -n "s/^$1=//p" "$TMP/plain"; }
open_store() {
  [ -f "$STORE" ] || die "there are no keys here yet: deploy-keys make"
  systemd-creds decrypt --name=deploy-secrets "$STORE" "$TMP/plain"
}
save_store() {
  mkdir -p "$(dirname "$STORE")"
  systemd-creds encrypt --name=deploy-secrets "$TMP/plain" "$TMP/sealed"
  # Read back before the old one is replaced.
  systemd-creds decrypt --name=deploy-secrets "$TMP/sealed" - | cmp -s - "$TMP/plain" || die "the encrypted file does not read back; nothing was changed"
  install -m 600 "$TMP/sealed" "$STORE.new"
  mv -T "$STORE.new" "$STORE"
}
# new_key NAME — a new key into the plain file, its address into the list.
new_key() {
  local made
  made=$("$CAST" wallet new --json | jq -er 'if type == "object" then .data else . end | if type == "array" then .[0] else . end | "\(.private_key) \(.address)"') || die "cast did not make a key"
  [[ "$made" =~ ^0x[0-9a-fA-F]{64}\ 0x[0-9a-fA-F]{40}$ ]] || die "cast answered in a form this program does not know"
  printf '%s_PRIVATE_KEY=%s\n' "$1" "${made% *}" >> "$TMP/plain"
  printf '%s_ADDRESS=%s\n' "$1" "${made#* }" >> "$TMP/addresses"
}
ask_rpcs() {
  local n url
  for n in "${RPCS[@]}"; do
    read -rsp "$n (not shown while you type): " url; echo
    [[ "$url" =~ ^https://[^[:space:]]+$ ]] || die "$n is not an https address"
    printf '%s=%s\n' "$n" "$url" >> "$TMP/plain"
  done
}

main() {
  local role
  [ "$(id -u)" -eq 0 ] || die "run as root"
  # /run is memory, never the disk.
  TMP=$(mktemp -d "${DEPLOY_TMP:-/run}/deploy-keys.XXXXXX")
  trap 'rm -rf "${TMP:?}"' EXIT
  case "${1:-}" in
    make)
      [ ! -e "$STORE" ] || die "this machine has keys already; they are never replaced by this program"
      for role in DEPLOYER ADMIN PLAN_CALLER; do new_key "$role"; done
      ask_rpcs
      save_store
      install -D -m 644 "$TMP/addresses" "$ADDRESSES"
      cat "$ADDRESSES"
      echo "Now: deploy-keys backup admin, then deploy-keys backup plan-caller, and keep both offline."
      ;;
    rpc)
      open_store
      grep _PRIVATE_KEY= "$TMP/plain" > "$TMP/keys"
      mv "$TMP/keys" "$TMP/plain"
      ask_rpcs
      save_store
      echo "✓ the node addresses are replaced"
      ;;
    addresses) cat "$ADDRESSES" ;;
    backup)
      case "${2:-}" in admin) role=ADMIN ;; plan-caller) role=PLAN_CALLER ;; *) die "backup admin | backup plan-caller" ;; esac
      [ -t 1 ] || die "a key is shown on a terminal only, never into a file or a pipe"
      open_store
      echo "Write this down, keep it offline, then press Enter: the screen is cleared."
      value "${role}_PRIVATE_KEY"
      read -rs
      clear
      ;;
    *) die "usage: deploy-keys make | rpc | addresses | backup admin|plan-caller" ;;
  esac
}

main "$@"
