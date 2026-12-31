import { strict as assert } from 'node:assert'
import test from 'node:test'
import { decodeFunctionData, encodeErrorResult, parseAbi, zeroAddress } from 'viem'
import { delivery } from '../src/delivery.ts'
import { fees } from '../src/model.ts'
import { payoutReview } from "../src/planning.ts"
import { versionedSteps, versionPrefix, nameVersion, reviewedVersion, versionAbi } from '../src/vaultVersion.ts'
import { readStamp } from '../src/openingStamp.ts'
import { acceptanceReason } from '../src/routing.ts'

const user = '0x1111111111111111111111111111111111111111'
const vault = '0x2222222222222222222222222222222222222222'

test('a change stops the first request and stays isolated by account and deployment',()=>{
  for (const [who,contract] of [[user,vault],[vault,user],[user,zeroAddress]] as const) {
    assert.throws(()=>reviewedVersion(84532,contract,who,3n),/settings changed/)
    assert.equal(reviewedVersion(84532,contract,who,3n),3n)
    assert.throws(()=>reviewedVersion(84532,contract,who,4n),/settings changed/)
  }
  assert.throws(()=>reviewedVersion(84532,vault,user,1n<<64n))
})
test('settings and deposit cannot be separated or skipped',()=>{
  const abi=parseAbi(['function depositToVault(uint8,address,uint256,uint256)'])
  const args=[0,user,0n,5n]
  assert.equal(nameVersion(abi,'depositToVault',args,user,0n).functionName,'depositToVault')
  const batch=nameVersion(abi,'depositToVault',args,user,7n)
  assert.equal(batch.functionName,'multicall')
  const calls=batch.args[0] as {callData:`0x${string}`;allowFailure:boolean}[]
  assert.deepEqual(calls.map(c=>c.allowFailure),[false,false])
  assert.deepEqual(decodeFunctionData({abi:versionAbi,data:calls[0].callData}).args,[user,7n])
  assert.deepEqual(decodeFunctionData({abi,data:calls[1].callData}).args,args)
})
test('only a matching token and amount can produce a reduced delivery preview',async()=>{
  const quote=(token:string,requested:bigint,received:bigint)=>delivery(user,100n,async least=>{
    if(least===100n) throw {data:encodeErrorResult({abi:parseAbi(['error TokenDeliveryShort(address,uint256,uint256)']),errorName:'TokenDeliveryShort',args:[token as typeof user,requested,received]})}
    return least
  })
  assert.deepEqual(await quote(user,100n,98n),{simulation:98n,least:98n})
  await assert.rejects(quote(vault,100n,98n))
  await assert.rejects(quote(user,99n,98n))
  await assert.rejects(quote(user,100n,0n))
})
test('opening stamp includes both assets and the annual ceiling caps both periods before rounding',async()=>{
  await readStamp(async (...args)=>{assert.deepEqual(args,['getOpeningStamp',vault,user]);return [8000,0]},vault,user)
  assert.equal(fees(3650000n,1,[100n,10n,500n,365n]),365n)
  assert.equal(fees(3650000n,20,[100n,10n,500n,365n]),7300n)
  assert.equal(fees(3650000n,20,[100n,10n,500n,0n]),0n)
})
test('six new preview refusals are distinct and unknown values stay unknown',()=>{
  assert.equal(new Set([50,51,52,53,54,55].map(acceptanceReason)).size,6)
  assert.equal(acceptanceReason(56),undefined)
})

test('advances and instant routes name the owner once before any fill', () => {
  for (const step of ['takeAdvance', 'borrowInstant', 'createLoanSaleOffer', 'addCollateralFromVault'])
    assert.ok(versionedSteps.has(step))
  assert.deepEqual(versionPrefix(user, 0n), [])
  const prefix = versionPrefix(user, 3n)
  assert.equal(prefix.length, 1)
  const call = decodeFunctionData({ abi: versionAbi, data: prefix[0] })
  assert.equal(call.functionName, 'nameSettingsVersion')
  assert.deepEqual(call.args, [user, 3n])
})

test('simulated outcomes retain the recipient and recovery conditions', () => {
  const conditions = 'Recipient ' + user + ' · Minimum delay 600 seconds · Co-signature required · ' + vault
  for (const code of [0, 1, 2]) assert.ok(payoutReview(code, conditions).endsWith(conditions))
  assert.match(payoutReview(1, conditions), /^Queued payout/)
  assert.match(payoutReview(2, conditions), /^Held in your vault/)
  assert.throws(() => payoutReview(1, ''))
  assert.throws(() => payoutReview(3, conditions))
})

import { readFileSync } from 'node:fs'
import { acceptanceCodes, termsTooFresh } from '../src/routing.ts'
test('acceptance codes match the protocol enum', () => {
  const source = readFileSync(new URL('../../../contracts/src/facets/OfferAcceptFacet.sol', import.meta.url), 'utf8')
  const values = source.split('enum AcceptError {')[1].split('}')[0]
    .replace(/\/\/[^\n]*/g, '').split(',').map(s => s.trim())
  assert.deepEqual(values, acceptanceCodes)
  assert.equal(values[termsTooFresh], 'TermsTooFresh')
  assert.deepEqual(values.slice(50, 56), [
    'SignedOfferSettingsChanged', 'SignedOfferPriceLimitMalformed', 'LendingLimitReached',
    'AssetsNotAsAgreed', 'SaleCannotComplete', 'PayeeHasNoVault',
  ])
})
