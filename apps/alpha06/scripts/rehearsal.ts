import deployments from '@vaipakam/contracts/deployments.json'
import claimFunctions from '@vaipakam/contracts/abis/ClaimFacet.json'
import { toHex, parseEventLogs, isAddressEqual } from 'viem'
import { verifyForkStages } from './forkStages.ts'
import { candidateChecks, verifyFixture } from './candidateChecks.ts'
import { estimate, move } from '../src/funds.ts'
import {checkAccess} from './access.ts'
import {items} from './items.ts'
import { confirmations } from '../src/confirmations.ts'
import { changedRows } from '../src/marketChanges.ts'
import { marketSnapshot } from '../src/protocol.ts'
import { exerciseSafe } from './safe.ts'
import { verified } from './verify.ts'
import views from '@vaipakam/contracts/abis/LenderIntentViewFacet.json'
import type { Abi } from 'viem'
import { groupMixed } from '../src/automationData.ts'
import { mixedParts } from '../src/instantPlan.ts'
import { topUp } from './reserve.ts'
import assert from 'node:assert/strict'
import { direct, type Visit } from './direct.ts'
import { createPublicClient, http, parseEther, parseAbi, erc20Abi, type Address, type EIP1193Provider } from 'viem'
import { baseSepolia } from 'viem/chains'
import { assets, pairs } from '../src/model.ts'
import { automatic, previewAuto, sendAuto } from '../src/automatic.ts'
import { previewClaims, submitClaims } from '../src/claimBatch.ts'
import {
  prepare,
  execute,
  walletTerms,
  signTerms,
  marketAccess,
  enableAccess,
  recentOffers,
  diamond,
  inventory,
  inspect,
  pay,
  sender,
} from '../src/protocol.ts'
import { availability, permission, changePermission, quoteInstant, executeInstant } from '../src/instant.ts'
export async function run(url: string, browser: Visit | undefined, height: string, hashAtFork: string) {
  // A cold gas estimate can require hundreds of sequential archive reads.
  // Keep a finite deadline on the local fork without retrying submissions.
  const c = createPublicClient({ chain: baseSepolia, transport: http(url, { retryCount: 0, timeout: 600000 }) })
  const call = (method: string, params: unknown[] = []) => c.request({ method, params } as never)
  if (
    !/^http:\/\/127\.0\.0\.1:\d+$/.test(url) ||
    !String(await call('web3_clientVersion'))
      .toLowerCase()
      .includes('anvil') ||
    (await c.getChainId()) !== 84532 ||
    (await c.getBlockNumber()) !== BigInt(height) ||
    (await c.getBlock({ blockTag: 'latest' })).hash !== hashAtFork
  )
    throw Error('Expected a fresh local Base Sepolia fork')
  console.log('Anvil fork ready')
  const archivedLender = '0xE87319e4F4Cd0A0bD6FF2c087D038AC90d6023Cb',
    archivedBorrower = '0xbb8919589B6F261D10D49b991Ac04bE4cd70476C'
  const pair = pairs.find((p) => p.id === 'mUSDC-WETH')!
  const t = { pair, amount: parseEther('100'), collateral: parseEther('0.08'), days: 3, apr: 600 }
  const accounts = (await call('eth_accounts')) as Address[]
  assert.equal(accounts.length, 4)
  async function connect(account: Address) {
    if (!accounts.includes(account)) await call('anvil_impersonateAccount', [account])
    const provider = {
      request: async ({ method, params }: any) => {
        if (method === 'eth_accounts') return [account]
        // Emulate wallet gas headroom for calls without an explicit gas limit.
        if (method === 'eth_sendTransaction' && !params[0].gas) {
          const estimate = BigInt(await call('eth_estimateGas', params))
          params[0].gas = '0x' + ((estimate * 12n) / 10n + 20000n).toString(16)
        }
        return call(method, params ?? [])
      },
    } as EIP1193Provider
    return { account, provider, pair }
  }
  await candidateChecks(c, archivedLender, archivedBorrower)
  // Impersonation cannot sign the vault typed data. Use a fresh local Anvil signer.
  const lender = accounts[3]
  // Archived vault funds would change both the collateral split and withdrawal delta.
  const borrower = accounts[2]
  const before = await call('evm_snapshot')
  const safeBranch = await call('evm_snapshot')
  await exerciseSafe(call, accounts[0])
  assert.ok(await call('evm_revert', [safeBranch]))
  // Keep interest accrual and activation independent of archive response latency.
  await call('anvil_setBlockTimestampInterval', [10])
  async function priceHistory() {
    const { provider } = await connect(lender)
    const send = sender(lender, provider, console.log)
    const start = (await c.getBlock()).timestamp / 3600n
    for (const step of [1n, 2n, 3n]) {
      await call('evm_setNextBlockTimestamp', [Number((start + step) * 3600n)])
      await call('evm_mine')
      if (step < 3n) await send('checkpointHourlyPrices', [[assets.mUSDC, assets.WETH]], diamond,
        parseAbi(['function checkpointHourlyPrices(address[])']))
    }
  }
  // Browser transactions run on a branch and never become fixtures for later tests.
  const completed: string[] = []
  const visit: Visit = async (stage, session, fixture) => {
    if (!browser) return
    const saved = await call('evm_snapshot')
    try {
      await verified(browser, stage, session, fixture)
    } finally {
      assert.ok(await call('evm_revert', [saved]))
    }
    completed.push(stage)
  }
  // A wallet remembers confirmed block heights even across local snapshot restores.
  async function restore(height: unknown) {
    const tip = await c.getBlock({ blockTag: 'latest' })
    assert.ok(await call('evm_revert', [height]))
    const base = await c.getBlock({ blockTag: 'latest' })
    if (tip.number > base.number) await call('anvil_mine', ['0x' + (tip.number - base.number).toString(16), '0xa'])
  }
  {
    // Exercise the shared asset limits through the same reviews as the browser.
    const ruleBranch = await call('evm_snapshot')
    const actor = await connect(accounts[0])
    const other = pairs.find((p) => p.id === 'mUSDC-mWETH')!
    const third = pairs.find((p) => p.id === 'mUSDC-tLIQ')!
    const terms = await walletTerms(actor.account, actor.provider)
    assert.equal(terms.kind, 'required')
    await signTerms(terms, console.log)
    for (const collateral of [pair, other, third]) {
      for (let attempt = 0; attempt < 6; attempt++) {
        const check = await marketAccess(collateral, actor.account, actor.provider)
        const { access } = check
        if (access.unlock) {
          await call('evm_setNextBlockTimestamp', [Number(access.unlock) + 1])
          await call('evm_mine')
        } else if (access.setup) await enableAccess(check, console.log)
        else {
          assert.ok(!access.stop, access.stop)
          break
        }
      }
    }
    const rulesForAsset = () => automatic({ ...actor, coin: 'mUSDC' })
    const empty = await rulesForAsset()
    assert.deepEqual(empty.slotLimits, [16n, 4n])
    assert.equal(empty.rules.length, 0)
    const create = (collateral: typeof pair, offset: number) => ({
      kind: 'Create rule' as const,
      plan: {
        pair: collateral,
        continuous: false,
        days: 3,
        until: empty.timestamp + BigInt(10 + offset) * 86400n,
        cap: t.amount,
        min: t.amount,
        rate: 550,
        ltv: 4500,
      },
    })
    const add = async (collateral: typeof pair, offset: number) => {
      const data = await rulesForAsset()
      const action = create(collateral, offset)
      await sendAuto(data, action, await previewAuto(data, action), () => {})
    }
    for (let i = 0; i < 4; i++) await add(pair, i)
    const four = await rulesForAsset()
    assert.equal(four.rules.length, 4)
    await assert.rejects(previewAuto(four, create(other, 4)), /existing end date/)
    assert.deepEqual((await rulesForAsset()).rules, four.rules)
    await add(other, 0)
    const five = await rulesForAsset()
    assert.equal(five.rules.length, 5)
    assert.ok(
      five.rules.some(
        (r) =>
          r.collateralAsset.toLowerCase() === assets.mWETH.toLowerCase() && r.lendUntil === create(other, 0).plan.until,
      ),
    )
    for (let i = 5; i < 16; i++) await add(i < 9 ? pair : other, i % 4)
    const full = await rulesForAsset()
    assert.equal(full.rules.length, 16)
    await assert.rejects(previewAuto(full, create(third, 0)), /rule limit/)
    assert.deepEqual((await rulesForAsset()).rules, full.rules)
    await restore(ruleBranch)
    assert.equal((await rulesForAsset()).rules.length, 0)
    console.log('Shared closing dates and total rule capacity verified')
  }
  const accessBranch = await call("evm_snapshot")
  await checkAccess(await connect(accounts[1]))
  await restore(accessBranch)
  const assetBranch=await call("evm_snapshot")
  await items(await connect(accounts[0]),await connect(accounts[2]),visit)
  await restore(assetBranch)
  const fresh = await call('evm_snapshot')
  await priceHistory()
  await direct(accounts, connect, visit)
  await restore(fresh)
  {
    const { provider } = await connect(lender)
    const terms = await walletTerms(lender, provider)
    assert.equal(terms.kind, 'required')
    await signTerms(terms, console.log)
    assert.equal((await walletTerms(lender, provider)).kind, 'current')
    const access = await marketAccess(pair, lender, provider)
    if (access.access.setup) await enableAccess(access, console.log)
    await priceHistory()
    const send = sender(lender, provider, console.log)
    const key = { account: lender, provider, coin: 'mUSDC' } as const
    const original = (await automatic(key)).available
    await send('mint', [lender, t.amount], assets.mUSDC, parseAbi(['function mint(address,uint256)']))
    const add = { kind: 'Add funds' as const, amount: t.amount }
    for (let i = 0; i < 2; i++) {
      const balance = await automatic(key)
      const preview = await previewAuto(balance, add)
      await sendAuto(balance, add, preview, console.log)
      if (!preview.token) break
    }
    assert.equal((await automatic(key)).available, original + t.amount)
    await verifyFixture(c, lender)
    console.log('Built on disposable fork: two completed mUSDC/WETH hours and 100 mUSDC added to lending balance')
  }

  const weth = () =>
    c.readContract({ address: assets.WETH, abi: erc20Abi, functionName: 'balanceOf', args: [borrower] })
  const original = await weth()
  const l = await connect(lender)
  if ((await availability({ ...l, pair: pairs.find((p) => p.id === 'mUSDC-mWETH')! })) === undefined)
    throw Error('Mock WETH must be ineligible')
  const d = await automatic({ ...l, coin: 'mUSDC' })
  const action = {
    kind: 'Create rule' as const,
    plan: {
      pair,
      continuous: false,
      cap: t.amount,
      min: t.amount,
      ltv: 4500,
      days: 3,
      rate: 550,
      until: d.timestamp + 10n * 86400n,
    },
  }
  const review = await previewAuto(d, action)
  console.log(await sendAuto(d, action, review, console.log))
  const wethRule = (r: typeof d.rules[number]) => r.collateralAsset.toLowerCase() === assets.WETH.toLowerCase()
  const created = (await automatic({ ...l, coin: 'mUSDC' })).rules.filter(r =>
    wethRule(r) && !d.rules.some(prev => wethRule(prev) && prev.slot === r.slot))
  assert.equal(created.length, 1)
  assert.equal(created[0].lendUntil, action.plan.until)
  const ruleSlot = created[0].slot
  console.log('Created WETH rule in slot', ruleSlot, 'until', String(action.plan.until))
  const p = await permission(l, ruleSlot)
  if (p.consent.fills || p.reason) throw Error('Unexpected lender setup')
  console.log('Initial eligibility and opt-in verified')
  await visit('rules', l, { ruleSlot })
  await changePermission(l, p, console.log)
  await call('evm_mine')
  const b = await connect(borrower)
  const borrowerTerms = await walletTerms(borrower, b.provider)
  assert.equal(borrowerTerms.kind, 'required')
  await signTerms(borrowerTerms, console.log)
  const borrowerAccess = await marketAccess(pair, borrower, b.provider)
  if (borrowerAccess.access.setup) await enableAccess(borrowerAccess, console.log)
  const hash = await call('eth_sendTransaction', [
    {
      from: borrower,
      to: assets.WETH,
      value: '0x' + t.collateral.toString(16),
      data: '0xd0e30db0',
      gas: '0x20000',
    },
  ])
  if ((await c.waitForTransactionReceipt({ hash })).status !== 'success') throw Error('WETH wrap failed')
  console.log('Collateral wrapped')
  // Never silently post a request, use a partial fill or exceed the borrower's limit.
  for (const limit of [{ apr: 549 }, { amount: parseEther('101') }, { collateral: parseEther('0.05') }]) {
    let refused = false
    try {
      await quoteInstant(b, { ...t, ...limit })
    } catch {
      refused = true
    }
    if (!refused) throw Error('Incompatible instant request accepted')
  }
  const mixed = await call('evm_snapshot')
  const taker = await connect(accounts[1])
  const agreement = await walletTerms(taker.account, taker.provider)
  assert.equal(agreement.kind, 'required')
  await signTerms(agreement, console.log)
  const market = await marketAccess(pair, taker.account, taker.provider)
  if (market.access.setup) await enableAccess(market, console.log)
  const maker = await connect(accounts[0])
  const terms = await walletTerms(maker.account, maker.provider)
  assert.equal(terms.kind, 'required')
  await signTerms(terms, console.log)
  const access = await marketAccess(pair, maker.account, maker.provider)
  if (access.access.setup) await enableAccess(access, console.log)
  await sender(maker.account, maker.provider, console.log)(
    'mint',
    [maker.account, t.amount],
    assets.mUSDC,
    parseAbi(['function mint(address,uint256)']),
  )
  const { review: posted } = await prepare({ ...t, lend: true, rate: 500, days: 3 }, maker.account, maker.provider)
  await execute(posted, console.log, false, posted.band.outside)
  await call('anvil_mine', ['0x4', '0xa'])
  const book = await recentOffers(borrower, b.provider, pair, [])
  const offer = [...book.snapshot.orders.values()].find(
    (o) => o?.owner.toLowerCase() === maker.account.toLowerCase(),
  )
  assert.ok(offer)
  const shorter = await quoteInstant(b, { ...t, days: 2, orders: [offer] })
  assert.equal(shorter.source.offerId, BigInt(offer.id))
  assert.equal(shorter.rate, 500)
  await call('eth_sendTransaction', [
    {
      from: taker.account,
      to: assets.WETH,
      value: '0x' + (2n * t.collateral).toString(16),
      data: '0xd0e30db0',
      gas: '0x20000',
    },
  ])
  const route = await quoteInstant(taker, {
    ...t,
    amount: t.amount * 2n,
    collateral: t.collateral * 2n,
    orders: [offer],
  })
  assert.equal(route.apr, 525)
  assert.equal(route.sources.length, 2)
  assert.equal(route.sources[1].slot, ruleSlot)
  await visit('mixed', taker, { ruleSlot, orders: [offer] })
  const opened = await executeInstant(route, route.unusual, console.log)
  assert.equal(opened.loans.length, 2)
  const changes = changedRows(confirmations(taker.account) ?? [], Date.now())
  const updates = await marketSnapshot(taker.account, taker.provider, changes)
  assert.deepEqual(updates.opened?.map(x => x.loanId).sort(), opened.loans.map(x => Number(x.loanId)).sort())
  for (const l of opened.loans) assert.equal(l.amount, t.amount)
  const parts = mixedParts(opened.loans)!
  assert.ok(await groupMixed(taker, parts, console.log))
  await assert.rejects(groupMixed(taker, parts, console.log))
  console.log('Mixed route verified')
  await restore(mixed)
  const q = await quoteInstant(b, t)
  console.log('Preview', q.rate, q.wallet, q.vault, q.unusual)
  if (q.rate !== 550 || q.wallet !== t.collateral || q.source.slot !== ruleSlot) throw Error('Quote mismatch')
  await visit('instant', b, { ruleSlot })
  const loan = await executeInstant(q, q.unusual, console.log)
  if (loan.amount !== t.amount || loan.collateral !== t.collateral || loan.rateBps !== 550n)
    throw Error('Receipt mismatch')
  console.log('Confirmed loan', loan.loanId)
  const lenderSession = await connect(lender)
  const rules = await automatic({ ...lenderSession, coin: 'mUSDC' })
  if (rules.rules.find((r) => wethRule(r) && r.slot === ruleSlot)?.livePrincipal !== t.amount) throw Error('Lender exposure mismatch')
  await changePermission(lenderSession, await permission(lenderSession, ruleSlot), console.log)
  if ((await permission(lenderSession, ruleSlot)).consent.fills) throw Error('Revocation failed')
  await visit('returns', lenderSession, { ruleSlot })
  const reinvest = { kind: 'Reinvest' as const, rule: rules.rules.find((r) => wethRule(r) && r.slot === ruleSlot)! }
  await sendAuto(rules, reinvest, await previewAuto(rules, reinvest), console.log)
  assert.ok((await automatic({ ...lenderSession, coin: 'mUSDC' })).rules.find((r) => wethRule(r) && r.slot === ruleSlot)?.again)
  const send = sender(borrower, b.provider, console.log)
  const mint = parseAbi(['function mint(address,uint256)'])
  await send('mint', [borrower, parseEther('101')], assets.mUSDC, mint)
  const position = { ...b, id: Number(loan.loanId), borrower: true }
  await visit('repay', b, { id: position.id })
  await visit('payoff', b, { id: position.id })
  const branch = await call('evm_snapshot')
  await topUp(position, visit)
  const tip = await c.getBlock({ blockTag: 'latest' })
  assert.ok(await call('evm_revert', [branch]))
  // The wallet remembers confirmed blocks even after a local snapshot rollback.
  const restored = await c.getBlock({ blockTag: 'latest' })
  await call('anvil_mine', ['0x' + (tip.number - restored.number).toString(16), '0xa'])
  await pay(await inspect(position, parseEther('20'), 'Partial repayment'), console.log, () => {})
  const payoff = await inspect(position)
  if (payoff.due >= t.amount) throw Error('Expected reduced debt')
  if (payoff.allowance) await send('approve', [diamond, 0n], assets.mUSDC)
  await pay(await inspect(position), console.log, () => {})
  const row = (await inventory(borrower, b.provider)).loans.find((r) => r.id === position.id)
  if (!row || row.status !== 1) throw Error('Loan still open')
  // Discover the loan as the keeper would. The borrower is a non-owner
  // caller and cannot rely on the lender's privileged manual roll path.
  async function candidate() {
    const [rows] = (await c.readContract({
      address: diamond,
      abi: views as Abi,
      functionName: 'getRollableIntentLoans',
      args: [0n, 256n],
      blockTag: 'latest',
    })) as [Array<{ loanId: bigint; owner: Address; open: boolean; slot: number }>, bigint]
    return rows.find((r) => r.loanId === loan.loanId)
  }
  const ready = await candidate()
  assert.ok(ready && !ready.open && ready.slot === ruleSlot && ready.owner.toLowerCase() === lender.toLowerCase())
  const keeper = b
  await sender(keeper.account, keeper.provider, console.log)(
    'rollIntentLoan',
    [loan.loanId],
    diamond,
    parseAbi(['function rollIntentLoan(uint256)']),
  )
  assert.equal(await candidate(), undefined)
  const rolled = await automatic({ ...(await connect(lender)), coin: 'mUSDC' })
  assert.ok(rolled.available >= rules.available + t.amount)
  console.log('Reinvestment verified')
  // Local switch-on branch. Roll back before testing the manual path.
  const claimBranch = await call('evm_snapshot')
  try {
    const claimAbi = [...claimFunctions, ...parseAbi(['error ClaimRunNotAllowed(uint256 loanId,bool borrowerSide)'])]
    const admin = deployments[84532].admin as Address
    await call('anvil_setBalance', [admin, toHex(parseEther('5'))])
    const operator = await connect(admin)
    const configure = sender(admin, operator.provider, () => {})
    const configureClaim = (enabled: boolean) => configure('setClaimRunEnabled', [enabled], diamond, claimAbi as Abi)
    const consent = (allowed: boolean) => send('setClaimRunConsent', [loan.loanId, true, allowed], diamond, claimAbi as Abi)
    const run = () => sender(lender, lenderSession.provider, () => {})('runClaim', [loan.loanId, true], diamond, claimAbi as Abi)
    const vault = await c.readContract({
      address: diamond, abi: parseAbi(['function getUserVaultAddress(address) view returns (address)']),
      functionName: 'getUserVaultAddress', args: [borrower],
    })
    const vaultBalance = () => c.readContract({
      address: assets.WETH, abi: erc20Abi, functionName: 'balanceOf', args: [vault],
    })
    const withdrawable = () => c.readContract({
      address: diamond, abi: parseAbi(['function withdrawableNow(address,uint8,address,uint256) view returns (uint256)']),
      functionName: 'withdrawableNow', args: [borrower, 0, assets.WETH, 0n],
    })
    const enabled = () => c.readContract({
      address: diamond, abi: claimFunctions as Abi, functionName: 'claimRunEnabled',
    })
    const permission = async (active: boolean) => {
      const [owner, inForce] = await c.readContract({
        address: diamond, abi: claimFunctions as Abi, functionName: 'getClaimRunConsent', args: [loan.loanId, true],
      }) as [Address, boolean]
      assert.equal(inForce, active)
      if (active) assert.ok(isAddressEqual(owner, borrower))
    }
    const initial = await withdrawable()
    const held = await vaultBalance()
    assert.ok(held >= initial + t.collateral)
    assert.equal(await enabled(), false)
    await configureClaim(true)
    await permission(false)
    await consent(true)
    await permission(true)
    await configureClaim(false)
    await permission(true)
    await assert.rejects(run(), /ClaimRunNotAllowed/)
    await consent(false)
    await configureClaim(true)
    await permission(false)
    await assert.rejects(run(), /ClaimRunNotAllowed/)
    assert.equal(await withdrawable(), initial)
    await consent(true)
    const hash = await run()
    const receipt = await c.getTransactionReceipt({ hash })
    const logs = receipt.logs.filter(log => isAddressEqual(log.address, diamond))
    const events = parseAbi([
      'event ClaimRunFor(uint256 indexed loanId,bool indexed borrowerSide,address indexed holder,address runner)',
      'event BorrowerFundsClaimed(uint256 indexed loanId,address indexed claimant,address asset,uint256 amount,bool newBothClaimed)',
    ])
    const runs = parseEventLogs({ abi: events, logs, eventName: 'ClaimRunFor' })
    const claims = parseEventLogs({ abi: events, logs, eventName: 'BorrowerFundsClaimed' })
    assert.equal(runs.length, 1)
    assert.equal(claims.length, 1)
    assert.ok(claims[0].logIndex < runs[0].logIndex)
    const runEvent = runs[0].args
    assert.equal(runEvent.loanId, loan.loanId)
    assert.ok(runEvent.borrowerSide && isAddressEqual(runEvent.holder, borrower) && isAddressEqual(runEvent.runner, lender))
    const payout = claims[0].args
    assert.equal(payout.loanId, loan.loanId)
    assert.ok(isAddressEqual(payout.claimant, borrower) && isAddressEqual(payout.asset, assets.WETH))
    assert.equal(payout.amount, t.collateral)
    assert.equal(await vaultBalance(), held)
    assert.equal(await withdrawable(), initial + payout.amount)
    assert.equal(await weth(), original)
    await permission(false)
    await assert.rejects(previewClaims([row], 'wallet'), /Position changed|Position sold|Claim changed|ERC721NonexistentToken/)
    await assert.rejects(run(), /ClaimRunNotAllowed/)
    assert.equal(await vaultBalance(), held)
    assert.equal(await withdrawable(), initial + payout.amount)
    console.log('Claim switch, revocation, one release in the vault and replay refusal verified')
  } finally {
    await restore(claimBranch)
  }
  await visit('claim', b, { id: position.id })
  const claims = await previewClaims([row], 'wallet')
  console.log(await submitClaims(claims, console.log))
  const funds = { account: b.account, provider: b.provider, coin: 'WETH' as const, amount: t.collateral }
  assert.equal(await weth(), original)
  await move(funds, await estimate(funds), console.log)
  if ((await weth()) !== t.collateral + original) throw Error('Check collateral release')
  console.log('Partial repayment, payoff, claim and withdrawal verified')
  if (!(await call('evm_revert', [before]))) throw Error('Snapshot restore failed')
  if ((await weth()) !== original || (await call('eth_blockNumber')) !== height ||
      (await c.getBlock({ blockTag: 'latest' })).hash !== hashAtFork)
    throw Error('Fork not restored')
  if (browser) verifyForkStages(completed)
  console.log('Fork restored')
}
