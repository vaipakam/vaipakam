import { BaseError, ContractFunctionRevertedError, parseAbi, type Address, type EIP1193Provider } from 'viem'
import { clients, diamond, portfolioAbi } from './protocol.ts'
import { coversHandover } from './handover.ts'

const abi = parseAbi([
  'function transferObligationViaOffer(uint256,uint256,uint64)',
  'error ERC20InsufficientAllowance(address spender,uint256 allowance,uint256 needed)',
])
export async function checkHandover(account: Address, provider: EIP1193Provider, loan: bigint, request: bigint) {
  const { client, guard, latest } = clients(provider, account)
  await guard()
  const block = await latest()
  const read = (functionName: string, id: bigint) =>
    client.readContract({
      abi: portfolioAbi,
      address: diamond,
      blockNumber: block.number,
      functionName,
      args: [id],
    })
  if (!request || !loan || (await read('getTakeoverOfferLoan', request)) !== loan) return 'unlinked'
  type RecordAtBlock = Parameters<typeof coversHandover>[0] & { id: bigint }
  const [current, offer] = (await Promise.all([read('getLoanDetails', loan), read('getOfferDetails', request)])) as [
    RecordAtBlock,
    RecordAtBlock,
  ]
  if (current.id !== loan || offer.id !== request) throw Error('Wrong handover record')
  if (!coversHandover(current, offer)) return 'pledge'
  try {
    await client.simulateContract({
      abi,
      address: diamond,
      account,
      blockNumber: block.number,
      functionName: 'transferObligationViaOffer',
      args: [loan, request, block.timestamp + 300n],
    })
  } catch (error) {
    const revert = error instanceof BaseError && error.walk((e) => e instanceof ContractFunctionRevertedError)
    if (revert instanceof ContractFunctionRevertedError && revert.data?.errorName === 'ERC20InsufficientAllowance')
      return 'allowance'
    throw error
  }
  await guard()
  return block.number
}
