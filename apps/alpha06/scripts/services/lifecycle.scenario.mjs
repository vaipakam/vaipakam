import { parseEther } from 'viem'
import { openLoan, WETH } from '@vaipakam/anvil-harness/lending'
import { openScenario } from '../../../keeper/e2e/harness/chain'
import { keeperEnvFor, tickNow } from '../../../keeper/e2e/harness/keeperEnv'
import { narrowFetchTo } from '../../../keeper/e2e/rehearsal/outbound'
import { runPeriodicSettle } from '../../../keeper/src/periodicSettle'
import { runPeriodicPreNotify } from '../../../agent/src/periodicPreNotify'
import { openingTerms } from '../../src/openings.ts'
import { phase } from '../../src/positionRules.ts'

// The venue needs local WETH to pay for collateral after a missed payment.
async function fundVenue(sc) {
  const venue = sc.fixture.artifact.testnetMocks.mockSwapAdapter
  const rpc = sc.node.control
  await rpc.setBalance(venue, parseEther('100'))
  await rpc.rpc('anvil_impersonateAccount', [venue])
  try {
    await rpc.rpc('eth_sendTransaction', [{
      from: venue, to: WETH, value: '0x' + parseEther('50').toString(16), data: '0xd0e30db0',
    }])
  } finally {
    await rpc.rpc('anvil_stopImpersonatingAccount', [venue])
  }
}

it('connects Alpha06 opening terms, indexed parties, reminders and a single keeper settlement', async () => {
  const sc = await openScenario()
  const guard = narrowFetchTo(sc.url)
  const local = globalThis.fetch
  const messages = []
  globalThis.fetch = async (input, init) => {
    if (input === 'https://api.telegram.org/botlocal-fixture/sendMessage') {
      messages.push(JSON.parse(init.body))
      return Response.json({ok: true})
    }
    return local(input, {...init, redirect: 'error'})
  }
  try {
    const k = await keeperEnvFor(sc, ['PERIODIC_SETTLE_ENABLED'], {indexer:true})
    await sc.diamondWrite('admin', 'setPeriodicInterestEnabled', [true])
    await sc.diamondWrite('admin', 'setMinPrincipalForFinerCadence', [parseEther('1000')])
    await fundVenue(sc)
    const {loanId, acceptBlock} = await openLoan(sc, {
      lender:'lender', borrower:'borrower', principalWeth:'1', collateralTliq:'5',
      rateBps:1200, days:90, cadence:1,
    })
    const logs = await sc.pub.getLogs({address:sc.diamond, fromBlock:acceptBlock, toBlock:acceptBlock})
    expect(openingTerms(logs, sc.diamond, sc.address('borrower'))).toMatchObject([
      {loanId, principal:parseEther('1'), days:90n, rate:1200n},
    ])
    await k.indexer.index()
    const row = () => k.shared.db.prepare(
      'SELECT * FROM loans WHERE chain_id=? AND loan_id=?'
    ).get(sc.chain.id, Number(loanId))
    const chats = new Map(['borrower','lender'].map((role,i)=>[sc.address(role).toLowerCase(),String(i+1)]))
    expect(row().borrower.toLowerCase()).toBe(sc.address('borrower').toLowerCase())
    expect(row().lender.toLowerCase()).toBe(sc.address('lender').toLowerCase())
    expect(row().periodic_interest_cadence).toBe(1)
    // A chat link alone is insufficient. Seed explicit reminder consent for the local subscribers.
    for (const wallet of chats.keys()) k.shared.db.prepare(
      "INSERT INTO user_thresholds(wallet,chain_id,warn_hf,alert_hf,critical_hf,created_at,updated_at,notify_maturity_approaching) VALUES (?,?,1.5,1.2,1.05,unixepoch(),unixepoch(),1)"
    ).run(wallet,sc.chain.id)
    const agent = {
      FRONTEND_ORIGIN:'https://alpha06.vaipakam.com', DB:k.shared.d1, RPC_BASE_SEPOLIA:sc.url, TG_BOT_TOKEN:'local-fixture',
      TG_STATE:{idFromName:()=> 'local',get:()=>({
        async chatMarksOf(pairs) {
          return pairs.map(p=>({chatId:p.chainId===sc.chain.id ? chats.get(p.wallet.toLowerCase()) : null,mark:null}))
        },
      })},
    }
    const notify = async () => { await sc.syncClock(); await runPeriodicPreNotify(agent) }
    const preview = () => sc.read('previewPeriodicSettle',[loanId])
    const [,checkpoint,grace] = await preview()
    const keeper = sc.address('keeper')
    const nonce = () => sc.pub.getTransactionCount({address:keeper,blockTag:'pending'})
    const settle = async () => {
      await sc.syncClock()
      await runPeriodicSettle(k.env,tickNow(900_000))
    }
    const before = await nonce()
    await notify()
    expect(messages).toHaveLength(0)
    await sc.mineAt(Number(checkpoint)-3600)
    await k.indexer.index()
    await notify()
    expect(messages.map(m=>m.chat_id).sort()).toEqual(['1','2'])
    for (const message of messages) expect(message.text).toContain('Loan #' + loanId)
    expect(Number(row().period_pre_notified_at)).toBe(Number(checkpoint))
    await notify()
    expect(messages).toHaveLength(2)
    await settle()
    expect(await nonce()).toBe(before)
    await sc.mineAt(Number(checkpoint)+60)
    await k.indexer.index()
    await settle()
    expect(await nonce()).toBe(before)
    await sc.mineAt(Number(grace)+60)
    const [,,due,end] = await sc.read('getLoanDeadlines',[loanId])
    expect(phase(BigInt(await sc.now()),due,end)).toBe('In term')
    await k.indexer.index()
    const start = BigInt(await sc.blockNumber())+1n
    await settle()
    await expect.poll(() => sc.pub.getTransactionCount({address:keeper}),{timeout:30000}).toBe(before+1)
    const sales = await sc.diamondEvents('ForcedSaleSettled',start)
    expect(sales).toHaveLength(1)
    expect(sales[0].args.loanId).toBe(loanId)
    expect(sales[0].args.keeper.toLowerCase()).toBe(keeper.toLowerCase())
    expect(sales[0].args.covered).toBe(true)
    expect((await preview())[1]).toBeGreaterThan(checkpoint)
    await k.indexer.index()
    expect(Number(row().last_period_settled_at)).toBeGreaterThanOrEqual(Number(checkpoint))
    await sc.warp(60)
    await settle()
    expect(await nonce()).toBe(before+1)
    expect(guard.take()).toEqual([])
  } finally {
    globalThis.fetch=local
    guard.restore()
    await sc.stop()
  }
})
