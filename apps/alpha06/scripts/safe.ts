import assert from 'node:assert/strict'
import {
  concat,
  encodeFunctionData,
  erc20Abi,
  pad,
  parseAbi,
  zeroAddress,
  type Address,
  type Hex,
  type RpcTransactionReceipt,
} from 'viem'
import { assets } from '../src/model.ts'
import { clients, diamond, sender } from '../src/protocol.ts'
import { createWalletSession } from '../src/walletSession.ts'

// Run the pinned Safe 1.4.1 singleton code with fresh storage on the local fork.
export async function exerciseSafe(call: (method: string, params?: unknown[]) => Promise<unknown>, owner: Address) {
  const safe = '0x0000000000000000000000000000000000064717'
  const code = await call('eth_getCode', ['0x41675C099F32341bf84BFc5382aF534df5C7461a', 'latest'])
  await call('anvil_setCode', [safe, code])
  const abi = parseAbi([
    'function setup(address[],uint256,address,bytes,address,address,uint256,address)',
    'function execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)',
  ])
  const execute = async (data: Hex) => {
    const hash = await call('eth_sendTransaction', [{ from: owner, to: safe, data, gas: '0x100000' }])
    for (let attempt = 0; attempt < 600; attempt++) {
      const receipt = (await call('eth_getTransactionReceipt', [hash])) as RpcTransactionReceipt | null
      if (receipt) {
        assert.equal(receipt.status, '0x1')
        return receipt
      }
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    throw Error('Local Safe execution timed out')
  }
  await execute(
    encodeFunctionData({
      abi,
      functionName: 'setup',
      args: [[owner], 1n, zeroAddress, '0x', zeroAddress, zeroAddress, 0n, zeroAddress],
    }),
  )
  const signature = concat([pad(owner), pad('0x00'), '0x01'])
  let chainHash: unknown
  const raw = {
    async request({ method, params }: any) {
      if (method === 'eth_accounts') return [safe]
      if (method === 'eth_sendTransaction') {
        const [{ to, data }] = params
        const receipt = await execute(
          encodeFunctionData({
            abi,
            functionName: 'execTransaction',
            args: [to, 0n, data, 0, 0n, 0n, 0n, zeroAddress, zeroAddress, signature],
          }),
        )
        chainHash = receipt.transactionHash
        return receipt.logs.at(-1)!.topics[1]
      }
      // SafeAppProvider resolves proposal hashes and aliases the returned hash.
      if (method === 'eth_getTransactionReceipt' || method === 'eth_getTransactionByHash') {
        const tx = (await call(method, [chainHash])) as object
        return { ...tx, [method === 'eth_getTransactionReceipt' ? 'transactionHash' : 'hash']: params[0] }
      }
      return call(method, params)
    },
  }
  const session = createWalletSession()
  await session.select({
    address: safe,
    chainId: 84532,
    connector: { type: 'safe', uid: 'fork', getProvider: async () => raw },
  })
  const provider = session.snapshot().provider!
  const hash = await sender(safe, provider, console.log)('approve', [diamond, 17n], assets.mUSDC)
  const { client } = clients(provider, safe)
  const receipt = await client.getTransactionReceipt({ hash })
  assert.equal(receipt.from.toLowerCase(), safe)
  assert.equal(receipt.to?.toLowerCase(), assets.mUSDC.toLowerCase())
  assert.equal(receipt.logs[0].transactionHash, chainHash)
  assert.equal(
    await client.readContract({
      address: assets.mUSDC,
      abi: erc20Abi,
      functionName: 'allowance',
      args: [safe, diamond],
    }),
    17n,
  )
  console.log('Safe execution and allowance verified')
}
