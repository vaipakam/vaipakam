import deployments from '@vaipakam/contracts/deployments.json' with {type:'json'}
const health=()=>Response.json({chains:[{chainId:97,replay: {replaying: false}, deployment:{diamond:deployments[97].diamond,resetPending:false}}]})
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { walletLabels } from '../src/walletLabels.ts'
import { detect, translate, languages, missingLabels } from '../src/language.ts'
import { chains, tokens, configuredChain, destination } from '../src/chains.ts'
import { snapshot, pairOf, marketPath } from '../src/model.ts'
import { amounts, counters } from '../src/overview.ts'
import { changedRows } from '../src/marketChanges.ts'
import { heldLoans, heldOrders, omission, effectiveDate } from '../src/holders.ts'

test('localized navigation, native variants and unknown locale fallback', () => {
  for (const language of languages) {
    assert.equal(detect(language + '-XX'), language)
    if (language !== 'en') assert.notEqual(translate(language, 'Borrow'), 'Borrow')
    assert.equal(translate(language, 'Untranslated'), 'Untranslated')
  }
  assert.equal(detect('constructor'), 'en')
})
test('same pair labels never alias different deployments or asset types', () => {
  for (const { id } of chains) {
    const a = tokens(id)
    const row = {
      chainId: id,
      isSaleVehicle: false,
      assetType: 0,
      collateralAssetType: 0,
      lendingAsset: a.mUSDC,
      collateralAsset: a.mWETH,
    }
    assert.equal(pairOf(row, id), 'mUSDC-mWETH')
    assert.equal(pairOf({ ...row, assetType: 1 }, id), undefined)
    // A network whose test tokens sit at other addresses: two networks can share theirs.
    const other = chains.find((c) => tokens(c.id).mUSDC !== a.mUSDC)!.id
    assert.equal(pairOf({ ...row, chainId: other }, other), undefined)
    assert.equal(destination(id, 'orders'), '?network=' + id + '#/orders')
    assert.ok(marketPath(id).startsWith('/api/market'))
    assert.throws(() => snapshot({ offers: [], loans: [row as never], time: 1 }, other))
  }
  assert.equal(configuredChain('1'), undefined)
})
test('analytics separate currencies, include current principal only and refuse mismatched networks', () => {
  const data = { chainId: 97, total: 4, defaulted: 0, settled: 1, erc20ActiveLoans: 2, nftRentalsActive: 1 }
  assert.equal(counters(data, 97).total, 4)
  assert.throws(() => counters(data, 84532))
  const raw = {
    offers: [],
    loans: [{ status: 'active', lendingAsset: tokens(97).mWETH, assetType: 0, principal: '150' }],
  }
  assert.deepEqual(amounts(97, { raw: raw as never, time: 0, loans: [], orders: [] }), [
    { name: 'mWETH', principal: 150n, offered: 0n },
  ])
})
test('older opening receipts cannot overwrite a more recent opening after a rollback', () => {
  const rows = [3n, 2n].map((block) => ({
    at: 1,
    change: { kind: 'loan' as const, id: 7n, opening: { block, principal: 5n } },
  }))
  assert.equal(changedRows(rows, 2)[0].opening?.block, 3n)
})
test('holder pages refuse wrong wallets and networks', async (t) => {
  const address = '0x' + 'a'.repeat(40)
  const signal = new AbortController().signal
  const row = { loanId: 1, chainId: 97, lenderCurrentOwner: address }
  t.mock.method(globalThis, 'fetch', async (url:string) => url.endsWith('/health/ingest') ? health() :
    Response.json({ chainId: 97, loans: [{ ...row, loanId: 2, collateralLegs: [{}] }, row], address, nextBefore: null }),
  )
  assert.deepEqual(await heldLoans(address, 97, signal), { rows: [row], hidden: 1 })
  assert.equal(omission(1, 'position'), '1 position is not shown here.')
  assert.equal(omission(0, 'order'), '')
  await assert.rejects(heldLoans(address, 84532, signal))
  await assert.rejects(heldLoans('0x' + 'b'.repeat(40), 97, signal))
})
test('effective maturity follows pause adjustments and never guesses a missing deadline', () => {
  assert.equal(effectiveDate({ available: true, maturity: 990, pauseInForce: true }), 990000)
  assert.equal(effectiveDate({ available: false, maturity: 990 }), undefined)
  assert.equal(effectiveDate(), undefined)
})
test('open orders follow the indexed holder after transfer, even after expiry', async (t) => {
  const address = '0x' + 'a'.repeat(40)
  const signal = new AbortController().signal
  const offer = { chainId: 97, creator: '0x' + 'b'.repeat(40), offerId: 5, expiresAt: 1, status: 'active' }
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if(url.endsWith('/health/ingest')) return health()
    assert.ok(url.includes('/offers/by-current-holder/' + address))
    return Response.json({ chainId: 97, address, offers: [
      { ...offer, offerId: 8, dueBy: 123 }, { ...offer, offerId: 7, dueBy: null },
      { ...offer, offerId: 6, collateralLegs: [{}] }, offer
    ], nextBefore: null })
  })
  assert.deepEqual(await heldOrders(address, 97, signal), { rows: [offer], hidden: 3 })
  assert.equal(omission(3, 'order'), '3 orders are not shown here.')
  await assert.rejects(heldOrders(address, 84532, signal))
})

import { returnQuote } from '../src/rental.ts'
test('rent rounds up, caps at maturity and excludes paid days', () => {
  const r = { principal: 10n, durationDays: 3n, startTime: 1n, lastDeductTime: 1n, prepayAmount: 30n, bufferAmount: 5n, useFullTermInterest: false }
  assert.deepEqual(returnQuote(r, 1n, 0n), { rent: 10n, refund: 25n })
  assert.equal(returnQuote(r, 86401n, 0n)?.rent, 10n)
  assert.equal(returnQuote(r, 86402n, 0n)?.rent, 20n)
  assert.equal(returnQuote({ ...r, lastDeductTime: 86401n, prepayAmount: 20n }, 86402n, 0n)?.rent, 10n)
  assert.equal(returnQuote({ ...r, useFullTermInterest: true }, 1n, 0n)?.rent, 30n)
  assert.equal(returnQuote(r, 400000n, 2n)?.refund, 3n)
  assert.equal(returnQuote(r, 400000n, 6n), undefined)
})

import {supportedCollections,knownItem,limited} from '../src/discovery.ts'
test('collection identity requires the deployment, standard and payment contract',()=>{
 const id=84532
 const [c]=supportedCollections(id)
 const o={status:'active',makerTerms:{state:'current'},offerType:1,chainId:id,amount:'10',lendingAsset:c.address,assetType:c.standard,prepayAsset:tokens(id).mUSDC,collateralAssetType:0} as import('../src/model.ts').AssetOrder
 assert.equal(knownItem(id,o,true)?.address,c.address)
 for(const patch of [{chainId:97},{assetType:2},{lendingAsset:'0x123'},{prepayAsset:'0x123'},{expiresAt:1},{allowsPartialRepay:true}]){
  assert.equal(knownItem(id,{...o,...patch},true),undefined)
 }
})
test('fifteen networks load with bounded parallelism and cancellation',async()=>{
 const controller=new AbortController()
 let peak=0,active=0,count=0
 const work=async()=>{count++;peak=Math.max(peak,++active);await Promise.resolve();active--}
 await limited(Array(15),controller.signal,work)
 assert.equal(count,15)
 assert.equal(peak,3)
 controller.abort()
 await limited(Array(15),controller.signal,work)
 assert.equal(count,15)
})

import { recentLoans } from '../src/discovery.ts'
test('recent loans retain network identity, sort across deployments and leave source feeds unchanged', () => {
  const loans = [{loanId: 1, startTime: 1}, {loanId: 2, startTime: 3}]
  const rows = recentLoans([{id:97,feed:{loans}}, {id:84532,feed:{loans:[{loanId:1,startTime:2}]}}])
  assert.deepEqual(rows.map(l => [l.origin,l.loanId]), [[97,2],[84532,1],[97,1]])
  assert.equal(loans[0].loanId,1)
})

test('display translations cover all languages and preserve English fallback', () => {
  assert.deepEqual(missingLabels(), [])
  for (const lang of languages.filter(l => l !== 'en')) {
    for (const key of ['Indexed deadlines','Loading alert preferences…','Cannot check wallet actions.', 'Retry','Positions unavailable','Orders unavailable']) {
      assert.notEqual(translate(lang,key),key)
    }
    assert.notEqual(translate(lang,'Positions unavailable'),translate(lang,'Checking positions…'))
  }
  assert.equal(translate('ar','Settings'),'الإعدادات')
  assert.equal(translate('ar','Loan asset'),'أصل القرض')
  assert.equal(translate('ta','Unknown asset'),'Unknown asset')
})

test('language choices distinguish borrower and lender actions and translate both order filters', () => {
  for (const language of languages) {
    for (const [a,b] of [['Lend','Borrow'],['Rent out my NFT','Request a rental'],['Borrow against an NFT','Lend against an NFT'],['Lenders','Borrowers'],['Lend offers','Borrow requests']]) {
      assert.notEqual(translate(language,a), translate(language,b))
      if (language !== 'en') {
        assert.notEqual(translate(language,a),a)
        assert.notEqual(translate(language,b),b)
      }
    }
    for (const key of ['Create order','See your orders and loans','View order book','Notification settings']) {
      const value = translate(language,key)
      if (language === 'en') assert.equal(value,key)
      else assert.notEqual(value,key)
    }
  }
  assert.equal(translate('ar','Rent'),'استئجار')
  assert.equal(translate('fr','Rent out my NFT'),'Louer mon NFT à un tiers')
  assert.equal(translate('ta','All networks'),'எல்லா நெட்வொர்க்குகளும்')
})

import { controlLabels } from '../src/controlLabels.ts'
test('control and position explanations resolve in each display language', () => {
  for (const [key, values] of Object.entries(controlLabels)) {
    assert.equal(values.length,languages.length-1,key)
    assert.equal(translate('en',key),key)
    languages.slice(1).forEach((language,index)=>{
      assert.ok(values[index].trim(),key)
      assert.equal(translate(language,key),values[index],language+' '+key)
    })
  }
})

test('portfolio principal, earned interest and borrowing cost stay distinct', () => {
  const rows = ['Lent', 'Gross interest earned', 'Borrowed', 'Borrowing cost now']
  for (const language of languages) {
    assert.equal(new Set(rows.map(key => translate(language,key))).size, rows.length, language)
  }
  assert.deepEqual(rows.map(key => translate('ko',key)), [
    '대여 원금', '수수료 차감 전 발생 이자', '차입 원금', '현재 차입 비용',
  ])
})

test('opening bounds and slider labels keep unknown, at-cap and over-cap states separate', () => {
  for (const lang of languages) {
    for (const group of [
      ['Target LTV', 'Target Health factor', 'Adjust LTV', 'Adjust health'],
      ['Above cap', 'At cap', 'Within 10 points of cap', 'Below cap', 'Unset'],
      ['Checking amounts…', 'Outside opening limits', 'Amount bounds checked', 'Amount bounds unavailable'],
      ['LTV limits unavailable', 'Checking opening limits…', 'Prices unavailable', 'Opening unavailable'],
    ]) {
      const labels = group.map(key => translate(lang, key))
      assert.equal(new Set(labels).size, group.length, lang)
      if (lang !== 'en') labels.forEach((label,i) => assert.notEqual(label,group[i],lang+' '+label))
    }
  }
})

import { fixedRental, rentalInterface, termRent } from '../src/rental.ts'
import { toFunctionSelector } from 'viem'

test('fixed rental terms use one daily price across units and exact, bounded token IDs',()=>{
  const o={offerId:1, creator:'0x'+'1'.repeat(40), assetType:2, amount:'101', amountMax:'101', amountFilled:'0',
    durationDays:3,tokenId:'0',quantity:'5',interestRateBps:0,interestRateBpsMax:0,dueBy:0} as import('../src/model.ts').AssetOrder
  assert.ok(fixedRental(o))
  assert.equal(termRent(BigInt(o.amount),String(o.durationDays)),303n)
  assert.equal(termRent(1n,'365'),365n)
  for(const days of ['0','-1','1.1','1e2','366','']) assert.equal(termRent(10n,days),undefined)
  assert.equal(termRent(2n**128n,'1'),undefined)
  assert.ok(fixedRental({...o,assetType:1,quantity:'1'}))
  for(const patch of [{assetType:1},{amountMax:'200'},{amount:'-'},{amountFilled:'x'},{amountFilled:'1'},
    {dueBy:15},{tokenId:'-1'},{quantity:'0'},{quantity:String(2n**256n)},{interestRateBps:1},{durationDays:366}]){
    assert.ok(!fixedRental({...o,...patch}))
  }
})

test('renter record check asks for the id ERC-4907 publishes, as the vault does',()=>{
  const selectors=['setUser(uint256,address,uint64)','userOf(uint256)','userExpires(uint256)']
  const id=selectors.reduce((acc,f)=>acc^BigInt(toFunctionSelector(f)),0n)
  assert.equal(rentalInterface,'0x'+id.toString(16))
})

import { borrowerPayout, nftUnits, fixedNftLoan, loanDraft, termLoan } from '../src/nftLoan.ts'
import type { AssetOrder } from '../src/model.ts'

test('NFT loans use gross simple interest for the entire pledge, including explicit zero APR', () => {
  const amount = 100n * 10n ** 18n
  assert.deepEqual(loanDraft('100', '3', '5'), {
    principal: amount, rate: 500, interest: 41095890410958904n, total: amount + 41095890410958904n,
  })
  assert.equal(loanDraft('100', '365', '0.00')?.total, amount)
  assert.equal(loanDraft('100', '365', '100')?.total, 2n * amount)
  assert.equal(loanDraft('0.000000000000000001', '1', '5.01')?.interest, 0n)
  for (const bad of ['', '0.001', '-1', '100.01', 'abc', '1e1'])
    assert.equal(loanDraft('100', '3', bad), undefined)
  for (const bad of ['0', '366', '2.5', '3e1']) assert.equal(loanDraft('1',bad,'1'), undefined)
  assert.equal(termLoan(2n ** 128n, 1, 0), undefined)
  assert.equal(loanDraft('', '1', '0'), undefined)
})

test('ERC-721 units differ from stored fields, ERC-1155 quantities stay exact', () => {
  for (const stored of [0n, 1n, 2n, 2n**256n-1n]) assert.equal(nftUnits(1,stored),1n)
  assert.equal(nftUnits(2,4n),4n)
  assert.equal(nftUnits(2,2n**256n-1n),2n**256n-1n)
})

test('fixed NFT loans reject ranges, missing quantities, dated orders and partial fills', () => {
  const row = {
    offerId: 42, creator: '0x'+'a'.repeat(40), amount:'12', amountMax:'12', amountFilled:'0',
    interestRateBps:500, interestRateBpsMax:500, durationDays:3, dueBy:0,
    collateralAssetType:1, collateralTokenId:'0', collateralAmount:'0', collateralQuantity:'1',
  } as AssetOrder
  assert.equal(fixedNftLoan(row), true)
  for (const raw of ['0', '2', String(2n**256n - 1n)])
    assert.equal(fixedNftLoan({...row, collateralQuantity:raw}), true, 'stored ERC-721 quantity '+raw)
  assert.equal(fixedNftLoan({...row, collateralAssetType:2, collateralQuantity:'4'}), true)
  for (const change of [{amount:'1'}, {amountFilled:'1'}, {dueBy:100}, {interestRateBpsMax:550},
    {collateralAssetType:2,collateralQuantity:'0'}, {collateralQuantity:'-1'}, {collateralQuantity:String(2n**256n)}, {collateralTokenId:'-1'}, {collateralTokenId:String(2n**256n)},
    {collateralQuantity:undefined}, {collateralLegs:[]}, {durationDays:0}, {amount:'x',amountMax:'x'}])
    assert.equal(fixedNftLoan({...row, ...change} as AssetOrder), false)
})

test('a borrower claim requires collateral or unpaid surplus, not just an unclaimed flag', () => {
  assert.equal(borrowerPayout(false, 0, 0n, false, 0n).empty, true)
  assert.equal(borrowerPayout(false, 1, 0n, false, 0n).empty, false)
  assert.equal(borrowerPayout(false, 2, 0n, false, 0n).empty, false)
  assert.equal(borrowerPayout(false, 0, 1n, true, 4n).empty, false)
  assert.deepEqual(borrowerPayout(true, 1, 0n, false, 4n), { surplus: 4n, empty: false })
  assert.deepEqual(borrowerPayout(true, 1, 0n, true, 4n), { surplus: 0n, empty: true })
})

import { visibleUnits, currentUnits, type NftHolding, type NftDetail } from '../src/nftUnits.ts'
test('Portfolio reads only visible ERC-1155 loan IDs once and keeps missing units unknown', async () => {
  const contract = '0x1234'
  const loan: NftHolding = {id:41, status:0, standard:2, rent:false, contract, itemId:5n, positionToken:13n, borrower:true}
  const rent = {...loan,id:42,rent:true,borrower:false,positionToken:9n}
  const one = {...loan,id:40,standard:1}
  const detail: NftDetail = {id:41n,status:0,borrowerTokenId:13n,lenderTokenId:9n,assetType:0,
    principalAsset:'0xabcd',tokenId:0n,quantity:1n,collateralAssetType:2,collateralAsset:contract,
    collateralTokenId:5n,collateralQuantity:4n}
  const other = {...detail,id:42n,principalAsset:contract,tokenId:5n,assetType:2,quantity:15n,collateralAssetType:0}
  let calls=0
  const run = async (ids: bigint[]) => {
    calls++
    assert.deepEqual(ids,[41n,42n])
    return [detail,other]
  }
  assert.deepEqual(await visibleUnits([one],run),[1n])
  assert.equal(calls,0)
  const rows=[one,loan,rent,{...loan,borrower:false,positionToken:9n}]
  assert.deepEqual(await visibleUnits(rows,run),[1n,4n,15n,4n])
  assert.equal(calls,1)
  assert.deepEqual(await visibleUnits(rows,async()=>[undefined,other]),[1n,undefined,15n,undefined])
  assert.deepEqual(await visibleUnits(rows,async()=>{throw Error('offline')}),[1n,undefined,undefined,undefined])
  for (const change of [{id:42n},{status:1},{borrowerTokenId:14n},{collateralAsset:'0x0000' as const},
    {collateralAssetType:1},{collateralTokenId:6n},{collateralQuantity:0n},{collateralQuantity:2n**256n}])
    assert.equal(currentUnits(loan,{...detail,...change}),undefined)
})

test('wallet notices preserve the selected network in every language', () => {
  for (const key of Object.keys(walletLabels)) for (const language of languages) {
    const text = translate(language, key)
    if (language !== 'en' && key !== 'Wallet') assert.notEqual(text, key, language + ' / ' + key)
    assert.deepEqual(text.match(/\{[^}]*\}/g), key.match(/\{[^}]*\}/g))
    if (key.includes('WalletConnect')) assert.ok(text.includes('WalletConnect'))
  }
})
