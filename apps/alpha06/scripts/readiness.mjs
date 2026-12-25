// Only read public testnet state. Do not load a key or log endpoint errors.
import { createPublicClient, erc20Abi, formatEther, http, isAddress, keccak256, parseAbi } from 'viem'
import deployments from '@vaipakam/contracts/deployments.json' with { type: 'json' }
import { chains, tokens } from '../src/chains.ts'
import { registeredActions, registrationReport } from './deploymentActions.mjs'
import { fingerprint } from '../src/tokenChecks.ts'

const endpoints = {
  97: process.env.BNB_TESTNET_RPC_URL,
  421614: process.env.ARB_SEPOLIA_RPC_URL || process.env.ARBITRUM_SEPOLIA_RPC_URL,
  84532: process.env.BASE_SEPOLIA_RPC_URL,
}
const abi = parseAbi([
  'function paused() view returns (bool)',
  'function isTermsCurrent(address) view returns (bool)',
  'function getEffectiveRiskTier(address) view returns (uint8)',
  'function isLenderIntentEnabled() view returns (bool)',
  'function getPartialFillEnabled() view returns (bool)',
  'function checkLiquidityOnActiveNetwork(address) view returns (uint8)',
])
async function check(chain) {
  const { id } = chain
  const client = createPublicClient({
    chain,
    transport: http(endpoints[id] || chain.rpcUrls.default.http[0], { retryCount: 0, batch: { batchSize: 6 } }),
  })
  if ((await client.getChainId()) !== id) throw Error()
  const blockNumber = await client.getBlockNumber()
  const address = deployments[id].diamond
  const routes = registrationReport(await registeredActions(client, address, blockNumber))
  console.log(chain.name, address, blockNumber, routes.summary)
  if (!routes.complete) process.exitCode = 1
  const read = (functionName, ...args) => client.readContract({ address, abi, blockNumber, functionName, args })
  const [paused, auto, partial] = await Promise.all([
    read('paused'),
    read('isLenderIntentEnabled'),
    read('getPartialFillEnabled'),
  ])
  console.log(chain.name, { blockNumber, paused, auto, partial })
  if (paused) process.exitCode = 1
  const assets = Object.entries(tokens(id))
  for (const [name, token] of assets) {
    const [code, decimals, symbol, tier] = await Promise.all([
      client.getCode({ address: token, blockNumber }),
      ...['decimals', 'symbol'].map((functionName) =>
        client.readContract({ address: token, abi: erc20Abi, functionName, blockNumber }),
      ),
      read('checkLiquidityOnActiveNetwork', token),
    ])
    const verified = !!code && keccak256(code) === fingerprint(id, token) && decimals === 18 && name === symbol
    console.log(name, { verified, tier })
    if (!verified) process.exitCode = 1
  }
  for (const role of ['LENDER', 'BORROWER']) {
    const owner = process.env[role + '_ADDRESS']
    if (!owner) continue
    if (!isAddress(owner)) throw Error()
    const [native, terms, risk, ...amounts] = await Promise.all([
      client.getBalance({ address: owner, blockNumber }),
      read('isTermsCurrent', owner),
      read('getEffectiveRiskTier', owner),
      ...assets.map(([, token]) =>
        client.readContract({ address: token, abi: erc20Abi, blockNumber, functionName: 'balanceOf', args: [owner] }),
      ),
    ])
    console.log(role, {
      gas: formatEther(native),
      terms,
      risk,
      ...Object.fromEntries(assets.map(([name], i) => [name, formatEther(amounts[i])])),
    })
    if (!native) process.exitCode = 1
  }
}
for (const chain of chains) {
  try {
    await check(chain)
  } catch {
    console.error(chain.name, 'readiness unavailable. Check the RPC, chain and deployment.')
    process.exitCode = 1
  }
}
