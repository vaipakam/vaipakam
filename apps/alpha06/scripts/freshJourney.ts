import { receiptBoundary } from './receiptBoundary.ts'
import {previewAtomic,borrowAtomic} from '../src/atomic.ts'
import {batchAbi} from '../src/claimPlan.ts'
import {decodeFunctionData,erc20Abi} from 'viem'
import { signCommitment } from '../src/vaultCommitment.ts'
import { offerPostCommitment, offerStake } from '@vaipakam/lib/offerPostCommitment'
import { parseEventLogs } from 'viem'
import { clients } from '../src/protocol.ts'
import { checkHandover } from '../src/checkHandover.ts'
import {homeRule} from '../src/homeRule.ts'
import {utcDate} from '../src/planning.ts'
import { security, setting } from '../src/protection.ts'
import { protectionView } from '../src/protectionView.ts'
import { items } from './items.ts'
import { previewClaims, submitClaims } from '../src/claimBatch.ts'
import { createWalletClient, encodeFunctionData } from 'viem'
import { balances, estimate, move } from '../src/funds.ts'
import { manage } from '../src/management.ts'
import { confirmations } from '../src/confirmations.ts'
import { availability, permission, changePermission, quoteInstant, executeInstant } from '../src/instant.ts'
import { automatic, previewAuto, sendAuto } from '../src/automatic.ts'
import assert from 'node:assert/strict'
import { createPublicClient, http, parseEther, parseAbi, toHex, type Address, type EIP1193Provider } from 'viem'
import { assets, pairs } from '../src/model.ts'
import * as privateLoan from '../src/privateOffer.ts'
import { snapshot, submit } from '../src/automationData.ts'
import {
  diamond, post, cancelOrder, inspectCancellation, reviewCancellation, remainingApproval,
  inspect,
  pay,
  prepare,
  execute, signAcceptance,
  inventory,
  recentOffers,
  walletTerms,
  signTerms,
  marketAccess,
  enableAccess,
  sender,
} from '../src/protocol.ts'
import { exerciseLifecycle, type Visit } from './direct.ts'
export async function run(url: string, deployed: Address, refresh: () => Promise<void>, visit: Visit, rentals = false, collateral = false, joint = false) {
  const chainId = joint ? 421614 : 84532
  assert.equal(url, joint ? 'http://127.0.0.1:8551' : 'http://127.0.0.1:8548')
  assert.equal(deployed.toLowerCase(), diamond.toLowerCase())
  const c = createPublicClient({ transport: http(url, { retryCount: 0 }) })
  const call = (method: string, params: unknown[] = []) => c.request({ method, params } as never)
  assert.match(String(await call('web3_clientVersion')), /anvil/i)
  assert.equal(await c.getChainId(), chainId)
  const accounts = (await call('eth_accounts')) as Address[]
  const pair = pairs.find((p) => p.id === 'mUSDC-mWETH')!
  const wallets: EIP1193Provider[] = []
  const forAccount = (account: Address) =>
    ({
      request: async ({ method, params }: any) => {
        if (method === 'eth_accounts') return [account]
        if (method === 'eth_sendTransaction') {
          assert.equal(params[0].from.toLowerCase(), account.toLowerCase())
          if (params[0].chainId !== undefined) assert.equal(Number(params[0].chainId), chainId)
          assert.equal(await c.getChainId(), chainId)
        }
        if (method === 'eth_sendTransaction' && !params[0].gas)
          params[0].gas = toHex((BigInt(await call('eth_estimateGas', params)) * 12n) / 10n + 20000n)
        return call(method, params)
      },
    }) as EIP1193Provider
  if (rentals || collateral) {
    const [owner, renter] = accounts
    assert.ok(owner && renter && owner !== renter)
    for (const account of [owner, renter]) await call('anvil_impersonateAccount', [account])
    const actor = (account: Address) => ({ account, provider: forAccount(account), pair })
    return items(actor(owner), actor(renter), visit, rentals, collateral)
  }
  for (const [i, account] of accounts.slice(0, 3).entries()) {
    // The harness changes chain ID after deploying. Anvil's unlocked
    // transaction signer still uses 31337. Use local node dispatch for
    // these disposable accounts only, retaining typed wallet signatures.
    await call('anvil_impersonateAccount', [account])
    const provider = forAccount(account)
    wallets.push(provider)
    const terms = await walletTerms(account, provider)
    assert.equal(terms.kind, 'required')
    if (i < 2) {
      await visit('freshTerms', {account, provider, pair}, {id:i})
      assert.equal((await walletTerms(account,provider)).kind, 'required', 'browser snapshot rollback')
    }
    await signTerms(terms, console.log)
    assert.equal((await walletTerms(account,provider)).kind, 'current')
    for (let n = 0; n < 8; n++) {
      const step = await marketAccess(pair, account, provider)
      if (step.access.unlock) {
        await call('evm_setNextBlockTimestamp', [Number(step.access.unlock) + 1])
        await call('evm_mine')
        await refresh()
      } else if (step.access.setup) await enableAccess(step, console.log)
      else {
        assert.ok(!step.access.stop, step.access.stop)
        break
      }
    }
    await sender(account, provider, console.log)(
      'mint',
      [account, parseEther('500')],
      i === 1 ? assets.mWETH : assets.mUSDC,
      parseAbi(['function mint(address,uint256)']),
    )
    if (i < 2) {
      // Separate fork snapshot so neither participant carries approvals into later journeys.
      const point = await call('evm_snapshot')
      try {
        const seed = async (fn: 'mint'|'approve', who: Address, amount: string) => {
          const data = encodeFunctionData({
            abi: parseAbi(['function approve(address,uint256)', 'function mint(address,uint256)']),
            functionName: fn, args: [who,parseEther(amount)],
          })
          const hash = await call('eth_sendTransaction',[{from:account,to:assets.mUSDC,data,gas:'0x7a120'}])
          assert.equal((await c.waitForTransactionReceipt({hash:hash as `0x${string}`})).status,'success')
        }
        if (i === 1) await seed('mint',account,'500')
        await seed('approve',diamond,i === 0 ? '250' : '750')
        await visit('freshApproval',{account,provider,pair})
        // Cover the full addition in the vault, then leave an unrelated approval in place.
        await seed('approve',diamond,'500')
        await sender(account,provider,console.log)('depositToVault',[0,assets.mUSDC,0n,parseEther('500')])
        await seed('approve',diamond,i === 0 ? '250' : '750')
        await visit('freshVaultFunding',{account,provider,pair})
      } finally {
        assert.ok(await call('evm_revert',[point]))
      }
    }
    if (i === 0) await visit('freshLend', { account, provider, pair })
  }
  const [lender, borrower] = accounts
  const [lp, bp] = wallets
  const amount = parseEther('100')
  const t = { pair, lend: true, amount, collateral: parseEther('0.08'), days: 3, rate: 500 }
  if (joint) {
    const key = {account:lender,provider:lp,coin:'mUSDC' as const}
    const source = {account:lender,provider:lp,pair}
    const target = {account:borrower,provider:bp,pair}
    const terms = {pair,amount:2n*amount,collateral:2n*t.collateral,days:3,apr:650}
    async function deposit() {
      const funds = {kind:'Add funds' as const,amount}
      for (let i=0;i<2;i++) {
        const state = await automatic(key)
        const preview = await previewAuto(state,funds)
        await sendAuto(state,funds,preview,console.log)
        if (!preview.token) break
      }
    }
    await deposit()
    for (const days of [5,6,7]) {
      const state = await automatic(key)
      const now = Number(state.timestamp)*1000
      const cap = days === 7 ? 2n*amount : amount
      const plan = homeRule(pair,utcDate(now,days),now,cap,cap,days === 7 ? 700 : 650,4500,
        state.limits[assets[pair.pledge].toLowerCase()],state.minimum,0n)!
      const action = {kind:'Create rule' as const,plan}
      await sendAuto(state,action,await previewAuto(state,action),console.log)
    }
    for (const rule of (await automatic(key)).rules)
      await changePermission(source,await permission(source,rule.slot),console.log)
    await priceHistory()
    await assert.rejects(quoteInstant(target,terms),/No full instant quote/)
    await deposit()
    await priceHistory()
    await assert.rejects(quoteInstant(target,{...terms,apr:600}),/No full instant quote/)
    const plan = await quoteInstant(target,terms)
    assert.ok(plan.native && plan.fills.length === 2)
    assert.deepEqual(plan.fills.map(f => f.amount),[amount,amount])
    assert.equal(plan.apr,650)
    await visit('freshJoint',target)
    const opened = await executeInstant(plan,plan.unusual,console.log)
    assert.equal(opened.loans.length,2)
    assert.equal(opened.loans[0].borrowingId,opened.loans[1].borrowingId)
    assert.equal((await automatic(key)).available,0n)
    console.log('Verified two shared-balance rules, exact total, per-fill APR and one borrowing')
    return
  }
  for (const lend of [true,false]) {
    const [maker, provider, viewer, wallet] = lend ? [lender,lp,borrower,bp] as const : [borrower,bp,lender,lp] as const
    const before = [...confirmations(maker)!]
    const point = await call('evm_snapshot')
    try {
      for (const rate of [500,600]) {
        const {review} = await prepare({...t,lend,rate},maker,provider)
        assert.ok(!review.stop && !review.setup,review.stop || review.setup)
        await execute(review,console.log,false,review.band.outside)
        await call('anvil_mine',['0x3','0xa'])
        await refresh()
      }
      const book = (await recentOffers(viewer,wallet,pair,[])).snapshot.orders
      const orders = [...book.values()].filter(o => o !== undefined).filter(o => o.owner.toLowerCase() === maker.toLowerCase())
      assert.equal(orders.length,2)
      if (lend) await receiptBoundary(viewer, wallet, pair, orders)
      await visit('freshCombination',{account:viewer,provider:wallet,pair},{orders})
      if (!lend) {
        await visit('freshBudget',{account:viewer,provider:wallet,pair},{orders})
        // Exercise a real revert after the first valid call. Replay the same
        // signed batch unchanged to prove both the principal and nonces survived.
        const saved = [...confirmations(viewer)!]
        const branch = await call('evm_snapshot')
        try {
          const allowance = () => c.readContract({address:assets.mUSDC,abi:erc20Abi,functionName:'allowance',args:[viewer,diamond]})
          let rejected = false
          const probe = {request: async (payload:any) => {
            const tx = payload.params?.[0]
            if (payload.method === 'eth_sendTransaction' && tx.to.toLowerCase() === diamond.toLowerCase()) {
              const decoded = decodeFunctionData({abi:batchAbi,data:tx.data})
              assert.equal(decoded.functionName,'multicall')
              const calls = decoded.args[0]
              assert.equal(calls.length,2)
              assert.ok(calls.every(item=>!item.allowFailure))
              const bad = encodeFunctionData({abi:batchAbi,functionName:'multicall',args:[[calls[0],calls[0]]]})
              const hash = await call('eth_sendTransaction',[{...tx,data:bad}])
              const reverted = await c.waitForTransactionReceipt({hash:hash as `0x${string}`})
              assert.equal(reverted.status,'reverted')
              assert.equal(reverted.logs.length,0)
              assert.equal(await allowance(),amount*2n)
              rejected = true
            }
            return wallet.request(payload)
          }} as EIP1193Provider
          const plan = await previewAtomic({...t,amount:amount*2n,route:{orders,index:0,atomic:true}},viewer,probe)
          if (plan.legs.some(({r}) => r.tokenWarning || r.warning)) {
            await assert.rejects(borrowAtomic(plan,console.log,false),/Review the loan warnings/)
            console.log('Verified lender warning acknowledgement required')
          }
          const opened = await borrowAtomic(plan,console.log,true)
          assert.ok(rejected && opened.length === 2 && new Set(opened).size === 2)
          assert.equal(await allowance(),0n)
          console.log('Verified lender batch rollback, approval, nonce reuse after revert and two loans')
        } finally {
          assert.ok(await call('evm_revert',[branch]))
          const history = confirmations(viewer)!
          history.splice(0,history.length,...saved)
        }
      }
      const whole = await prepare({...t,lend,amount:2n*amount,collateral:2n*t.collateral,rate:lend?600:500},maker,provider)
      await execute(whole.review,console.log,false,whole.review.band.outside)
      await call('anvil_mine',['0x3','0xa'])
      await refresh()
      const live = (await recentOffers(viewer,wallet,pair,[])).snapshot.orders
      const choices = [...live.values()].filter(o=>o !== undefined).filter(o=>o.owner.toLowerCase()===maker.toLowerCase())
      assert.equal(choices.length,3)
      await visit('freshCompare',{account:viewer,provider:wallet,pair},{orders:choices})
    } finally {
      assert.ok(await call('evm_revert',[point]))
      const history = confirmations(maker)!
      history.splice(0,history.length,...before)
      await refresh()
    }
  }
  const { review } = await prepare(t, lender, lp)
  assert.ok(!review.stop && !review.setup, review.stop || review.setup)
  await execute(review, console.log, false, review.band.outside)
  await call('anvil_mine', ['0x3', '0xa'])
  await refresh()
  const offers = (await recentOffers(borrower, bp, pair, [])).snapshot.orders
  const take = [...offers.values()].find((o) => o?.owner.toLowerCase() === lender.toLowerCase())
  assert.ok(take)
  // Review the confirmed offer from the local chain before accepting it.
  await visit('freshHomeBorrow', {account: borrower, provider: bp, pair}, {orders:[take]})
  await visit('freshBorrow', {account: borrower, provider: bp, pair}, {orders:[take]})
  // Cross a whole-day boundary on an isolated deployment, then restore
  // the ordinary fixed-term flow and its original balances and approvals.
  const previousReceipts = [...(confirmations(borrower) ?? [])]
  assert.ok(previousReceipts.length, 'Borrower setup receipt missing')
  const branch = await call('evm_snapshot')
  try {
    const now=Number((await c.getBlock()).timestamp)
    const dueBy=(Math.floor(now/86400)+5)*86400-1
    const deadline={dueBy,expiry:dueBy-86400}
    const request={...t,lend:false,limit:true,days:4,deadline}
    const initial=(await prepare(request,borrower,bp)).review
    assert.ok(!initial.stop && !initial.setup,initial.stop||initial.setup)
    const params=post(request,initial.time,initial.band.outside,initial.stamp)
    assert.equal(params.durationDays,0n)
    assert.equal(params.dueBy,BigInt(dueBy))
    await execute(initial,console.log,false,initial.band.outside)
    const held=(await inventory(borrower,bp)).orders.find(o=>o.dueBy===dueBy)
    assert.ok(held && held.term==='dated' && !held.expired)
    const cooldown = await reviewCancellation(held, borrower, bp)
    assert.ok(cooldown.until && cooldown.until > cooldown.at && cooldown.until - cooldown.at <= 300n)
    const active=async()=> (await recentOffers(lender,lp,pair,[])).snapshot.orders.get(held.id)!
    const early=await active()
    assert.equal(early.days,4)
    await call('evm_setNextBlockTimestamp',[dueBy-3*86400-3600])
    await call('evm_mine')
    await refresh()
    await assert.rejects(prepare({...t,days:4,take:early},lender,lp),/window or term changed/)
    const live=await active()
    assert.equal(live.days,3)
    await visit('freshHomeLend',{account:lender,provider:lp,pair},{orders:[live]})
    await visit('freshDated',{account:lender,provider:lp,pair},{orders:[live]})
    // Roll over while the wallet prompt is open. Only the exact token approval
    // may have been sent. The old acceptance must never be submitted.
    let signed=false, sends=0
    const delayWallet={request:async (payload:any)=>{
      if(payload.method==='eth_sendTransaction') sends++
      const answer=await lp.request(payload)
      if(payload.method.startsWith('eth_sign')){
        signed=true
        await call('evm_setNextBlockTimestamp',[dueBy-3*86400+1])
        await call('evm_mine')
      }
      return answer
    }} as EIP1193Provider
    const delayed=(await prepare({...t,days:3,take:live},lender,delayWallet)).review
    assert.ok(!delayed.stop && !delayed.setup,delayed.stop||delayed.setup)
    await assert.rejects(execute(delayed,console.log,false,delayed.band.outside),/window or term changed/)
    assert.ok(signed)
    assert.equal(sends,1)
    assert.equal((await active()).days,2)
    console.log('Verified cross-day signature refused before submission')
    await call('evm_setNextBlockTimestamp',[deadline.expiry])
    await call('evm_mine')
    const expired=(await inventory(borrower,bp)).orders.find(o=>o.id===held.id)
    assert.ok(expired?.expired && expired.term==='dated')
    assert.equal((await reviewCancellation(expired,borrower,bp)).until, undefined)
    await cancelOrder(expired,borrower,bp,console.log,await inspectCancellation(expired,borrower,bp))
    assert.ok(!(await inventory(borrower,bp)).orders.some(o=>o.id===held.id))
    console.log('Verified due-by rollover, refusal and expired cancellation')
  } finally {
    assert.ok(await call('evm_revert',[branch]))
    // The node snapshot cannot roll back the harness tab's receipt history.
    // Restore the same pre-branch history so latest() still enforces its block.
    const history = confirmations(borrower)!
    history.splice(0,history.length,...previousReceipts)
    assert.ok(history[0].block <= (await c.getBlock()).number)
  }
  const acceptance = await prepare({ ...t, lend: false, take }, borrower, bp)
  assert.ok(acceptance.review.stamp?.line && !acceptance.review.stop, acceptance.review.stop)
  // Use the actual acceptance builder with an Anvil wallet. The boundary
  // signatures are never broadcast. The live fixture terms are executed below.
  assert.ok(acceptance.offer)
  const deadline = (await c.getBlock()).timestamp + 600n
  let prompts = 0
  const observed = {request: async (payload: any) => {
    if (payload.method.startsWith('eth_sign') || payload.method==='eth_sendTransaction') prompts++
    return bp.request(payload)
  }} as EIP1193Provider
  const reviewAt = (line:number) => ({...acceptance.review, provider:observed, stamp:{line,discount:0}})
  await assert.rejects(signAcceptance(reviewAt(0), acceptance.offer, deadline, console.log), /Liquidation terms unavailable/)
  assert.equal(prompts,0)
  const line=acceptance.review.stamp.line
  const [,message] = await signAcceptance(reviewAt(line), acceptance.offer, deadline, console.log)
  assert.equal(prompts,1)
  assert.equal((message as Record<string, unknown>).minLiquidationLtvBps,line)
  assert.equal((message as Record<string, unknown>).maxLiqDiscountBps,0)
  const directHash = await execute(acceptance.review, console.log, false, acceptance.review.band.outside)
  // Anvil rollback restores chain state but leaves previous tab receipts in memory.
  const opening = (kind: number, hash: string) => {
    const row = confirmations(borrower)?.find(item=>item.hash===hash)?.opened[0]
    assert.ok(row?.sourceRef, 'Missing companion event')
    assert.equal(row.sourceKind, kind)
    assert.equal(row.lender.toLowerCase(), lender.toLowerCase())
    return row
  }
  assert.equal(BigInt(opening(0,directHash).sourceRef!), BigInt(take.id))
  const [loan] = (await inventory(borrower, bp)).loans
  assert.ok(loan.borrower && loan.principal === amount)
  assert.ok((await inventory(lender, lp)).loans.some((l) => l.id === loan.id && !l.borrower))
  console.log('Post, accept and both positions verified')
  await sender(borrower, bp, console.log)(
    'mint',
    [borrower, amount],
    assets.mUSDC,
    parseAbi(['function mint(address,uint256)']),
  )
  // A third local wallet supplies a request. Neither holder hands over debt.
  const savedHandover = await call('evm_snapshot')
  // A successful simulation needs the existing payment allowance. Set it only in the disposable fixture.
  try {
    const incoming = accounts[2], provider = wallets[2]
    const send = sender(incoming,provider,console.log)
    await send('mint',[incoming,t.collateral],assets.mWETH,parseAbi(['function mint(address,uint256)']))
    await send('approve',[diamond,t.collateral],assets.mWETH)
    const time = (await c.getBlock()).timestamp
    const proposed = {...t,lend:false,days:2}
    const draft = (await prepare(proposed,incoming,provider)).review
    const params = post(proposed,time,draft.band.outside,draft.stamp)
    const until = time+300n
    const proof = await signCommitment(clients(provider,incoming),diamond,until,
      window=>offerPostCommitment(params,offerStake(params),window,BigInt(loan.id)),()=>{})
    const hash = await send('createTakeoverOffer',[BigInt(loan.id),params,until,proof])
    const {logs} = await c.getTransactionReceipt({hash})
    const handover = parseEventLogs({
      abi:parseAbi(['event OfferCreated(uint256 indexed offerId,address indexed creator,uint8 offerType)']),logs,
    })[0].args.offerId
    await call('anvil_mine',['0x4','0xa'])
    await refresh()
    assert.equal(await checkHandover(borrower,bp,BigInt(loan.id),BigInt(take.id)), 'unlinked')
    assert.equal(await checkHandover(borrower,bp,BigInt(loan.id),handover), 'allowance')
    await sender(borrower,bp,console.log)("approve",[diamond,amount],assets.mUSDC)
    assert.equal(typeof await checkHandover(borrower,bp,BigInt(loan.id),handover), 'bigint')
    await visit('freshHandoverLender', { account: lender, provider: lp, pair }, {id:loan.id})
    await visit('freshHandover', { account: borrower, provider: bp, pair }, { id: loan.id, handover:Number(handover) })
  } finally {
    assert.ok(await call('evm_revert',[savedHandover]))
    await call('anvil_mine',['0x10','0x1'])
    await refresh()
  }
  await visit('freshPosition',{account:borrower,provider:bp,pair},{id:loan.id})
  const borrowerSession = { account: borrower, provider: bp, pair }
  const lenderSession = { account: lender, provider: lp, pair }
  await visit('freshLenderManage', lenderSession, { id: loan.id })
  const free = async () => (await balances(borrower, bp)).tokens.find((t) => t.coin === pair.pledge)!.free
  const prior = await free()
  const pledged = (await manage(loan)).loan.collateralAmount
  await visit('freshRelease', borrowerSession, {
    id: loan.id,
    onPosted: async () => {
      const current = await manage(loan)
      const amountReleased = parseEther('0.001')
      assert.equal(current.loan.collateralAmount, pledged - amountReleased)
      assert.equal(current.loan.principal, amount)
      assert.equal(await free(), prior + amountReleased)
      console.log('Verified collateral release to borrower vault')
    },
  })
  assert.ok(loan.due)
  const deadlines = await c.readContract({
    address: diamond,
    abi: parseAbi(['function getLoanDeadlines(uint256) view returns(uint256,uint256,uint256,uint256)']),
    functionName: 'getLoanDeadlines',
    args: [BigInt(loan.id)],
  })
  for (const timestamp of [deadlines[2] + 1n, deadlines[3] + 1n]) {
    const restore = await call('evm_snapshot')
    try {
      await call('evm_setNextBlockTimestamp', [Number(timestamp)])
      await call('evm_mine')
      await refresh()
      const step = timestamp > deadlines[3] ? 'freshAfterGrace' : 'freshDeadlines'
      await visit(step, borrowerSession, { id: loan.id })
      await visit(step, lenderSession, { id: loan.id, other: borrower })
    } finally {
      assert.ok(await call('evm_revert', [restore]))
    }
  }
  async function priceHistory() {
    const latest = await c.getBlock()
    await call('evm_setNextBlockTimestamp', [Number((latest.timestamp / 3600n + 1n) * 3600n)])
    await call('evm_mine')
    await refresh()
    for (let n = 0; n < 2; n++) {
      await sender(lender, lp, console.log)(
        'checkpointHourlyPrices',
        [[assets.mUSDC, assets.mWETH]],
        diamond,
        parseAbi(['function checkpointHourlyPrices(address[])']),
      )
      await call('evm_increaseTime', [3600])
      await call('evm_mine')
      await refresh()
    }
  }
  const stamp = await call('evm_snapshot')
  try {
    await priceHistory()
    const buyer = { account: accounts[2], provider: wallets[2], pair }
    await exerciseLifecycle(
      borrowerSession,
      lenderSession,
      buyer,
      loan.id,
      async (account) => {
        await call('anvil_impersonateAccount', [account])
        return { account, provider: forAccount(account), pair }
      },
      async () => {},
      visit,
    )
  } finally {
    const tip = BigInt((await call('eth_blockNumber')) as string)
    assert.ok(await call('evm_revert', [stamp]))
    // Keep subsequent reads above any receipt recorded inside the isolated branch.
    // Keep each local mining request bounded. Retrying a timed-out write could mine twice.
    const restored = BigInt((await call('eth_blockNumber')) as string)
    for (let left = tip - restored; left > 0n; left -= 16n) {
      await call('anvil_mine', [toHex(left < 16n ? left : 16n), '0x1'])
    }
    assert.equal(BigInt((await call('eth_blockNumber')) as string), tip)
  }
  const state = await snapshot(loan)
  await submit(
    state,
    { name: 'fundBorrowingReserve', deposit: { kind: 1, amount: 1n }, label: 'Test collateral reserve' },
    console.log,
  )
  assert.equal((await snapshot(loan)).reserve?.collateralReserve, 1n)
  console.log('Reserve confirmed')
  await privateLoan.depositGap(t, lender, lp, amount, console.log)
  const invite = async () =>
    privateLoan.decode(await privateLoan.signPrivate(await privateLoan.draft(t, lender, borrower, lp, 1)), bp)
  const first = await invite()
  await privateLoan.cancel(first.offer, lender, lp, console.log)
  const cancelled = await privateLoan.state(first.offer, lender, lp)
  assert.equal(cancelled.consumed, 0n)
  assert.equal(cancelled.status, 'Filled or cancelled')
  await assert.rejects(privateLoan.check(first.offer, borrower, bp, first.signature), /Filled or cancelled/)
  const second = await invite()
  const privateHash = await privateLoan.fill(await privateLoan.check(second.offer, borrower, bp, second.signature), console.log)
  assert.equal((await privateLoan.state(second.offer, borrower, bp)).status, 'Filled or cancelled')
  assert.equal((await inventory(borrower, bp)).loans.length, 2)
  // Signed fills currently accept a stored offer and report its ID.
  assert.ok(BigInt(opening(0,privateHash).sourceRef!) > 0n)
  console.log('Private cancellation and fill verified')
  const key = { account: lender, provider: lp, coin: 'mUSDC' as const }
  const funds = { kind: 'Add funds' as const, amount }
  for (let i = 0; i < 2; i++) {
    const balance = await automatic(key)
    const preview = await previewAuto(balance, funds)
    await sendAuto(balance, funds, preview, console.log)
    if (!preview.token) break
  }
  assert.equal((await automatic(key)).available, amount)
  console.log('Lending balance confirmed')
  const source = { account: lender, provider: lp, pair }
  assert.equal(await availability(source), undefined)
  const balance = await automatic(key)
  const action = {
    kind: 'Create rule' as const,
    plan: homeRule(pair, utcDate(Number(balance.timestamp)*1000, 4), Number(balance.timestamp)*1000,
      amount, amount, 550, 4500, balance.limits[assets[pair.pledge].toLowerCase()], balance.minimum, 0n)!,
  }
  await sendAuto(balance, action, await previewAuto(balance, action), console.log)
  const [rule] = (await automatic(key)).rules
  // Two rules compete for a single deposit. Keep the existing instant
  // execution scenario independent of the extra rule.
  const beforeSecond = await call('evm_snapshot')
  try {
    const extra = { ...action, plan: { ...action.plan, rate: 650 } }
    const current = await automatic(key)
    await sendAuto(current, extra, await previewAuto(current, extra), console.log)
    const shared = await automatic(key)
    assert.equal(shared.available, amount)
    assert.deepEqual(shared.rules.map(r => r.couldFill), [amount, amount])
    await visit('freshFunding', { account: lender, provider: lp, pair })
    await visit('freshFunding', { account: borrower, provider: bp, pair })
  } finally {
    assert.ok(await call('evm_revert', [beforeSecond]))
    // Replace the reverted rule's block so the wallet's confirmed height stays reachable.
    await call('evm_mine')
  }
  assert.equal(rule.again, false)
  assert.equal(rule.maxDurationDays,4)
  assert.equal(rule.lendUntil,action.plan.until)
  await priceHistory()
  await visit('freshRuleBook',{account:lender,provider:lp,pair})
  await visit('freshRuleBook',{account:borrower,provider:bp,pair})
  await changePermission(source, await permission(source, rule.slot), console.log)
  await priceHistory()
  await visit('freshInstant', { account: borrower, provider: bp, pair })
  const quote = await quoteInstant(
    { account: borrower, provider: bp, pair },
    { pair, amount, collateral: t.collateral, days: 3, apr: 600 },
  )
  const instant = await executeInstant(quote, quote.unusual, console.log)
  assert.equal(BigInt(opening(2,instant.openingHash).sourceRef!), BigInt(rule.slot))
  assert.equal(instant.amount, amount)
  assert.equal(instant.rateBps, 550n)
  assert.equal((await automatic(key)).rules[0].livePrincipal, amount)
  console.log('Instant borrowing confirmed')
  // The original wallet mint covers only principal. Fund interest on Anvil too.
  await sender(borrower, bp, console.log)(
    'mint',
    [borrower, parseEther('1')],
    assets.mUSDC,
    parseAbi(['function mint(address,uint256)']),
  )
  const quotePayment = await inspect(loan)
  const paidHash = await pay(quotePayment, console.log, () => {})
  const leftover = await remainingApproval(quotePayment, paidHash)
  assert.ok(leftover > 0n && leftover < quotePayment.cap)
  const pending = async () => (await inventory(lender, lp)).loans.find((l) => l.id === loan.id && !l.borrower)
  const row = await pending()
  assert.ok(row?.pending && row.credits?.length === 1)
  const credit = row.credits[0]
  const assetsNow = async () => (await balances(lender, lp)).tokens.find((t) => t.coin === credit.coin)!
  const before = await assetsNow()
  const claimFunds = { ...credit, account: lender, provider: lp }
  const checkClaim = async () => {
    const credited = await assetsNow()
    assert.equal(credited.free, before.free + credit.amount)
    assert.equal(credited.wallet, before.wallet)
    assert.ok(!(await pending())?.pending)
  }
  await visit('freshClaim', lenderSession, { id: loan.id, onPosted: checkClaim })
  await call('anvil_mine', ['0x4', '0x1'])
  const reviewed = await previewClaims([row], 'wallet')
  assert.equal(reviewed.request.args[0].length, 1)
  const receipts: string[] = []
  const progress = (_message: string, hash?: string) => {
    if (hash) receipts.push(hash)
  }
  await submitClaims(reviewed, progress, (credits) => assert.deepEqual(credits, [credit]))
  assert.equal(receipts.length, 1)
  await checkClaim()
  // Refuse the second transaction under protection, then restore the claimed state.
  const locked = await call('evm_snapshot')
  try {
    const vault = await c.readContract({
      address: diamond,
      abi: parseAbi(['function getUserVaultAddress(address) view returns (address)']),
      functionName: 'getUserVaultAddress',
      args: [lender],
    })
    const recovery = accounts[5]
    const expiry = (await c.getBlock()).timestamp + 3600n
    const wallet = createWalletClient({ account: recovery, transport: http(url) })
    const sig = await wallet.signTypedData({
      domain: { name: 'Vaipakam Vault', version: '1', chainId: 84532, verifyingContract: vault },
      types: {
        RecoveryProof: [
          { name: 'account', type: 'address' },
          { name: 'diamond', type: 'address' },
          { name: 'nonce', type: 'uint256' },
          { name: 'expiry', type: 'uint64' },
        ],
      },
      primaryType: 'RecoveryProof',
      message: { account: lender, diamond, nonce: 0n, expiry },
    })
    const owner = [lender, 0n, '0x'] as const
    const protection = parseAbi([
      'function requestRecoveryAddress(address,(address,uint64,bytes),(address,uint64,bytes))',
      'function enable(uint32,(address,uint64,bytes))',
      'function lock((address,uint64,bytes))',
    ])
    for (const data of [
      encodeFunctionData({
        abi: protection,
        functionName: 'requestRecoveryAddress',
        args: [recovery, owner, [recovery, expiry, sig]],
      }),
      encodeFunctionData({ abi: protection, functionName: 'enable', args: [172800, owner] }),
      encodeFunctionData({ abi: protection, functionName: 'lock', args: [owner] }),
    ])
      await sender(lender, lp, console.log)(
        'protect',
        [data],
        vault,
        parseAbi(['function protect(bytes) returns (bytes)']),
      )
    await assert.rejects(estimate(claimFunds))
    await checkClaim()
    console.log('Verified claim retained after refused withdrawal')
    const lockedState = await security(lender, lender, lp)
    assert.ok(lockedState)
    assert.equal(protectionView(lockedState).state, 'Locked')
    await setting(lockedState, 'Unlock', 'requestUnlock').run(console.log)
    const pending = await security(lender, lender, lp)
    assert.ok(pending && pending.pending[2] > pending.now)
    assert.equal(protectionView(pending).canApply, false)
    await call('evm_setNextBlockTimestamp', [Number(pending.pending[2])])
    await call('evm_mine')
    const due = await security(lender, lender, lp)
    assert.ok(due && protectionView(due).canApply)
    await setting(due, 'Apply', 'applyChange', [4, '0x'+'0'.repeat(40)]).run(console.log)
    const applied = await security(lender, lender, lp)
    assert.ok(applied && !applied.core[1] && applied.core[0] && !applied.pending[2])
    console.log('Verified delayed unlock and application')
  } finally {
    assert.ok(await call('evm_revert', [locked]))
    await call('anvil_mine', ['0xa', '0x1'])
  }
  await move(claimFunds, await estimate(claimFunds), progress)
  assert.equal(receipts.length, 2)
  assert.notEqual(receipts[0], receipts[1])
  assert.equal((await assetsNow()).wallet, before.wallet + credit.amount)
  assert.equal((await assetsNow()).free, before.free)
  console.log('Verified separate claim and withdrawal receipts')
}
