#!/usr/bin/env bash
#
# contract-abi.sh — a compiled contract's ABI, read from the build that is
# there. Sourced, never executed.
#
# `forge inspect <Name> abi` starts the compiler again for every contract
# (about three seconds each), and the ABI export and the pre-deploy check ask
# for some 170 of them right after a build that already wrote every one down.
# The artifact's `abi` is the same JSON, entry for entry.

# contract_abi <Name>
#   Print <Name>'s ABI as JSON. Run it from contracts/, after a build that
#   succeeded. The artifact is used only when the build's own index names it as
#   what its source file compiles to now, so one that a rename or a removal left
#   behind is never read, also when the .sol file it came from is still there.
#   Every other case is forge's to answer, with its own message on stderr.
contract_abi() {
  local artifact="${FOUNDRY_OUT:-out}/$1.sol/$1.json" index="${FOUNDRY_CACHE_PATH:-cache}/solidity-files-cache.json" source
  if [ -f "$artifact" ] && [ -f "$index" ]; then
    source=$(jq -r '.metadata.settings.compilationTarget // {} | keys[0] // ""' "$artifact" 2>/dev/null)
    if [ -n "$source" ] && [ -f "$source" ] \
      && jq -e --arg s "$source" --arg n "$1" '[.files[$s].artifacts[$n][]?[]?.path] | index("\($n).sol/\($n).json") != null' "$index" >/dev/null 2>&1 \
      && jq -e '.abi | arrays' "$artifact"; then return 0; fi
  fi
  forge inspect "$1" abi --json
}
