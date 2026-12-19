import { install, type Upgrade } from './upgrade.ts'
import assert from 'node:assert/strict'
import { encodeFunctionData, toHex, parseAbi, parseEther, type Address } from 'viem'
import deployments from '@vaipakam/contracts/deployments.json'
import { assets } from '../src/model.ts'
import { snapshot, submit } from '../src/automationData.ts'
import { clients, diamond, sender, type Position } from '../src/protocol.ts'
export async function topUp(p: Position, upgrade?: Upgrade) {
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
      args: [s.b, s.b ? 0n : s.id, 1, amount],
      deposit: { kind: 1, amount },
      label: 'Reserve collateral',
    },
    console.log,
  )
  const funded = await snapshot(p)
  assert.equal(funded.refill, undefined, 'Legacy fork cannot authorize vault refills')
  assert.equal(funded.reserve?.collateralReserve, amount)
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
  const ready = await snapshot(p)
  assert.equal(ready.reserve?.topUpsNow.length, 0)
  if (upgrade) {
    await install(upgrade, 'StandingInstructionPlanFacet', ['previewRefill(uint256)'])
    await install(upgrade, 'StandingInstructionFacet', [
      'setRefill(uint256,(uint128,uint128,uint128,uint128,uint128,uint64))',
      'runRefill(uint256)',
      'revokeRefill(uint256)',
    ])
    // Deposit a separate free balance. The grant must not pull another wallet token.
    const wrap = await provider.request({
      method: 'eth_sendTransaction',
      params: [{ from: account, to: assets.WETH, value: toHex(amount * 2n), data: '0xd0e30db0', gas: '0x20000' }],
    })
    assert.equal((await client.waitForTransactionReceipt({ hash: wrap })).status, 'success')
    const send = sender(account, provider, console.log)
    await send('approve', [diamond, amount * 2n], assets.WETH)
    await send(
      'depositToVault',
      [0, assets.WETH, 0n, amount * 2n],
      diamond,
      parseAbi(['function depositToVault(uint8,address,uint256,uint256)']),
    )
    const before = await snapshot(p)
    assert.ok(before.refill)
    const limits = {
      trigger: amount,
      target: 2n * amount,
      keep: amount,
      maximum: amount,
      daily: amount,
      expires: before.time + 86400n,
    }
    await submit(
      before,
      { name: 'setRefill', args: [before.b, limits], label: 'Allow bounded replenishment' },
      console.log,
    )
    const live = await snapshot(p)
    assert.equal(live.refill?.limits.daily, amount)
    assert.equal(live.refill?.amount, 0n)
  }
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
  const used = amount - after.reserve!.collateralReserve
  assert.ok(used > 0n && used <= amount)
  assert.equal(after.loan!.l.collateralAmount, s.loan!.l.collateralAmount + used)
  assert.equal(after.reserve!.topUpsNow.length, 0)
  if (upgrade) {
    const execute = () =>
      sender(account, provider, console.log)('runRefill', [after.b], diamond, parseAbi(['function runRefill(uint256)']))
    assert.equal(after.refill?.amount, amount)
    await execute()
    const refilled = await snapshot(p)
    assert.equal(refilled.refill?.reserved, after.reserve!.collateralReserve + amount)
    assert.equal(refilled.refill?.spendable, after.refill!.spendable - amount)
    assert.equal(refilled.funds[1].balance, after.funds[1].balance)
    assert.equal(refilled.loan!.l.collateralAmount, after.loan!.l.collateralAmount)
    await assert.rejects(execute())
    await submit(refilled, { name: 'revokeRefill', args: [refilled.b], label: 'Stop replenishment' }, console.log)
    assert.equal((await snapshot(p)).refill?.limits.expires, 0n)
    console.log('Refill reconciled with free vault funds')
  }
  console.log('Collateral top-up verified')
}
