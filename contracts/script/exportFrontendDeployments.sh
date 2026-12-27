#!/usr/bin/env bash
#
# exportFrontendDeployments.sh — single-target deployment-artifact sync.
#
# Writes the consolidated `deployments.json` (every per-chain
# `contracts/deployments/<chain-slug>/addresses.json` folded into one
# object keyed by `chainId`) into the `@vaipakam/contracts` workspace
# package. Every consumer in the monorepo — apps/{app,www} for
# the React surfaces, apps/{keeper,indexer,agent} for the Cloudflare
# Workers — imports from `@vaipakam/contracts/deployments`, so this
# single write reaches everything.
#
# (Pre-Stage-3 this script also wrote a duplicate copy into
# `ops/hf-watcher/src/deployments.json`. After the Stage 3 Worker
# split — see `docs/DesignsAndPlans/Stage3WorkerSplitPlan.md` —
# the three new Workers all import the same `@vaipakam/contracts`
# bundle the frontend reads, so the dual-write target is gone.)
#
# Companion to `exportFrontendAbis.sh`: that script syncs per-facet
# *interfaces* (function selectors, struct shapes); this one syncs
# the per-chain *deployed addresses* needed to talk to those
# interfaces.
#
# Why a consolidated single file (not per-chain imports):
#   - One JSON import per consumer, one typed lookup, one provenance stamp.
#   - Chain IDs are guaranteed unique by EIP-155 so the top-level key
#     is a stable index. A redeploy on chain N rewrites only that
#     chain's stanza in the merged output.
#   - The contracts side keeps its per-chain directory layout — every
#     deploy script writes to its own `<chain-slug>/addresses.json` so
#     parallel deploys to different chains never conflict. This export
#     step is the merge boundary.
#
# Usage:
#   bash contracts/script/exportFrontendDeployments.sh
#       # auto-detects CONTRACTS_PKG_DIR=../packages/contracts
#
#   CONTRACTS_PKG_DIR=/abs/path \
#     bash contracts/script/exportFrontendDeployments.sh
#
# When to run:
#   - After every contract deploy / redeploy on any chain.
#   - When a new `contracts/deployments/<chain>/` directory appears.
#   - Alongside `exportFrontendAbis.sh` if facet selectors also changed.
#
# What it does NOT do:
#   - Doesn't commit anything. Review with
#     `git diff packages/contracts/src/deployments.json` and commit
#     alongside the deploy artifacts.
#   - Doesn't run any deploy script. It only reads what the deploy
#     scripts already wrote.
#   - Doesn't synthesize zero-address sentinels for missing fields.
#     A chain's stanza only carries the keys present in its
#     `addresses.json` — consumers narrow on the
#     `isCanonicalVPFI` / `isCanonicalReward` discriminators.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONTRACTS_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

# Default workspace layout: monorepo at /work/vaipakam, deployments
# bundle at /work/vaipakam/packages/contracts/src/deployments.json
# (Stage 1b moved the bundle into the @vaipakam/contracts workspace
# package so every app shares one copy). Operators with custom
# layouts override CONTRACTS_PKG_DIR.
CONTRACTS_PKG_DIR="${CONTRACTS_PKG_DIR:-$CONTRACTS_DIR/../packages/contracts}"

if [ ! -d "$CONTRACTS_PKG_DIR" ]; then
  echo "Error: contracts package dir not found at: $CONTRACTS_PKG_DIR" >&2
  echo "" >&2
  echo "Override the path:" >&2
  echo "  CONTRACTS_PKG_DIR=/abs/path bash contracts/script/exportFrontendDeployments.sh" >&2
  exit 1
fi

CONTRACTS_PKG_DIR="$(cd "$CONTRACTS_PKG_DIR" && pwd)"
DEPLOYMENTS_DIR="$CONTRACTS_DIR/deployments"
# A deploy rehearsal (#3891) folds its OWN records, in its scratch folder; its
# driver points CONTRACTS_PKG_DIR at a scratch copy of the package as well.
if [ "${VAIPAKAM_REHEARSAL:-}" = 1 ]; then
  case "${VAIPAKAM_REHEARSAL_ROOT:-}" in
    deployments/.forge-test/rehearsal/?*) : ;;
    *) echo "Error: a rehearsal export needs VAIPAKAM_REHEARSAL_ROOT under deployments/.forge-test/rehearsal/" >&2; exit 1 ;;
  esac
  case "/$VAIPAKAM_REHEARSAL_ROOT/" in */../*) echo "Error: VAIPAKAM_REHEARSAL_ROOT has a '..' segment" >&2; exit 1 ;; esac
  DEPLOYMENTS_DIR="$CONTRACTS_DIR/$VAIPAKAM_REHEARSAL_ROOT"
  case "$CONTRACTS_PKG_DIR/" in
    "$DEPLOYMENTS_DIR"/*) : ;;
    *) echo "Error: a rehearsal export writes only inside its scratch folder (CONTRACTS_PKG_DIR)" >&2; exit 1 ;;
  esac
fi
FRONTEND_OUT_DIR="$CONTRACTS_PKG_DIR/src"

# ── Provenance snapshot — after the OUTPUT PATHS are resolved, before any write ──
# (#1490, and Codex #1495 r7 P2 for the placement.) The exclusion has to name
# this run's ACTUAL output, so the snapshot cannot be taken before the output
# directory is known: a hard-coded default silently excluded the wrong path
# whenever an operator overrode it, counting the real output as source drift
# and recreating the false-dirty stamp for exactly the people who customise.
#
# It still precedes every write — resolving a path is not writing to it — so
# the ordering property #1490 is about is unaffected.
#
# Excludes ONLY what this script writes. NEVER the enclosing directory: doing
# that also hides the tracked TEMPLATE that is consumed to produce the output,
# which turns a real uncommitted edit into a clean reading (r6/r7 found that
# same mistake in three separate scripts).
FRONTEND_OUT_FILE="$FRONTEND_OUT_DIR/deployments.json"
FRONTEND_SOURCE_FILE="$FRONTEND_OUT_DIR/_deployments_source.json"
_PROV_ROOT="$(cd "$CONTRACTS_DIR/.." && pwd)"
TREE_COMMIT_AT_START="$(git -C "$_PROV_ROOT" rev-parse HEAD 2>/dev/null || echo 'unknown')"
TREE_DIRTY_AT_START=""
# A path that did not start with the repo root is OUTSIDE the repository, and
# an absolute path is not a valid repo pathspec — git exits 128, which this
# negated call with discarded stderr would silently read as "dirty" forever
# (Codex #1495 r8 P2). Nothing outside the repo can be working-tree drift, so
# there is simply nothing to exclude in that case.
_prov_excl() {
  local abs="$1"
  case "$abs" in
    "$_PROV_ROOT"/*) printf '%s' ":(exclude)${abs#"$_PROV_ROOT"/}" ;;
    *) : ;;
  esac
}
# Built as an ARRAY so an omitted exclusion contributes NO argument
# (Codex #1495 r9 P2). Filtering the VALUE was not enough: a quoted
# command substitution that expands to nothing still passes an EMPTY
# argument, git rejects it with "empty string is not a valid pathspec",
# and this negated call with discarded stderr turned that into a
# permanent "(dirty)" — reproduced end-to-end from a clean tree.
_prov_paths=(.)
_prov_e="$(_prov_excl "$FRONTEND_OUT_FILE")"; [ -n "$_prov_e" ] && _prov_paths+=("$_prov_e")
_prov_e="$(_prov_excl "$FRONTEND_SOURCE_FILE")"; [ -n "$_prov_e" ] && _prov_paths+=("$_prov_e")
if ! git -C "$_PROV_ROOT" diff --quiet HEAD -- "${_prov_paths[@]}" 2>/dev/null; then
  TREE_DIRTY_AT_START=" (dirty)"
fi

if [ ! -d "$DEPLOYMENTS_DIR" ]; then
  echo "Error: contracts deployments dir not found: $DEPLOYMENTS_DIR" >&2
  exit 1
fi
if [ ! -d "$FRONTEND_OUT_DIR" ]; then
  echo "Error: contracts package src dir not found: $FRONTEND_OUT_DIR" >&2
  echo "Expected packages/contracts/src/ to exist." >&2
  exit 1
fi

if ! command -v python3 >/dev/null 2>&1; then
  echo "Error: python3 not in PATH (needed for the JSON merge step)." >&2
  exit 1
fi

echo "Merging per-chain addresses.json files into a consolidated JSON"

# Merge step — Python is the right tool here because the per-chain
# JSON files have heterogeneous shapes (canonical-VPFI vs mirror chains
# carry different keys), and we want to preserve that variance in the
# output rather than flatten to a unified schema. `jq` would also work
# but the orchestration is shell-quoting-heavy; Python keeps it readable.
python3 - "$DEPLOYMENTS_DIR" "$FRONTEND_OUT_FILE" "$CONTRACTS_DIR" <<'PYEOF'
import json
import sys
from pathlib import Path

deployments_dir = Path(sys.argv[1])
out_file = Path(sys.argv[2])
# The reviewed files (the active-chains list, the launch list and the gas
# table) are read from the repository. Only the per-chain records come from
# `deployments_dir`, which a rehearsal points at its scratch folder; reading a
# reviewed file beside the records failed there.
contracts_dir = Path(sys.argv[3])

# Active-chains allow-list. When `.active-chains` exists the export
# only includes per-chain folders whose chainId appears in the list.
# When it doesn't exist, every folder with a valid `addresses.json`
# is included (the historical behaviour).
#
# Why a dot-prefixed file inside the deployments dir: the export
# script's loop already skips non-directories, so the file slots in
# next to the per-chain folders without colliding. Keeping it
# colocated means a single git diff captures both "what we deployed"
# (per-chain folders) and "what we currently consider live" (this
# allow-list).
#
# Format: one chainId per line, integer; `#` starts a comment;
# blank lines ignored. Example:
#   # Phase 1 testnet trio
#   84532       # base-sepolia
#   421614      # arb-sepolia
#   11155420    # op-sepolia
#
# Folders for chains NOT in the list stay on disk for forensic
# value (audit trail of what was deployed when), but stop being
# crawled by the workers and stop appearing in the frontend's
# chain picker.
allow_list_path = contracts_dir / "deployments" / ".active-chains"
allow_list: set[str] | None = None
if allow_list_path.exists():
    allow_list = set()
    with allow_list_path.open() as f:
        for line in f:
            line = line.split("#", 1)[0].strip()
            if not line:
                continue
            if not line.isdigit():
                print(
                    f"  ✗ .active-chains: '{line}' is not a chainId — ignored",
                    file=sys.stderr,
                )
                continue
            allow_list.add(line)
    print(f"  ⓘ active-chains allow-list: {sorted(int(x) for x in allow_list)}")

merged: dict[str, dict] = {}
warnings: list[str] = []

# #3824 — a chain's `notInstalled` declaration may name only rows of the
# launch list. A declaration naming anything else is refused, not exported:
# every consumer narrows on it before the canonical flags, so an unknown id
# would be read as "installed" there.
launch_list = json.loads((contracts_dir / "script" / "launch" / "launch-list.json").read_text())
launch_ids = {row["id"] for row in launch_list["rows"]}

# #4855 — each network's gas coin and fee model, from the one reviewed file
# (network-gas.json, beside the chain folders; a --fresh redeploy archives
# only a chain folder's deploy-written files, so this survives it). Every
# entry is checked here, used or not, so a bad row cannot wait for its network.
import re
network_gas_raw = json.loads((contracts_dir / "deployments" / "network-gas.json").read_text())
network_gas: dict[str, dict] = {}
for gid, row in (network_gas_raw.get("networks") or {}).items():
    ok = (
        re.fullmatch(r"[1-9][0-9]*", gid) is not None
        and isinstance(row, dict)
        and set(row) - {"testnetUsdFeed"} == {"name", "nativeSymbol", "wrappedNativeToken", "wrappedEth", "feeModel"}
        and isinstance(row["name"], str) and row["name"]
        and isinstance(row["nativeSymbol"], str) and re.fullmatch(r"[A-Z]{2,8}", row["nativeSymbol"]) is not None
        and isinstance(row["wrappedNativeToken"], str)
        and re.fullmatch(r"0x[0-9a-fA-F]{40}", row["wrappedNativeToken"]) is not None
        and int(row["wrappedNativeToken"], 16) != 0
        # The token the price guard may price as ETH; never exported. It is the
        # wrapped gas coin exactly where that coin is ETH.
        and isinstance(row["wrappedEth"], str)
        and re.fullmatch(r"0x[0-9a-fA-F]{40}", row["wrappedEth"]) is not None
        and int(row["wrappedEth"], 16) != 0
        and (row["nativeSymbol"] == "ETH") == (row["wrappedEth"].lower() == row["wrappedNativeToken"].lower())
        and row["feeModel"] in ("gasOnly", "opStack")
        # Read by the testnet rig only; never exported.
        and ("testnetUsdFeed" not in row or (
            row["nativeSymbol"] != "ETH"
            and isinstance(row["testnetUsdFeed"], str)
            and re.fullmatch(r"0x[0-9a-fA-F]{40}", row["testnetUsdFeed"]) is not None
            and int(row["testnetUsdFeed"], 16) != 0
        ))
    )
    if not ok:
        sys.exit(f"  ✗ network-gas.json: entry {gid!r} is malformed {row!r}; refusing to export")
    network_gas[gid] = row

for chain_dir in sorted(deployments_dir.iterdir()):
    if not chain_dir.is_dir():
        continue
    addresses_path = chain_dir / "addresses.json"
    if not addresses_path.exists():
        warnings.append(f"  ⚠ {chain_dir.name}: no addresses.json — skipped")
        continue
    try:
        with addresses_path.open() as f:
            data = json.load(f)
    except json.JSONDecodeError as e:
        warnings.append(f"  ✗ {chain_dir.name}/addresses.json: malformed JSON ({e}) — skipped")
        continue
    chain_id = data.get("chainId")
    if chain_id is None:
        warnings.append(f"  ✗ {chain_dir.name}/addresses.json: missing 'chainId' — skipped")
        continue
    if not isinstance(chain_id, int):
        warnings.append(f"  ✗ {chain_dir.name}/addresses.json: 'chainId' is not an integer — skipped")
        continue
    key = str(chain_id)
    if allow_list is not None and key not in allow_list:
        warnings.append(
            f"  ⊘ {chain_dir.name}: chainId {chain_id} not in .active-chains — skipped"
        )
        continue
    if key in merged:
        warnings.append(
            f"  ✗ {chain_dir.name}/addresses.json: chainId {chain_id} duplicates "
            f"'{merged[key].get('chainSlug')}' — skipped"
        )
        continue
    # #853 Codex P2 — universal `vpfiToken` alias on mirror chains. The
    # `Deployment.vpfiToken` field is documented as "the VPFI token address on
    # this chain, present on every chain": canonical chains export the real
    # token, mirror chains hold the burn/mint `vpfiMirror`. Frontend guards
    # (e.g. AutoLendIntentCard blocking VPFI as a lending asset) read
    # `getDeployment(chainId)?.vpfiToken` universally; without the alias the
    # guard silently disables on a mirror chain and lets a user submit a flow
    # the Diamond rejects at `lendingAsset == s.vpfiToken`. Derive it here so
    # the per-chain artifact stays the single source of truth and the alias
    # can't drift out of a hand-edited bundle.
    if "notInstalled" in data:
        declared = data["notInstalled"]
        if (
            not isinstance(declared, list)
            or not all(isinstance(x, str) for x in declared)
            or len(set(declared)) != len(declared)
            or not set(declared) <= launch_ids
        ):
            sys.exit(
                f"  ✗ {chain_dir.name}/addresses.json: notInstalled {declared!r} is not a list of "
                f"distinct launch list row ids ({sorted(launch_ids)}); refusing to export"
            )
    # #3858 — the recorded wind-down state is the closed set the launch
    # check accepts (NetworkWindDown.recorded); any other value is refused.
    if "networkState" in data and data["networkState"] not in ("open", "closed"):
        sys.exit(
            f"  ✗ {chain_dir.name}/addresses.json: networkState {data['networkState']!r} is neither "
            f"'open' nor 'closed'; refusing to export"
        )
    if "vpfiToken" not in data and "vpfiMirror" in data:
        data["vpfiToken"] = data["vpfiMirror"]
    # #4855 — the gas data comes from the reviewed network-gas.json only.
    if "gas" in data:
        sys.exit(
            f"  ✗ {chain_dir.name}/addresses.json: carries 'gas'; a network's gas data lives only in "
            f"network-gas.json; refusing to export"
        )
    gas_row = network_gas.get(key)
    if gas_row is None:
        warnings.append(
            f"  ⚠ {chain_dir.name}: no network-gas.json entry; its transaction fees stay unpriced "
            f"(GAS_TOKEN_UNCONFIGURED)"
        )
    else:
        token = gas_row["wrappedNativeToken"].lower()
        mocks = {
            v.lower() for v in (data.get("testnetMocks") or {}).values()
            if isinstance(v, str) and v.startswith("0x")
        }
        weth = (data.get("weth") or "").lower()
        if token in mocks:
            sys.exit(f"  ✗ network-gas.json {key}: wrappedNativeToken is one of the network's test mocks; refusing to export")
        if weth and weth != gas_row["wrappedEth"].lower():
            sys.exit(
                f"  ✗ network-gas.json {key}: wrappedEth {gas_row['wrappedEth']} differs from the deployment's "
                f"weth {data['weth']}; refusing to export"
            )
        data["gas"] = {"wrappedNativeToken": gas_row["wrappedNativeToken"], "feeModel": gas_row["feeModel"]}
    merged[key] = data
    print(f"  ✓ {data.get('chainSlug', chain_dir.name)} (chainId={chain_id})")

# Sort keys numerically for stable diffs across exports.
ordered = {k: merged[k] for k in sorted(merged.keys(), key=int)}

with out_file.open("w") as f:
    json.dump(ordered, f, indent=2, sort_keys=True)
    f.write("\n")

if warnings:
    print("", file=sys.stderr)
    for w in warnings:
        print(w, file=sys.stderr)
PYEOF

echo "  → $FRONTEND_OUT_FILE"

# Provenance stamp, so a frontend bundle's deployments can be correlated to
# a specific contracts state. (The ABI export's `_source.json` no longer
# carries a commit — #2343 — because the pre-deploy gate compares every
# committed ABI with the build; a deployment record has no such check.)
# HEAD moved between the snapshot and the stamp — the pair would be
# inconsistent, so say so rather than publish a confident wrong answer.
if [ "$(git -C "$CONTRACTS_DIR" rev-parse HEAD 2>/dev/null || echo 'unknown')" \
     != "$TREE_COMMIT_AT_START" ]; then
  TREE_DIRTY_AT_START=" (dirty)"
fi
# Pinned WITH the snapshot, not re-read here (Codex #1495 r3 P2). A commit
# landing between the snapshot and this line would otherwise pair a NEW hash
# with the CLEAN state observed earlier, attributing output to a commit that
# did not produce it. The window is small for an exporter and not zero, and
# the deploy scripts already had to solve exactly this — one idiom, no
# special cases.
COMMIT="$TREE_COMMIT_AT_START"
DIRTY="$TREE_DIRTY_AT_START"

# Pluck chainIds from the merged output for the stamp.
CHAIN_IDS_JSON="$(python3 -c '
import json, sys
with open(sys.argv[1]) as f:
    d = json.load(f)
print(json.dumps(sorted(int(k) for k in d.keys())))
' "$FRONTEND_OUT_FILE")"

cat > "$FRONTEND_SOURCE_FILE" <<EOF
{
  "monorepoCommit": "$COMMIT$DIRTY",
  "exportedAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "chainIds": $CHAIN_IDS_JSON
}
EOF
echo "  source stamp -> $FRONTEND_SOURCE_FILE"

echo ""
echo "Done. Next steps:"
echo "  git diff packages/contracts/src/deployments.json     # review the change"
echo "  pnpm --filter @vaipakam/app exec tsc -b --noEmit    # confirm consumers still typecheck"
echo "  git commit -am 'Sync deployments with contracts@${COMMIT:0:7}'"
