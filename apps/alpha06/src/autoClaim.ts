import { claimMode } from './claimMode.ts'
import { parseAbi } from 'viem'
import { clients, diamond, sender, type Position } from './protocol.ts'

const abi = parseAbi([
  'function autoClaimState(uint256,bool) view returns (address,bool,bool)',
  'function setAutoClaim(uint256,bool,bool)',
])

export async function claimPermission(p: Position) {
  const { client, guard, latest } = clients(p.provider, p.account)
  await guard()
  const blockNumber = (await latest()).number
  return claimMode(
    p.account,
    await client.readContract({
      address: diamond,
      abi,
      functionName: 'autoClaimState',
      args: [BigInt(p.id), p.borrower],
      blockNumber,
    }),
  )
}

export async function configureClaim(p: Position, enable: boolean, progress: (s: string) => void) {
  if ((await claimPermission(p)) !== (enable ? 'off' : 'enabled')) throw Error('Permission changed')
  await sender(
    p.account,
    p.provider,
    progress,
    false,
    undefined,
    abi,
  )('setAutoClaim', [BigInt(p.id), p.borrower, enable])
  return claimPermission(p)
}
