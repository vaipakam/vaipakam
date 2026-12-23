import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { decodeEventLog, encodeAbiParameters, encodeEventTopics, getAddress, type Abi, type AbiEvent, type TransactionReceipt } from 'viem'
import { assets } from '../src/model.ts'
import { openingEvents, openingTerms } from '../src/openings.ts'

const abi = createRequire(import.meta.url)('@vaipakam/contracts/abis/_shared.json') as Abi
const exported = (name: string) => abi.find((e) => e.type === 'event' && e.name === name) as AbiEvent
const contract = `0x${'c0'.repeat(20)}` as const
const lender = `0x${'a1'.repeat(20)}` as const
const borrower = `0x${'b2'.repeat(20)}` as const
const sourceRef = `0x${'5e'.repeat(32)}` as const

// Encode with the exported event, as the contracts do; read with the app's own copy.
function log(name: string, args: Record<string, unknown>) {
  const event = exported(name)
  return {
    address: contract,
    topics: encodeEventTopics({ abi: [event], eventName: name, args }),
    data: encodeAbiParameters(event.inputs.filter((i) => !i.indexed), event.inputs.filter((i) => !i.indexed).map((i) => args[i.name!])),
  } as unknown as TransactionReceipt['logs'][number]
}

test('an opening receipt with the loan source fields keeps its coin, days and rate', () => {
  const blank = (type: string) => (type === 'address' ? `0x${'00'.repeat(20)}` : type === 'bool' ? false : 0n)
  const fields = (exported('LoanInitiatedDetails').inputs.at(-1) as { components: { name: string; type: string }[] }).components
  const details = {
    ...Object.fromEntries(fields.map((f) => [f.name, blank(f.type)])),
    principalAsset: assets.mUSDC, interestRateBps: 525n, durationDays: 30n, sourceKind: 2, sourceRef,
    treasuryFeeBpsAtInit: 1000, loanInitiationFeeBpsAtInit: 20,
  }
  const shared = { loanId: 7n, lender, borrower }
  const logs = [
    log('LoanInitiated', { ...shared, offerId: 3n, principal: 100n, collateralAmount: 200n, lenderHolder: lender, borrowerHolder: borrower }),
    log('LoanInitiatedDetails', { ...shared, details }),
  ]
  assert.deepEqual(openingTerms(logs, contract, borrower), [
    { loanId: 7n, principal: 100n, lender: getAddress(lender), coin: 'mUSDC', days: 30n, rate: 525n },
  ])
  const read = decodeEventLog({ abi: openingEvents, eventName: 'LoanInitiatedDetails', topics: logs[1].topics, data: logs[1].data }).args.details
  // The fields after the source pair prove that nothing shifted.
  assert.deepEqual([read.sourceKind, read.sourceRef, read.treasuryFeeBpsAtInit, read.loanInitiationFeeBpsAtInit], [2, sourceRef, 1000, 20])
})
