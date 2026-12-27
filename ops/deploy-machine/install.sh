#!/usr/bin/env bash
# Sets up the sending machine, or moves it to a newer version of this kit
# (ops/deploy-machine/README.md). Runs as root on a new Ubuntu 24.04 x86
# machine that does nothing else.
#
#   C=<full commit sha on main>
#   curl -fsSL -o install.sh "https://raw.githubusercontent.com/vaipakam/vaipakam/$C/ops/deploy-machine/install.sh"
#   sudo bash install.sh "$C" "<the public ssh key that may log in>"
#   sudo deploy-keys make
#   sudo bash install.sh --close
#
# Download first and run second, so a transfer cut short can never run half a
# script; the body is one function called on the last line for the same
# reason. Safe to run again, except while a deploy is being sent, which it
# refuses.
#
# `--close` is the last step: it takes `sudo` away from every account and
# leaves only the login account `deploy-ask`, which can write a request and
# read what was published. After it, this machine is changed only from the
# provider's console, or replaced.
set -euo pipefail

main() {
  local REPO_URL="https://github.com/vaipakam/vaipakam.git" ROOT=/opt/vaipakam-deploy STATE=/var/lib/vaipakam-deploy SPOOL=/var/spool/vaipakam-deploy
  log() { echo "[deploy-machine] $*"; }
  die() { echo "[deploy-machine] $*" >&2; exit 1; }
  umask 022
  [ "$(id -u)" -eq 0 ] || die "run as root (sudo)"

  if [ "${1:-}" = "--close" ]; then
    [ -f /etc/credstore.encrypted/deploy-secrets ] || die "make the keys first: deploy-keys make"
    [ -s /home/deploy-ask/.ssh/authorized_keys ] || die "deploy-ask has no key to log in with, so closing would lock everyone out"
    local u
    for u in $(getent group sudo adm | cut -d: -f4 | tr ',' ' '); do gpasswd -d "$u" sudo >/dev/null 2>&1 || true; gpasswd -d "$u" adm >/dev/null 2>&1 || true; done
    # Cloud images give their first account sudo by a file, not by a group.
    rm -f /etc/sudoers.d/90-cloud-init-users
    printf 'AllowUsers deploy-ask\nPermitRootLogin no\nPasswordAuthentication no\nKbdInteractiveAuthentication no\nAllowTcpForwarding no\nAllowAgentForwarding no\nX11Forwarding no\n' > /etc/ssh/sshd_config.d/00-vaipakam-deploy.conf
    sshd -t || die "the ssh settings were refused; nothing was restarted"
    systemctl reload ssh
    if grep -rqsE '^[^#]*NOPASSWD' /etc/sudoers /etc/sudoers.d; then die "an account can still use sudo without a password: see /etc/sudoers.d"; fi
    log "closed. Only deploy-ask can log in, and it has no sudo."
    return 0
  fi

  local commit="${1:-}" login_key="${2:-}"
  [[ "$commit" =~ ^[0-9a-f]{40}$ ]] || die "usage: install.sh <full commit sha on main> \"<public ssh key>\" | --close"
  [ "$(uname -m)" = x86_64 ] || die "this has to be an x86 machine: the compiler's output is compared byte by byte with GitHub's"
  local systemd_version
  systemd_version="$(systemctl --version | awk 'NR==1 { print $2 }')"
  [ "${systemd_version%%.*}" -ge 250 ] 2>/dev/null || die "systemd ${systemd_version:-unknown} is too old: encrypted credentials need 250"
  ! systemctl is-active --quiet vaipakam-deploy-send.service || die "a deploy is being sent"

  INSTALL_TMP="$(mktemp -d)"
  trap 'rm -rf "${INSTALL_TMP:?}"' EXIT
  local tmp="$INSTALL_TMP"

  log "packages"
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -q >/dev/null
  apt-get install -y -q git curl ca-certificates jq xz-utils nftables unattended-upgrades >/dev/null
  # The GitHub CLI checks the signed result. Its apt keyring is compared with
  # the SHA-256 GitHub publishes, as the keeper's install.sh does.
  local GH_KEYRING_SHA256=6084d5d7bd8e288441e0e94fc6275570895da18e6751f70f057485dc2d1a811b
  curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o "$tmp/githubcli.gpg"
  echo "$GH_KEYRING_SHA256  $tmp/githubcli.gpg" | sha256sum -c --quiet - || die "the GitHub CLI keyring is not the one this script names"
  install -D -m 644 "$tmp/githubcli.gpg" /etc/apt/keyrings/githubcli-archive-keyring.gpg
  echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" > /etc/apt/sources.list.d/github-cli.list
  apt-get update -q >/dev/null
  apt-get install -y -q gh >/dev/null

  # One version, named here with its digest, so a download is compared with
  # reviewed text and not with a list from the same server. Moving it is a
  # reviewed change of these two lines (nodejs.org/dist/<version>/SHASUMS256.txt).
  local NODE_VERSION=v22.24.0 NODE_SHA256=d97f6cf3dcda8aac8401ffc168b0e6b6debb387a10816752e40e4bc88de33fa2
  local node_file="node-$NODE_VERSION-linux-x64.tar.xz"
  log "Node $NODE_VERSION"
  curl -fsSL "https://nodejs.org/dist/$NODE_VERSION/$node_file" -o "$tmp/$node_file"
  echo "$NODE_SHA256  $tmp/$node_file" | sha256sum -c --quiet - || die "the Node download is not the one this script names"
  tar -xJf "$tmp/$node_file" -C "$tmp" --no-same-owner "${node_file%.tar.xz}/bin/node"
  install -m 755 "$tmp/${node_file%.tar.xz}/bin/node" /usr/local/bin/node

  log "the kit at $commit"
  git clone --quiet --filter=blob:none --no-checkout "$REPO_URL" "$tmp/repo"
  git -C "$tmp/repo" merge-base --is-ancestor "$commit" refs/remotes/origin/main 2>/dev/null || die "commit $commit is not on main: only reviewed code is installed"
  mkdir "$tmp/kit"
  git -C "$tmp/repo" archive "$commit" ops/deploy-machine .github/actions/setup-foundry/action.yml | tar -x --no-same-owner -C "$tmp/kit"
  local from="$tmp/kit/ops/deploy-machine" action="$tmp/kit/.github/actions/setup-foundry/action.yml"

  # The project's one Foundry version and its digest, from the one place that
  # names them.
  local forge_version forge_sha
  forge_version="$(sed -n 's/^    default: \(v[0-9.]*\)$/\1/p' "$action")"
  forge_sha="$(sed -n "s/^ *$forge_version) sha=\([0-9a-f]\{64\}\) ;;\$/\1/p" "$action")"
  [ -n "$forge_version" ] && [ -n "$forge_sha" ] || die "the commit names no Foundry version with a digest"
  log "Foundry $forge_version"
  curl -fsSL "https://github.com/foundry-rs/foundry/releases/download/$forge_version/foundry_${forge_version}_linux_amd64.tar.gz" -o "$tmp/foundry.tar.gz"
  echo "$forge_sha  $tmp/foundry.tar.gz" | sha256sum -c --quiet - || die "the Foundry download does not match its digest"
  mkdir "$tmp/foundry"
  tar -xzf "$tmp/foundry.tar.gz" -C "$tmp/foundry" --no-same-owner
  install -m 755 "$tmp/foundry/forge" "$tmp/foundry/cast" /usr/local/bin/

  log "accounts and folders"
  getent passwd vaipakam-deploy >/dev/null || useradd --system --home-dir "$STATE" --shell /usr/sbin/nologin vaipakam-deploy
  getent passwd deploy-ask >/dev/null || useradd --create-home --shell /bin/bash deploy-ask
  passwd --quiet --lock deploy-ask
  install -d -o vaipakam-deploy -g vaipakam-deploy -m 711 "$STATE"
  install -d -o vaipakam-deploy -g vaipakam-deploy -m 700 "$STATE/runs"
  install -d -o vaipakam-deploy -g vaipakam-deploy -m 755 "$STATE/public"
  # The login account may only put a file here; it cannot list it.
  install -d -o vaipakam-deploy -g deploy-ask -m 730 "$SPOOL"
  if [ -n "$login_key" ]; then
    [[ "$login_key" =~ ^(ssh-ed25519|ecdsa-sha2-nistp256|sk-ssh-ed25519@openssh\.com)\ [A-Za-z0-9+/=]+(\ [^\"]*)?$ ]] || die "that is not a public ssh key"
    install -d -o deploy-ask -g deploy-ask -m 700 /home/deploy-ask/.ssh
    printf '%s\n' "$login_key" > /home/deploy-ask/.ssh/authorized_keys
    chown deploy-ask:deploy-ask /home/deploy-ask/.ssh/authorized_keys
    chmod 600 /home/deploy-ask/.ssh/authorized_keys
  fi

  log "programs and services"
  install -d -m 755 "$ROOT"
  install -m 755 "$from/prepare.sh" "$from/send.sh" "$from/keys.sh" "$ROOT/"
  install -m 755 "$from/request.sh" /usr/local/bin/deploy-request
  install -m 755 "$from/status.sh" /usr/local/bin/deploy-status
  ln -sfn "$ROOT/keys.sh" /usr/local/sbin/deploy-keys
  install -m 644 "$from"/vaipakam-deploy.path "$from"/vaipakam-deploy-*.service /etc/systemd/system/
  echo "$commit" > "$ROOT/SOURCE_COMMIT"

  # No core dumps, no tracing of another process, and no reading of another
  # account's command lines: a hand line's `cast send` carries its key in its
  # arguments while it runs.
  printf 'kernel.core_pattern=|/bin/false\nfs.suid_dumpable=0\nkernel.yama.ptrace_scope=2\nkernel.dmesg_restrict=1\n' > /etc/sysctl.d/90-vaipakam-deploy.conf
  sysctl --quiet --system >/dev/null
  printf '* hard core 0\nroot hard core 0\n' > /etc/security/limits.d/90-vaipakam-deploy.conf
  getent group proc >/dev/null || groupadd --system proc
  install -d /etc/systemd/system/systemd-logind.service.d
  printf '[Service]\nSupplementaryGroups=proc\n' > /etc/systemd/system/systemd-logind.service.d/proc.conf
  sed -i '/^proc \/proc /d' /etc/fstab
  echo "proc /proc proc nosuid,nodev,noexec,hidepid=invisible,gid=$(getent group proc | cut -d: -f3) 0 0" >> /etc/fstab
  mount -o remount /proc
  # Swap could write a key to the disk.
  swapoff -a
  sed -i '/\sswap\s/d' /etc/fstab

  log "firewall: in for the login only, out for https, names and time only"
  cat > /etc/nftables.conf <<'NFT'
#!/usr/sbin/nft -f
flush ruleset
table inet vaipakam_deploy {
  chain input {
    type filter hook input priority 0; policy drop;
    ct state established,related accept
    iif lo accept
    ip protocol icmp accept
    ip6 nexthdr icmpv6 accept
    udp sport 67 udp dport 68 accept
    tcp dport 22 accept
  }
  chain forward { type filter hook forward priority 0; policy drop; }
  chain output {
    type filter hook output priority 0; policy drop;
    ct state established,related accept
    oif lo accept
    ip protocol icmp accept
    ip6 nexthdr icmpv6 accept
    udp dport { 53, 67, 123 } accept
    tcp dport { 53, 443 } accept
    # Ubuntu's package mirrors.
    meta skuid { root, _apt } tcp dport 80 accept
    # The provider's own disk service, for root only.
    meta skuid root ip daddr 169.254.0.0/16 accept
  }
}
NFT
  nft -c -f /etc/nftables.conf || die "the firewall rules were refused"
  systemctl daemon-reload
  systemctl enable --quiet nftables
  systemctl restart nftables

  # What the login account must not be able to do is tried, not assumed.
  log "checks as deploy-ask"
  local as=(runuser -u deploy-ask --)
  ! "${as[@]}" cat /proc/1/cmdline >/dev/null 2>&1 || die "deploy-ask can read another account's processes"
  ! "${as[@]}" ls "$STATE/runs" >/dev/null 2>&1 || die "deploy-ask can read the runs"
  ! "${as[@]}" ls /etc/credstore.encrypted/ >/dev/null 2>&1 || [ ! -f /etc/credstore.encrypted/deploy-secrets ] || ! "${as[@]}" cat /etc/credstore.encrypted/deploy-secrets >/dev/null 2>&1 || die "deploy-ask can read the encrypted keys"
  ! "${as[@]}" sudo -n true >/dev/null 2>&1 || die "deploy-ask can use sudo"
  [ -z "$(id -nG deploy-ask | tr ' ' '\n' | grep -vx deploy-ask)" ] || die "deploy-ask is in another group"
  systemctl enable --quiet --now vaipakam-deploy.path
  log "ready at $commit. Next, once: deploy-keys make; then install.sh --close"
}

main "$@"
