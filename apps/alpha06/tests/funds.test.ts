import test from 'node:test'
import assert from 'node:assert/strict'
import { encodeEventTopics, encodeAbiParameters, parseAbiParameters, type TransactionReceipt } from 'viem'
import { assets, compactBalance, matchesPreview } from '../src/model.ts'
import { events, outcome, claimedFunds, claimEvents } from '../src/receipt.ts'

const account = assets.mUSDC,
  asset = assets.tLIQ,
  diamond = assets.mWETH
const f = { account, coin: 'tLIQ', amount: 10n ** 18n } as const
test('display truncates without promising an extra unit', () => {
  assert.equal(compactBalance(0n), '0')
  assert.equal(compactBalance(1n), '<0.000001')
  assert.equal(compactBalance(1999999999999999999n), '≈ 1.999999')
  assert.equal(compactBalance(200604000000000000000n), '200.604')
})
test('only a matching vault event confirms a withdrawal or queue entry', () => {
  const logs = (queued: boolean) =>
    [
      {
        address: diamond,
        topics: encodeEventTopics({ abi: events, eventName: 'VaultWithdrawRequested', args: { account, asset } }),
        data: encodeAbiParameters(parseAbiParameters('uint8,uint256,uint256,address,bool'), [
          0,
          0n,
          f.amount,
          account,
          queued,
        ]),
      },
    ] as TransactionReceipt['logs']
  assert.match(outcome(f, logs(true), diamond), /Queued/)
  assert.match(outcome(f, logs(false), diamond), /processed/)
  assert.match(outcome(f, logs(false), asset), /Verify/)
  assert.match(outcome({ ...f, amount: 1n }, logs(true), diamond), /Verify/)
})
test('a partial release reports remaining funds only for the reviewed payout', () => {
  const logs = [
    {
      address: diamond,
      topics: encodeEventTopics({ abi: events, eventName: 'PayoutPartlyReleased', args: { account, id: 12n, asset } }),
      data: encodeAbiParameters(parseAbiParameters('uint256,uint256,uint256,address'), [
        f.amount / 2n,
        f.amount / 2n,
        f.amount / 2n,
        account,
      ]),
    },
  ] as TransactionReceipt['logs']
  assert.match(outcome({ ...f, id: 12n }, logs, diamond), /0.5 tLIQ delivered.*0.5 still queued/)
  assert.match(outcome({ ...f, id: 13n }, logs, diamond), /Verify/)
})

test('a refill may increase a release up to the verified queue balance', () => {
  for (const now of [4n, 5n, 10n]) assert.ok(matchesPreview(12n, 10n, 4n, now))
  for (const now of [0n, 3n, 11n]) assert.ok(!matchesPreview(12n, 10n, 4n, now))
  assert.ok(!matchesPreview(undefined, 10n, 0n, 10n))
  assert.ok(!matchesPreview(undefined, 10n, 10n, 0n))
  assert.ok(matchesPreview(undefined, 10n, 10n, 10n))
})

import { takeEvents, takeOutcome } from '../src/receipt.ts'
test('take-back requires matching transfer or queue evidence', () => {
  const logs = [
    {
      address: diamond,
      topics: encodeEventTopics({ abi: takeEvents, eventName: 'PayoutQueued', args: { account, id: 7n, asset } }),
      data: encodeAbiParameters(parseAbiParameters('uint8,uint256,uint256,address,uint256,uint256,uint256'), [
        0,
        0n,
        f.amount,
        account,
        123456n, 150000n, f.amount,
      ]),
    },
  ] as TransactionReceipt['logs']
  assert.match(takeOutcome(logs, diamond, account, diamond, asset, f.amount), /Queued payout #7/)
  assert.match(takeOutcome(logs, diamond, account, diamond, asset, 1n), /could not be verified/)
})

import { loanOutcome } from '../src/receipt.ts'
import { parseAbi } from 'viem'
test('vault debit comes from the matching loan, source and account', () => {
  const abi = parseAbi(['event CollateralAddedFromVault(uint256 indexed loanId,address indexed payer,uint256 amount)'])
  const logs = [
    {
      address: diamond,
      topics: encodeEventTopics({ abi, eventName: 'CollateralAddedFromVault', args: { loanId: 11n, payer: account } }),
      data: encodeAbiParameters(parseAbiParameters('uint256'), [10n ** 18n]),
    },
  ] as TransactionReceipt['logs']
  assert.match(loanOutcome(logs, diamond, account, 11n, 'tLIQ', 'Vault'), /1 tLIQ/)
  assert.match(loanOutcome(logs, diamond, account, 12n, 'tLIQ', 'Vault'), /unavailable/)
  assert.match(loanOutcome(logs, diamond, account, 11n, 'tLIQ', 'Wallet'), /unavailable/)
})

test('withdrawal receipt only uses the release time of the matching queue event', () => {
  const withdrawal = {
    address: diamond,
    topics: encodeEventTopics({ abi: events, eventName: 'VaultWithdrawRequested', args: { account, asset } }),
    data: encodeAbiParameters(parseAbiParameters('uint8,uint256,uint256,address,bool'), [
      0,
      0n,
      f.amount,
      account,
      true,
    ]),
  }
  const queue = {
    address: diamond,
    topics: encodeEventTopics({ abi: takeEvents, eventName: 'PayoutQueued', args: { account, id: 17n, asset } }),
    data: encodeAbiParameters(parseAbiParameters('uint8,uint256,uint256,address,uint256,uint256,uint256'), [
      0,
      0n,
      f.amount,
      account,
      1797613260n, 1797813260n, f.amount,
    ]),
  }
  assert.match(
    outcome(f, [queue, withdrawal] as TransactionReceipt['logs'], diamond),
    /Queued payout #17.*Earliest release.*2026/,
  )
  assert.doesNotMatch(
    outcome(f, [{ ...queue, address: asset }, withdrawal] as TransactionReceipt['logs'], diamond),
    /Earliest release/,
  )
})
test('claim shortcut scopes the withdrawal to the verified position and holder', () => {
  const logs = [
    {
      address: diamond,
      topics: encodeEventTopics({
        abi: claimEvents,
        eventName: 'BorrowerFundsClaimed',
        args: { loanId: 18n, claimant: account },
      }),
      data: encodeAbiParameters(parseAbiParameters('address,uint256,bool'), [asset, f.amount, true]),
    },
  ] as TransactionReceipt['logs']
  assert.deepEqual(claimedFunds(logs, diamond, account, 18n, true), [{ coin: f.coin, amount: f.amount }])
  assert.deepEqual(claimedFunds(logs, asset, account, 18n, true), [])
  assert.deepEqual(claimedFunds(logs, diamond, asset, 18n, true), [])
  assert.deepEqual(claimedFunds(logs, diamond, account, 17n, true), [])
  assert.deepEqual(claimedFunds(logs, diamond, account, 18n, false), [])
})
test('lender payment and borrower surplus stay separate', () => {
  const args = { loanId: 18n, claimant: account }
  const logs = [
    {
      address: diamond,
      topics: encodeEventTopics({ abi: claimEvents, eventName: 'LenderFundsClaimed', args }),
      data: encodeAbiParameters(parseAbiParameters('address,uint256,bool'), [asset, f.amount, false]),
    },
    {
      address: diamond,
      topics: encodeEventTopics({ abi: claimEvents, eventName: 'BorrowerSurplusClaimed', args }),
      data: encodeAbiParameters(parseAbiParameters('address,uint256'), [account, 42n]),
    },
  ] as TransactionReceipt['logs']
  assert.deepEqual(claimedFunds(logs, diamond, account, 18n, false), [{ coin: f.coin, amount: f.amount }])
  assert.deepEqual(claimedFunds(logs, diamond, account, 18n, true), [{ coin: 'mUSDC', amount: 42n }])
})
