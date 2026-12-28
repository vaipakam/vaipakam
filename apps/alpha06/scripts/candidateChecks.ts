import { erc20Abi, keccak256, parseAbi, parseEther, type Address, type PublicClient, type Transport } from 'viem'
import type { baseSepolia } from 'viem/chains'
import { assets } from '../src/model.ts'
import { diamond } from '../src/protocol.ts'
import { fingerprint } from '../src/tokenChecks.ts'
import { supportedTerms } from '../src/terms.ts'

const abi = parseAbi([
  'function paused() view returns (bool)',
  'function isTermsCurrent(address) view returns (bool)',
  'function getCurrentTos() view returns (uint32,bytes32)',
  'function instantPairEligible(address,address) view returns (bool,bool)',
  'function getHourlyPriceCheckpoint(address,uint256) view returns (uint256)',
  'function getLendingBalance(address,address) view returns (uint256)',
  'function isLenderIntentEnabled() view returns (bool)',
  'function getPartialFillEnabled() view returns (bool)',
])

// Run before impersonation, snapshots or any local fixture mutations.
export async function candidateChecks(client: PublicClient<Transport, typeof baseSepolia>, lender: Address, borrower: Address) {
  const { number: blockNumber } = await client.getBlock({ blockTag: 'latest' })
  const target = { address: diamond, blockNumber, abi }
  const failed: string[] = []
  const check = (label: string, ok: boolean) => {
    if (!ok) failed.push(label)
    console.log(ok ? 'PASS' : 'BLOCKED', label)
  }
  for (const name of ['mWETH','tLIQ','mUSDC','WETH'] as const) {
    const address = assets[name]
    const code = await client.getCode({ address, blockNumber })
    const symbol = await client.readContract({ address, blockNumber, abi: erc20Abi, functionName: 'symbol' })
    check(name + ' identity', !!code && fingerprint(84532, address) === keccak256(code) && symbol === name)
  }
  check('Terms revision', supportedTerms(...await client.readContract({ ...target, functionName: 'getCurrentTos' })))
  for (const [role, address] of [['lender', lender], ['borrower', borrower]] as const) {
    check(role + ' Terms', await client.readContract({ ...target, functionName: 'isTermsCurrent', args: [address] }))
    check(role + ' native funds', await client.getBalance({ address, blockNumber }) > (role === 'borrower' ? parseEther('0.08') : 0n))
  }
  check('platform active', !await client.readContract({ ...target, functionName: 'paused' }))
  for (const functionName of ['isLenderIntentEnabled','getPartialFillEnabled'] as const)
    check(functionName, await client.readContract({ ...target, functionName }))
  const pair = [assets.mUSDC, assets.WETH] as const
  const flags = await client.readContract({ ...target, functionName: 'instantPairEligible', args: pair })
  check('instant mUSDC/WETH', flags.every(Boolean))
  if (failed.length) throw Error('Candidate lacks required deployment state: ' + failed.join(', '))
}

export async function verifyFixture(client: PublicClient<Transport, typeof baseSepolia>, lender: Address) {
  const { number: blockNumber, timestamp } = await client.getBlock({ blockTag: 'latest' })
  const target = { address: diamond, blockNumber, abi }
  const failed: string[] = []
  const check = (label: string, ok: boolean) => {
    if (!ok) failed.push(label)
  }
  for (const name of ['mUSDC','WETH'] as const) {
    for (const offset of [1n, 2n]) {
      const args = [assets[name], timestamp / 3600n - offset] as const
      check(name + ' completed hour -' + offset, await client.readContract({
        ...target, functionName: 'getHourlyPriceCheckpoint', args,
      }) > 0n)
    }
  }
  const args = [lender, assets.mUSDC] as const
  check('lending balance', await client.readContract({ ...target, functionName: 'getLendingBalance', args }) >= parseEther('100'))
  if (failed.length) throw Error('Candidate lacks required fixture state: ' + failed.join(', '))
}
