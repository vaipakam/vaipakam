import assert from 'node:assert/strict'
import { encodeFunctionData, toHex, parseAbi, parseEther, type Address } from 'viem'
import deployments from '@vaipakam/contracts/deployments.json'
import { assets } from '../src/model.ts'
import { refill } from '../src/rules.ts'
import { snapshot, submit } from '../src/automationData.ts'
import { clients, diamond, sender, type Position } from '../src/protocol.ts'
import type { Visit } from './direct.ts'
export async function topUp(p: Position, visit: Visit) {
  const { account, provider } = p
  const { client } = clients(provider, account)
  await provider.request({ method: 'anvil_setBalance', params: [account, '0x10000000000000000'] } as never)
  const amount = parseEther('0.03')
  const hash = await provider.request({
    method: 'eth_sendTransaction',
    params: [{ from: account, to: assets.WETH, value: toHex(amount), data: '0xd0e30db0', gas: '0x20000' }],
  })
  assert.equal((await client.waitForTransactionReceipt({ hash })).status, 'success')
  const s = await snapshot(p)
  await submit(
    s,
    {
      name: 'fundBorrowingReserve',
      args: [s.b, s.b ? 0n : s.id, 1, 1n],
      deposit: { kind: 1, amount: 1n },
      label: 'Reserve collateral',
    },
    console.log,
  )
  const funded = await snapshot(p)
  assert.equal(funded.reserve?.collateralReserve, 1n)
  const cfg = {
    payInterest: false,
    repayAtDue: false,
    repayLeadSeconds: 0,
    topUpTriggerHf: parseEther('1.4'),
    topUpTargetHf: parseEther('1.6'),
  }
  await submit(
    funded,
    { name: 'setStandingInstructions', args: [funded.b, 0n, cfg], label: 'Protect loan' },
    console.log,
  )
  await visit('shortfall', p, { id: p.id })
  const short = await snapshot(p)
  assert.ok(short.cushion && short.cushion.gap > 0n)
  const { deposit, remaining } = refill(short.cushion.gap, short.funds[1].balance)
  assert.equal(remaining, 0n)
  await submit(
    short,
    {
      name: 'fundBorrowingReserve',
      args: [short.b, 0n, 1, deposit],
      deposit: { kind: 1, amount: deposit },
      label: 'Fund the estimated gap',
    },
    console.log,
  )
  const ready = await snapshot(p)
  assert.equal(ready.cushion?.gap, 0n)
  assert.equal(ready.reserve?.collateralReserve, 1n + deposit)
  assert.equal(ready.reserve?.topUpsNow.length, 0)
  const feed = deployments['84532'].testnetMocks.ethUsdFeed as Address
  const abi = parseAbi([
    'function price() view returns(int256)',
    'function owner() view returns(address)',
    'function setPrice(int256)',
  ])
  const owner = await client.readContract({ address: feed, abi, functionName: 'owner' })
  const price = await client.readContract({ address: feed, abi, functionName: 'price' })
  await provider.request({ method: 'anvil_impersonateAccount', params: [owner] } as never)
  await provider.request({ method: 'anvil_setBalance', params: [owner, '0x10000000000000000'] } as never)
  const tx = await provider.request({
    method: 'eth_sendTransaction',
    params: [
      {
        from: owner,
        to: feed,
        data: encodeFunctionData({ abi, functionName: 'setPrice', args: [(price * 7n) / 10n] }),
        gas: '0x30000',
      },
    ],
  })
  assert.equal((await client.waitForTransactionReceipt({ hash: tx })).status, 'success')
  const low = await snapshot(p)
  assert.equal((low.reserve!.topUpsNow[0] as { loanId: bigint })?.loanId, s.id)
  assert.equal(low.reserve?.topUpsNow.length, 1)
  await sender(account, provider, console.log)(
    'runCollateralTopUp',
    [low.b],
    diamond,
    parseAbi(['function runCollateralTopUp(uint256)']),
  )
  const after = await snapshot(p)
  const used = 1n + deposit - after.reserve!.collateralReserve
  assert.ok(used > 0n && used <= amount)
  assert.equal(after.loan!.l.collateralAmount, s.loan!.l.collateralAmount + used)
  assert.equal(after.reserve!.topUpsNow.length, 0)
  console.log('Collateral top-up verified')
}
