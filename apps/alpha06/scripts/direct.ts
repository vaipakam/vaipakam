import { receiptBoundary } from './receiptBoundary.ts'
import { SIGNED_OFFER_FIELDS, signedTakerStage } from '@vaipakam/lib/signedOfferWire'
import { zeroAddress, zeroHash } from 'viem'
import { original as retiredDeployment } from '../src/privateDeployment.ts'
import signed from '@vaipakam/contracts/abis/SignedOfferFacet.json'
import { recipientSnapshot } from '../src/offerRecipients.ts'
import {advancePage,discover} from '../src/buyers.ts'
import {automatic,sendAuto,previewAuto} from '../src/automatic.ts'
import deployments from '@vaipakam/contracts/deployments.json'
import settings from '@vaipakam/contracts/abis/AutoLifecycleSettingsFacet.json'
import {manage,reviewManagement,submitManagement} from '../src/management.ts'
import type {Abi} from 'viem'
import * as privateLoan from '../src/privateOffer.ts'
import { previewClaims, submitClaims } from '../src/claimBatch.ts'
import assert from 'node:assert/strict'
import { toFunctionSelector, toHex, parseEther, parseAbi, type Address, type EIP1193Provider } from 'viem'
import { assets, type Pair, type Quote } from '../src/model.ts'
import {
  clients,
  diamond,
  portfolioAbi,
  type Offer,
  prepare,
  inspect,
  pay,
  execute,
  marketAccess,
  enableAccess,
  signTerms,
  walletTerms,
  sender,
  recentOffers,
  inventory,
} from '../src/protocol.ts'
import { previewAtomic, borrowAtomic } from '../src/atomic.ts'
import { routeStep } from '../src/routing.ts'
import { action, createRequest, details, findRequest, permitTask } from '../src/replaceLoan.ts'
import { requestWindow } from '../src/conversion.ts'
import { register, signProof, security, setting } from '../src/protection.ts'
import { balances, estimate, move } from '../src/funds.ts'
import type { Position } from '../src/protocol.ts'
type Session = { account: Address; provider: EIP1193Provider; pair: Pair }
export type Visit = (
  stage: string,
  session: Session,
  fixture?: { handover?: number; ruleSlot?: number; orders?: Quote[]; id?: number; other?: Address; proof?: string; onPosted?: () => Promise<void> },
) => Promise<void>
export async function direct(accounts: Address[], connect: (account: Address) => Promise<Session>, visit: Visit) {
  const [a, b, user] = accounts
  const amount = parseEther('100'),
    collateral = parseEther('0.08')
  const mint = parseAbi(['function mint(address,uint256)'])
  async function setup(account: Address) {
    const k = await connect(account)
    if (account === a) await visit('welcome', k)
    const terms = await walletTerms(account, k.provider)
    assert.equal(terms.kind, 'required')
    await signTerms(terms, console.log)
    const access = await marketAccess(k.pair, account, k.provider)
    assert.ok(!access.access.stop, access.access.stop)
    if (access.access.setup) await enableAccess(access, console.log)
    await sender(account, k.provider, console.log)('mint', [account, parseEther('500')], assets.mUSDC, mint)
    return k
  }
  const lenders = [await setup(a), await setup(b)]
  const borrower = await setup(user)
  await borrower.provider.request({
    method: 'eth_sendTransaction',
    params: [{ from: user, to: assets.WETH, value: toHex(collateral * 2n), data: '0xd0e30db0', gas: '0x20000' }],
  })
  {
    const checkpoint = await borrower.provider.request({method:'evm_snapshot'} as never)
    const start = await clients(borrower.provider,user).latest()
    const lp = lenders[0].provider
    const t = {pair:borrower.pair,lend:true,amount,collateral,days:3,rate:500}
    await privateLoan.depositGap(t,a,lp,amount,console.log)
    await visit('privateOffer',lenders[0],{other:user})
    const invite = async () => privateLoan.decode(await privateLoan.signPrivate(await privateLoan.draft(t,a,user,lp,1)),borrower.provider)
    const limited = (provider:EIP1193Provider)=>({
     request: async (req:any)=>req.method==='eth_call' && req.params[0].data.startsWith(toFunctionSelector('readySpendable(address,address)')) ? toHex(amount-1n,{size:32}) : provider.request(req)
    }) as EIP1193Provider
    await assert.rejects(privateLoan.draft(t,a,user,limited(lp),1),/Ready balance/)
    let offline=false
    const interrupted={request:async (req:any)=>{
      if(offline)throw Error('Disconnected')
      const value=await lp.request(req)
      if(req.method==='eth_signTypedData_v4')offline=true
      return value
    }} as EIP1193Provider
    const saved=await privateLoan.signPrivate(await privateLoan.draft(t,a,user,interrupted,1))
    assert.ok(offline)
    await assert.rejects(privateLoan.decode(saved,interrupted),/Cannot verify/)
    const one=await privateLoan.decode(saved,borrower.provider)
    await assert.rejects(privateLoan.check(one.offer,user,limited(borrower.provider),one.signature),/Ready balance/)
    await assert.rejects(privateLoan.check(one.offer,b,lenders[1].provider,one.signature),/wallet named/)
    const retired = btoa(JSON.stringify({ ...one, deployment: retiredDeployment }))
    await assert.rejects(privateLoan.decode(retired, borrower.provider), /earlier deployment|Unsupported offer deployment/)
    assert.equal(SIGNED_OFFER_FIELDS.length, 55)
    assert.deepEqual(privateLoan.typed(one.offer).types.SignedOffer, SIGNED_OFFER_FIELDS)
    // Compare the actual contract with the shared seven access schedules.
    // Vary signed timestamps around a pinned block, never the machine clock.
    const named = user.toLowerCase() as Address
    const listed = b
    const selection = recipientSnapshot(a, [named, listed, toHex(0x1000, { size: 20 })], named)
    const root = selection.root
    const { client } = clients(lp, a)
    const at = start.timestamp
    const schedules = [
      [zeroAddress, zeroHash, 0n, 0n],
      [named, zeroHash, 0n, 0n],
      [zeroAddress, root, 0n, 0n],
      [named, zeroHash, 0n, at],
      [zeroAddress, root, 0n, at],
      [named, root, at, 0n],
      [named, root, at, at + 60n],
    ] as const
    let checks = 0
    for (const [allowedTaker, takerRoot, list, everyone] of schedules) {
      const boundaries = [list, everyone].filter(t => t > 0n)
      for (const boundary of boundaries.length ? boundaries : [at]) {
        for (const delta of boundaries.length ? [-1n, 0n, 1n] : [0n]) {
          const offset = at - boundary - delta
          const listOpenAt = list ? list + offset : 0n
          const openToAllAt = everyone ? everyone + offset : 0n
          const rule = { allowedTaker, takerRoot, listOpenAt, openToAllAt }
          const wire = { allowedTaker, takerRoot, listOpenAt: String(listOpenAt), openToAllAt: String(openToAllAt) }
          for (const taker of [named, listed, accounts[3]]) {
            const verdict = await client.readContract({
              address: diamond, abi: signed as Abi, functionName: 'signedTakerVerdict',
              args: [rule, taker, selection.proofFor(taker) ?? []], blockNumber: start.number,
            })
            const expected = signedTakerStage(wire, taker, at, taker === listed && takerRoot === root)
            assert.equal(verdict === 0, expected === null)
            checks++
          }
        }
      }
    }
    assert.equal(checks, 54)
    const forListed = selection.proofFor(listed)!
    const listOnly = { allowedTaker: zeroAddress, takerRoot: root, listOpenAt: 0n, openToAllAt: 0n }
    const wrongProof = await client.readContract({
      address: diamond, abi: signed as Abi, functionName: 'signedTakerVerdict',
      args: [listOnly, toHex(0x1000, { size: 20 }), forListed], blockNumber: start.number,
    })
    assert.notEqual(wrongProof, 0)
    console.log('All seven signed offer schedules verified at 54 wallet and time boundaries')
    const beforeCancel = await privateLoan.details(one.offer,a,lp)
    assert.equal(beforeCancel.remaining,amount)
    assert.equal(beforeCancel.ready,amount)
    assert.equal(beforeCancel.gap,0n)
    await privateLoan.cancel(one.offer,a,lp,console.log)
    assert.equal((await privateLoan.details(one.offer,a,lp)).remaining,0n)
    const accept = (x: typeof one) => privateLoan.check(x.offer,user,borrower.provider,x.signature)
    await assert.rejects(accept(one),/Filled or cancelled/)
    const two = await invite()
    await privateLoan.fill(await accept(two),console.log)
    await assert.rejects(accept(two),/Filled or cancelled/)
    const [position] = (await inventory(user,borrower.provider)).loans
    assert.ok(position.borrower && position.principal===amount && position.collateral===collateral)
    assert.ok((await inventory(a,lp)).loans.some(x=>x.id===position.id&&!x.borrower))
    const tip = await clients(borrower.provider,user).latest()
    assert.ok(await borrower.provider.request({method:'evm_revert',params:[checkpoint]} as never))
    await borrower.provider.request({method:'anvil_mine',params:[toHex(tip.number-start.number),'0xa']} as never)
    console.log('Private loan and cancellation verified')
  }
  for (const [index, k] of lenders.entries()) {
    const { pair, account, provider } = await connect(k.account)
    if (index === 0) {
      for (const lend of [false, true]) {
        const { review: low } = await prepare(
          { pair, lend, amount, collateral: parseEther('0.001'), rate: 500, days: 3 },
          account,
          provider,
        )
        assert.ok(low.stop && low.floor! > low.trade.collateral && low.amountCap! < amount)
        await assert.rejects(execute(low, console.log), /eligibility changed/)
      }
    }
    if (index === 0) await visit('post', { pair, account, provider })
    if (index === 0) {
      await visit('createRule', { pair, account, provider })
      await visit('datedRule', { pair, account, provider })
    }
    const { review } = await prepare(
      { pair, lend: true, amount, collateral, rate: 500 + index * 50, days: 3 },
      account,
      provider,
    )
    assert.ok(!review.stop && !review.setup, review.stop || review.setup)
    await execute(review, console.log, false, review.band.outside)
  }
  const { pair, provider } = borrower
  await visit('request', borrower, {
    onPosted: async () => {
      const { orders } = await inventory(user, provider)
      assert.equal(orders.length, 1)
      assert.ok(!orders[0].lender && orders[0].pair.id === pair.id)
      assert.equal(orders[0].open, amount)
      const { client, latest } = clients(provider, user)
      const now = (await latest()).timestamp
      const posted = (await client.readContract({
        address: diamond,
        abi: portfolioAbi,
        functionName: 'getOfferDetails',
        args: [BigInt(orders[0].id)],
        blockTag: 'latest',
      })) as Offer
      assert.equal(posted.expiresAt, (now / 86400n + 1n) * 86400n)
      assert.equal(posted.dueBy, (now / 86400n + 4n) * 86400n - 1n)
      assert.equal(Number(posted.durationDays), 3)
    },
  })
  // Let both offers pass the contract's minimum terms age.
  await provider.request({ method: 'anvil_mine', params: ['0x4', '0xa'] } as never)
  const { snapshot } = await recentOffers(user, provider, pair, [])
  const orders = [...snapshot.orders.values()].filter(
    (o): o is Quote => !!o && [a, b].some((x) => x.toLowerCase() === o.owner.toLowerCase()),
  )
  assert.equal(new Set(orders.map((o) => o.owner.toLowerCase())).size, 2)
  assert.equal(orders.length, 2)
  await receiptBoundary(user, provider, pair, orders)
  await visit('atomic', borrower, { orders })
  const trade = routeStep(pair, orders, 0)
  trade.route!.atomic = true
  const plan = await previewAtomic(trade, user, provider)
  assert.equal(plan.apr, 525)
  assert.equal(plan.stake, collateral * 2n)
  assert.equal(plan.amount, amount * 2n)
  const ids = await borrowAtomic(
    plan,
    console.log,
    plan.legs.some((l) => l.r.band.outside),
  )
  assert.equal(ids.length, 2)
  const rows = (await inventory(user, provider)).loans
  for (const [index, id] of ids.entries()) {
    const row = rows.find((r) => r.id === Number(id))
    assert.ok(row?.borrower && row.status === 0)
    assert.equal(row.offerId, orders[index].id)
    assert.equal(row.principal, amount)
    assert.equal(row.collateral, collateral)
    assert.equal(row.rate, orders[index].rate)
  }
  await assert.rejects(previewAtomic(trade, user, provider), /order changed/i)
  console.log('Atomic loans verified', ids)
  const id = Number(ids[0])
  const seller=await connect(orders[0].owner.toLowerCase()===a.toLowerCase()?a:b)
  const borrowerLoan=rows.find(x=>x.id===id)!
  const sellerLoan=(await inventory(seller.account,seller.provider)).loans.find(x=>x.id===id)!
  const saleBranch=await provider.request({method:'evm_snapshot'} as never)
  const base=await clients(seller.provider,seller.account).latest()
  const buyer=lenders.find(k=>k.account.toLowerCase()!==seller.account.toLowerCase())!
  const isolated=await exerciseLifecycle(borrower,seller,buyer,id,connect,visit)
  const backupBuyer=await setup(accounts[3])
  const backupOffer=await prepare({pair,lend:true,amount,collateral,rate:500,days:3},backupBuyer.account,backupBuyer.provider)
  await execute(backupOffer.review,console.log,false,backupOffer.review.band.outside)
  const offer=await prepare({pair,lend:true,amount,collateral,rate:500,days:3},buyer.account,buyer.provider)
  await execute(offer.review,console.log,false,offer.review.band.outside)
  await provider.request({method:'anvil_mine',params:['0x21','0xa']} as never)
  const buyOrder=(await inventory(buyer.account,buyer.provider)).orders.find(o=>o.lender&&o.open===amount)
  assert.ok(buyOrder)
  const alternate=(await inventory(backupBuyer.account,backupBuyer.provider)).orders.find(o=>o.lender&&o.open===amount)!
  const found=await discover(sellerLoan)
  const refs=[buyOrder.id,alternate.id].map(String)
  const sources=refs.map(ref=>({kind:1,ref,slot:''}))
  for(const ref of refs)assert.ok(found.quotes.some(q=>q.source.kind===1&&q.source.ref===ref),JSON.stringify([found.partial,found.more,found.quotes.map(q=>q.source.ref)]))
  await assert.rejects(reviewManagement(sellerLoan,{kind:'sell',sources:[sources[0],sources[0]]}))
  await isolated(async()=>{
    const r=await reviewManagement(sellerLoan,{kind:'sell',sources})
    await submitManagement(r,()=>{})
    const after=await inventory(buyer.account,buyer.provider)
    assert.ok(after.loans.some(l=>l.id===id&&!l.borrower))
    assert.ok((await inventory(backupBuyer.account,backupBuyer.provider)).orders.some(o=>o.id===alternate.id))
    console.log('Verified two buyers, one transfer')
  })
  await isolated(async()=>{
    const reviewed=await reviewManagement(sellerLoan,{kind:'sell',sources})
    await sender(buyer.account,buyer.provider,()=>{})('cancelOffer',[BigInt(buyOrder.id)])
    await submitManagement(reviewed,()=>{})
    assert.ok((await inventory(backupBuyer.account,backupBuyer.provider)).loans.some(l=>l.id===id&&!l.borrower))
    console.log('Verified second buyer after first withdrew')
  })
  await visit('sell',seller,{id,other:buyer.account,proof:refs.join(',')})
  const height=(await clients(buyer.provider,buyer.account).latest()).number
  assert.ok(await provider.request({method:'evm_revert',params:[saleBranch]} as never))
  await provider.request({method:'anvil_mine',params:[toHex(height-base.number),'0xa']} as never)
  const timeBranch=await provider.request({method:'evm_snapshot'} as never)
  try {
    const [, , maturity, graceEnd]=await clients(provider,user).client.readContract({address:diamond,abi:portfolioAbi,functionName:'getLoanDeadlines',args:[BigInt(id)]}) as bigint[]
    for(const [when,stage,session] of [[maturity+1n,'grace',borrower],[graceEnd+1n,'elapsed',seller]] as const){
      await provider.request({method:'evm_setNextBlockTimestamp',params:[Number(when)]} as never)
      await provider.request({method:'evm_mine'} as never)
      if(stage==='elapsed')await visit('overdue',borrower,{id})
      await visit(stage,session,{id})
    }
  }finally{assert.ok(await provider.request({method:'evm_revert',params:[timeBranch]} as never))}
  await visit('lender', await connect(orders[0].owner.toLowerCase() === a.toLowerCase() ? a : b), { id })
  assert.ok(ids[0] && ids[1])
  const branch = await provider.request({ method: 'evm_snapshot' } as never)
  const abi = parseAbi([
    'function openBorrowing(uint256) returns(uint256)',
    'function borrowingOf(uint256) view returns(uint256)',
    'function gather(uint256,uint256)',
  ])
  const { client, wallet } = clients(provider, user)
  const setupGroup = async (fn: 'openBorrowing' | 'gather', args: [bigint] | [bigint, bigint]) => {
    const hash = await wallet.writeContract({ address: diamond, abi, functionName: fn, args })
    assert.equal((await client.waitForTransactionReceipt({ hash })).status, 'success')
  }
  await setupGroup('openBorrowing', [ids[0]])
  const group = await client.readContract({ address: diamond, abi, functionName: 'borrowingOf', args: [ids[0]] })
  await setupGroup('gather', [group, ids[1]])
  const members = (await inventory(user, provider)).loans.filter((l) => l.borrowingId === group)
  assert.equal(members.length, 2)
  await visit('groupPayment', borrower, { id })
  assert.ok(await provider.request({ method: 'evm_revert', params: [branch] } as never))
  await visit('reserves', borrower, { id })
  await visit('limits', borrower, { id })
  await visit('marketAccess', borrower)
  await visit('positions', borrower, { id })
  await refinance(
    { account: user, provider, pair, id, borrower: true },
    orders[0].owner.toLowerCase() === a.toLowerCase() ? b : a,
    connect,
    visit,
  )
  await heldPayout(
    { ...borrower, borrower: true, id: Number(ids[1]) },
    await connect(orders[1].owner.toLowerCase() === a.toLowerCase() ? a : b),
  )
  const backup = await connect(a)
  await visit('backup', backup, { other: user })
  const challenge = await security(user, a, backup.provider)
  assert.ok(challenge)
  const proof = await signProof(challenge)
  const owner = await connect(user)
  await visit('recovery', owner, { other: a, proof })
  const current = await security(user, user, owner.provider)
  assert.ok(current)
  await (await register(current, a, proof)).run(console.log)
  await protectedWithdrawal(owner, visit)
}

async function refinance(p: Position, other: Address, connect: (account: Address) => Promise<Session>, visit: Visit) {
  const d = await details(p)
  await action(d, 'Enable refinancing', {
    name: 'setAutoRefinanceCaps',
    args: [d.s.id, true, 500, d.now + 864000n],
  }).run(console.log)
  const allowed = await details(p)
  const expiry = requestWindow('5', allowed.caps.maxNewExpiry, allowed.now, allowed.grace)
  assert.ok(expiry)
  await (await createRequest(allowed, 450, 5, expiry, 'Refinance')).run(console.log)
  const posted = await details(p)
  assert.ok(posted.offerId && posted.live && posted.offer?.refinanceCarryOver)
  await permitTask(posted).run(console.log)
  const k = await connect(other)
  await visit('refinance', k, { id: Number(posted.offerId) })
  const request = await findRequest(posted.offerId, other, k.provider)
  const { review } = await prepare(request, other, k.provider)
  assert.ok(!review.stop && !review.setup, review.stop || review.setup)
  await execute(review, console.log, false, review.band.outside)
  const { provider } = await connect(p.account)
  const rows = (await inventory(p.account, provider)).loans

  assert.ok(rows.some((r) => r.id === p.id && r.status === 1))
  const replacement = rows.find((r) => r.offerId === Number(posted.offerId) && r.status === 0)
  assert.ok(replacement?.borrower)
  assert.equal(replacement.principal, d.old.principal)
  assert.equal(replacement.collateral, d.old.collateralAmount)
  assert.equal(replacement.rate, 450)
  console.log('Refinancing verified')
}
async function protectedWithdrawal({ account, provider, pair }: Session, visit: Visit) {
  const s = await security(account, account, provider)
  assert.ok(s)
  const delay = Number(s.bounds[0])
  await setting(s, 'Protect vault', 'enable', [delay]).run(console.log)
  await visit('vault', { account, provider, pair })
  const f = { account, provider, coin: 'mUSDC' as const, amount: parseEther('10') }
  const read = () => balances(account, provider)
  const initial = await read()
  const wallet = (s: Awaited<ReturnType<typeof read>>) => s.tokens.find((x) => x.coin === f.coin)!.wallet
  assert.equal(await estimate(f), 0n)
  await move(f, 0n, console.log)
  const queued = await read()
  assert.equal(wallet(queued), wallet(initial))
  const row = queued.queue.find((r) => r.amount === f.amount && r.coin === f.coin)
  assert.ok(row && row.releaseAt >= initial.timestamp + BigInt(delay))
  const release = { ...f, id: row.id }
  await assert.rejects(
    estimate(release),
    new RegExp(toFunctionSelector('PayoutNotDue(uint256,uint256)') + '|PayoutNotDue'),
  )
  await provider.request({ method: 'evm_setNextBlockTimestamp', params: [Number(row.releaseAt)] } as never)
  await provider.request({ method: 'evm_mine' } as never)
  await visit('release', { account, provider, pair })
  assert.equal(await estimate(release), f.amount)
  await move(release, f.amount, console.log)
  const after = await read()
  assert.equal(wallet(after), wallet(initial) + f.amount)
  assert.ok(!after.queue.some((r) => r.id === row.id))
  await assert.rejects(estimate(release), /Payout changed/)
  console.log('Protected withdrawal verified')
}

async function heldPayout(p: Position, lender: Session) {
  const { account, provider } = lender
  const holding = async () => (await inventory(account, provider)).loans.find((row) => row.id === p.id && !row.borrower)
  const free = async () => (await balances(account, provider)).tokens.find((t) => t.coin === p.pair.coin)!.free
  await pay(await inspect(p, parseEther('20'), 'Partial repayment'), console.log, () => {})
  const held = (await holding())?.held
  assert.ok(held && held >= parseEther('20'))
  if ((await inspect(p)).allowance)
    await sender(p.account, p.provider, console.log)('approve', [diamond, 0n], assets[p.pair.coin])
  await pay(await inspect(p), console.log, () => {})
  const row = await holding()
  assert.ok(row?.pending && row.held === held && row.credits?.length === 1)
  const before = await free()
  const review = await previewClaims([row], 'vault')
  assert.deepEqual(review.credits, row.credits)
  assert.ok(review.credits[0].amount >= held + parseEther('80'))
  await submitClaims(review, console.log)
  assert.equal(await free(), before + review.credits[0].amount)
  assert.ok(!(await holding())?.pending)
  await assert.rejects(previewClaims([row], 'vault'))
  console.log('Held lender payment and single claim verified')
}

// Both callers check an isolated Anvil endpoint before configuring the fixture.
export async function exerciseLifecycle(borrower:Session,seller:Session,buyer:Session,id:number,connect:(a:Address)=>Promise<Session>,visit:Visit, fresh?:Visit){
  const {account:user,provider,pair}=borrower
  assert.match(String(await provider.request({method:'web3_clientVersion'})),/anvil/i)
  const borrowerLoan=(await inventory(user,provider)).loans.find(l=>l.id===id&&l.borrower)!
  const sellerLoan=(await inventory(seller.account,seller.provider)).loans.find(l=>l.id===id&&!l.borrower)!
  const amount=borrowerLoan.principal
  const before=await manage(borrowerLoan)
  assert.equal(before.checks?.reason,'The renewal window has not opened.')
  assert.equal((await manage(sellerLoan)).worth?.sellerClaimsAhead,0n)
  const isolated=async(test:()=>Promise<void>)=>{
    const stamp=await provider.request({method:'evm_snapshot'} as never)
    try{await test()}finally{
      const tip=BigInt(await provider.request({method:'eth_blockNumber'}))
      assert.ok(await provider.request({method:'evm_revert',params:[stamp]} as never))
      const delta=tip-BigInt(await provider.request({method:'eth_blockNumber'}))
      if(delta) await provider.request({method:'anvil_mine',params:[toHex(delta),'0xa']} as never)
    }
  }
  const move=async(time:bigint)=>{
    await provider.request({method:'evm_setNextBlockTimestamp',params:[Number(time)]} as never)
    await provider.request({method:'evm_mine'} as never)
  }
  await isolated(async()=>{
    await assert.rejects(manage({...sellerLoan,account:borrower.account,provider}))
    await assert.rejects(reviewManagement(borrowerLoan,{kind:'extend'}))
    const end=before.dates![2]+864000n
    for(const actor of [borrower,seller]){
      const send=sender(actor.account,actor.provider,()=>{},false,undefined,settings as Abi)
      if(actor===borrower)await send('setAutoExtendBorrowerCaps',[0n,BigInt(id),true,400,600,end,amount])
      else await send('setAutoExtendLenderCaps',[BigInt(id),true,400,600,end])
    }
    await move(before.dates![2]-30n)
    const extension=await reviewManagement(borrowerLoan,{kind:'extend'})
    assert.match(extension.details.join(' '),/Total borrower charge/)
    await submitManagement(extension,()=>{})
    const next=await manage(borrowerLoan)
    assert.ok(next.dates![2]>before.dates![2])
    assert.equal(next.loan.principal,amount)
    console.log('Verified renewal and holder restrictions')
  })
  await visit('instruction',seller,{id})
  await isolated(async()=>{
    const rule={kind:'setRule',mode:1,consent:true,price:'',earliest:0n,end:(await manage(sellerLoan)).at+3600n} as const
    await assert.rejects(reviewManagement(borrowerLoan,rule))
    await assert.rejects(reviewManagement(sellerLoan,{...rule,consent:false}))
    await submitManagement(await reviewManagement(sellerLoan,rule),()=>{})
    assert.equal((await manage(sellerLoan)).instruction?.[1],true)
    await submitManagement(await reviewManagement(sellerLoan,{...rule,mode:2,price:'98.5',earliest:rule.end-1200n}),()=>{})
    const scheduled=(await manage(sellerLoan)).instruction!
    assert.equal(scheduled[0].priceBps,9850)
    assert.equal(scheduled[1],false)
    await move(rule.end+1n)
    assert.equal((await manage(sellerLoan)).instruction?.[1],false)
    await submitManagement(await reviewManagement(sellerLoan,{kind:'clearRule'}),()=>{})
    assert.equal((await manage(sellerLoan)).instruction?.[0].kind,0)
    console.log('Verified sale permission, replacement, expiry and clearing')
  })
  await visit('listing',seller,{id})
  await isolated(async()=>{
    const review=await reviewManagement(sellerLoan,{kind:'list',rate:'5.5',hours:'6',consent:true})
    await provider.request({method:'evm_mine'} as never)
    await submitManagement(review,()=>{})
    assert.ok((await manage(sellerLoan)).listing)
    await assert.rejects(reviewManagement(sellerLoan,{kind:'cancel'}),/Cancellation cooldown until/)
    await provider.request({method:'anvil_mine',params:['0x20','0xa']} as never)
    await submitManagement(await reviewManagement(sellerLoan,{kind:'cancel'}),()=>{})
    assert.equal((await manage(sellerLoan)).listing,0n)
  })
  await isolated(async()=>{
    await move(before.dates![3]+1n)
    await assert.rejects(inspect(borrowerLoan),/repayment period has ended/)
    const extra=parseEther('0.01')
    if(pair.pledge==='WETH')await provider.request({method:'eth_sendTransaction',params:[{from:user,to:assets[pair.pledge],value:toHex(extra),data:'0xd0e30db0',gas:'0x20000'}]})
    await pay(await inspect(borrowerLoan,extra,'Add collateral'),()=>{},()=>{})
    const after=await manage(borrowerLoan)
    assert.equal(after.loan.collateralAmount,before.loan.collateralAmount+extra)
    assert.equal(after.stage,'Grace ended')
    console.log('Verified post-grace collateral and closed repayment')
  })
  await isolated(async()=>{
    const adapter=deployments[84532].testnetMocks.mockSwapAdapter
    // Only the loopback test fork. Simulate adapter failure without changing asset prices.
    await provider.request({method:'anvil_setCode',params:[adapter,'0x60006000fd']} as never)
    await move(before.dates![3]+1n)
    for(let i=0;i<2;i++){
      if(i) await move(before.dates![3]+900n)
      await submitManagement(await reviewManagement(sellerLoan,{kind:'default'}),()=>{})
    }
    const fallback={...sellerLoan,status:4}
    const cure={...borrowerLoan,status:4}
    const state=await manage(fallback)
    assert.ok(state.split?.[5] && state.finish?.[2])
    await assert.rejects(reviewManagement(cure,{kind:'claim'}))
    await assert.rejects(reviewManagement(cure,{kind:'finish'}))
    for(const kind of ['finish','claim','retry'] as const) await isolated(async()=>{
      if(kind==='finish')await move(state.finish![2]+1n)
      const free=async()=>(await balances(seller.account,seller.provider)).tokens.find(t=>t.coin===pair.pledge)!.free
      const initial=await free()
      if (kind === 'retry') {
        // A refused sale no longer converts silently to a claim in kind.
        await assert.rejects(reviewManagement(fallback, {kind}), /FallbackSaleNotFilled|0xd990a993/)
        assert.equal(await free(), initial)
        assert.deepEqual((await manage(fallback)).split, state.split)
        console.log('Verified failed sale retry preserves the split')
        return
      }
      const review=await reviewManagement(kind==='finish'?cure:fallback,{kind})
      await submitManagement(review,()=>{})
      const current=(await inventory(user,provider)).loans.find(l=>l.id===id)
      assert.equal(current?.status,2)
      if(kind==='finish')await submitManagement(await reviewManagement({...sellerLoan,status:2},{kind:'claim'}),()=>{})
      assert.ok(await free()>initial)
      console.log('Verified fallback',kind,current.status)
    })
  })
  await isolated(async()=>{
    const advance={kind:'advance',source:{kind:2,ref:buyer.account,slot:'0'},amount:'50'} as const
    await assert.rejects(reviewManagement(sellerLoan,advance))
    // The test deployment leaves this switch off. Exercise both states on Anvil only.
    const admin=deployments[84532].admin as Address
    await provider.request({method:'anvil_setBalance',params:[admin,toHex(parseEther('5'))]} as never)
    const local=await connect(admin)
    const abi=parseAbi(['function setMinIntentFillNumeraire(uint256)','function setAdvancesEnabled(bool)','function setAdvanceSlot(address,address,uint8,bool,uint16)'])
    await sender(admin,local.provider,()=>{})('setAdvancesEnabled',[true],diamond,abi)
    await sender(admin,local.provider,()=>{})('setMinIntentFillNumeraire',[parseEther('20')],diamond,abi)
    const data=await automatic({...buyer,coin:'mUSDC'})
    const rule={kind:'Create rule' as const,plan:{pair,continuous:false,days:5,until:data.timestamp+864000n,cap:amount,min:amount/2n,rate:550,ltv:data.limits[assets[pair.pledge].toLowerCase()]}}
    await sendAuto(data,rule,await previewAuto(data,rule),()=>{})
    for(let i=0;i<2;i++){
      const d=await automatic({...buyer,coin:'mUSDC'})
      const fund={kind:'Add funds' as const,amount}
      const outcome=await sendAuto(d,fund,await previewAuto(d,fund),()=>{})
      if(!outcome.startsWith('Approval'))break
    }
    await sender(buyer.account,buyer.provider,()=>{})('setAdvanceSlot',[assets.mUSDC,assets[pair.pledge],0,true,8000],diamond,abi)
    await provider.request({method:'anvil_mine',params:['0x30','0xa']} as never)
    const free=async()=>(await balances(seller.account,seller.provider)).tokens.find(t=>t.coin==='mUSDC')!.free
    const initial=await free()
    await isolated(async()=>{
      const slotAbi=parseAbi(['function setBuyingSlot(address,address,uint8,bool,uint64)','function sellToSlot(uint256,address,uint8,uint256,uint64) returns(uint256)'])
      const send=sender(buyer.account,buyer.provider,()=>{},false,undefined,slotAbi)
      await send('setBuyingSlot',[assets.mUSDC,assets[pair.pledge],0,true,(await clients(buyer.provider,buyer.account).latest()).timestamp+3600n])
      await provider.request({method:'anvil_mine',params:['0x30','0xa']} as never)
      const admission=parseAbi(['function requireSellToSlotAdmissible(uint256,address,address,uint8) view returns(uint256)'])
      await clients(seller.provider,seller.account).client.readContract({address:diamond,abi:admission,
        functionName:'requireSellToSlotAdmissible',args:[BigInt(id),seller.account,buyer.account,0]})
      const q=await discover(sellerLoan)
      assert.ok(q.quotes.some(item=>item.source.kind===2&&item.source.ref.toLowerCase()===buyer.account.toLowerCase()),'Missing buying slot')
      await fresh?.('freshSlotSale',seller,{id,onPosted:async()=>{
        assert.ok((await inventory(buyer.account,buyer.provider)).loans.some(l=>l.id===id&&!l.borrower))
        assert.ok(await free()>initial)
        await assert.rejects(manage(sellerLoan))
      }})
      const end=(await manage(sellerLoan)).at+3600n
      const runSale=()=>send('sellToSlot',[BigInt(id),buyer.account,0,0n,end])
      await assert.rejects(runSale())
      const permission=await reviewManagement(sellerLoan,{kind:'setRule',mode:2,price:'98.5',earliest:0n,end,consent:true})
      await submitManagement(permission,()=>{})
      await runSale()
      assert.equal(await free(),initial+parseEther('98.5'))
      const holder=(await inventory(buyer.account,buyer.provider)).loans.find(x=>x.id===id&&!x.borrower)
      assert.ok(holder)
      await assert.rejects(manage(sellerLoan))
      assert.equal((await manage(holder)).instruction?.[1],false)
      console.log('Verified funded slot discovery and third-party instructed sale')
    })
    const page=await advancePage(await manage(sellerLoan),amount/2n,0)
    assert.ok(page.rows.some(row=>row.source.ref.toLowerCase()===buyer.account.toLowerCase()),'Advance discovery')
    const reviewed=await reviewManagement(sellerLoan,advance)
    await provider.request({method:'evm_mine'} as never)
    await submitManagement(reviewed,()=>{})
    const funded=await free()
    assert.ok(funded>initial)
    await assert.rejects(reviewManagement(sellerLoan,{kind:'list',rate:'5.5',hours:'6',consent:true}))
    assert.equal((await manage(sellerLoan)).debt?.[0].principalOwed,amount/2n)
    await assert.rejects(reviewManagement(sellerLoan,advance))
    await submitManagement(await reviewManagement(sellerLoan,{kind:'repayAdvance',amount:'10'}),()=>{})
    assert.equal(await free(),funded-parseEther('10'))
    assert.ok((await manage(sellerLoan)).debt![0].principalOwed<amount/2n)
    const add=sender(seller.account,seller.provider,()=>{})
    await add('approve',[diamond,parseEther('10')],assets.mUSDC)
    await add('depositToVault',[0,assets.mUSDC,0n,parseEther('10')])
    const balance=await free()
    const payoff=await reviewManagement(sellerLoan,{kind:'repayAdvance',amount:'45'})
    await provider.request({method:'evm_mine'} as never)
    await submitManagement(payoff,()=>{})
    const paid=balance-await free()
    assert.ok(paid>parseEther('40') && paid<parseEther('45'))
    assert.equal((await manage(sellerLoan)).debt?.[0].open,false)
    console.log('Verified advance, partial payment and capped payoff')
  })
  return isolated
}
