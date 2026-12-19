// Only invoked after rehearsal.ts verifies the loopback Anvil version, chain and pinned block.
// Install the compiled runtime directly in the disposable fork. This exercises the
// Diamond's real delegatecall, not governance, deployment or a production cut.
import assert from 'node:assert/strict'
import { encodeAbiParameters, keccak256, pad, stringToHex, toFunctionSelector, type Hex } from 'viem'
import { diamond, type Position } from '../src/protocol.ts'
import { claimPermission, configureClaim } from '../src/autoClaim.ts'

export type Upgrade = { call: (method: string, params: unknown[]) => Promise<unknown>; code: Record<string, Hex> }
export async function install({ call, code }: Upgrade, name: string, functions: string[]) {
  const runtime = code[name]
  assert.ok(/^0x[0-9a-f]+$/i.test(runtime))
  const facet = ('0x' + keccak256(runtime).slice(-40)) as Hex
  await call('anvil_setCode', [facet, runtime])
  for (const fn of functions) {
    const key = keccak256(
      encodeAbiParameters(
        [{ type: 'bytes4' }, { type: 'bytes32' }],
        [toFunctionSelector(fn), keccak256(stringToHex('diamond.standard.diamond.storage'))],
      ),
    )
    assert.equal(BigInt(String(await call('eth_getStorageAt', [diamond, key, 'latest']))), 0n)
    await call('anvil_setStorageAt', [diamond, key, pad(facet)])
  }
}

export async function exerciseGrant(upgrade: Upgrade, p: Position) {
  await install(upgrade, 'ClaimFacet', [
    'autoClaimState(uint256,bool)',
    'setAutoClaim(uint256,bool,bool)',
    'runAutoClaim(uint256,bool)',
  ])
  assert.equal(await claimPermission(p), 'off')
  assert.equal(await configureClaim(p, true, console.log), 'enabled')
  await assert.rejects(configureClaim(p, true, console.log))
  assert.equal(await configureClaim(p, false, console.log), 'off')
  console.log('Verified vault grant, stale review refusal and revocation')
}
