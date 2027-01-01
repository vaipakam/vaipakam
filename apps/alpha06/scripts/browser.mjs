import deployments from '@vaipakam/contracts/deployments.json' with {type:'json'}
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { encodeFunctionData, erc20Abi, parseEther, parseAbi, toFunctionSelector } from 'viem'
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts'
import { listFileText, listLink, sharedListTypedData, newListId } from '@vaipakam/wallet-lists'
import { chromium } from 'playwright'

const origin = 'https://alpha06.test'
export async function visit(
  bundle,
  stage,
  { account, provider, pair },
  { orders = [], id, handover, other, ruleSlot, proof, onPosted, width: viewport, theme, captureRole, fixtureTokens, fixtureDiamond=deployments[84532].diamond } = {},
) {
  const request = (method, params = []) => provider.request({ method, params })
  const block = await request('eth_getBlockByNumber', ['latest', false])
  const now = Number(block.timestamp) * 1000
  const browser = await chromium.launch({
    executablePath:
      process.env.CHROMIUM_PATH || (!existsSync(chromium.executablePath()) ? '/usr/bin/chromium' : undefined),
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
  })
  const errors = []
  try {
    const page = await browser.newPage({ serviceWorkers: 'block', locale: 'en-US', timezoneId: 'UTC' })
    if (viewport) await page.setViewportSize({width:viewport,height:900})
    if (theme) await page.addInitScript(value => { localStorage.theme = value }, theme)
    page.setDefaultTimeout(60000)
    page.on('pageerror', (e) => errors.push(e.message))
    const btn = (name, scope = page) => scope.getByRole('button', { name, exact: true })
    const click = async (name, scope) => btn(name, scope).click()
    async function switchTheme(){
      const light=await page.locator('.app.light').count()
      await click('Settings')
      await page.locator('[data-theme='+(light?'dark':'light')+']').click()
      await close()
    }
    const see = async (text, scope = page) => scope.getByText(text).first().waitFor({ timeout: 600000 })
    const dialog = page.locator('dialog[open]')
    const close = () => btn('Close', dialog).first().click()
    async function pendingInstant(active) {
      const chain = stage === 'freshJoint' ? 421614 : 84532
      const key = ('instant:' + chain + ':' + fixtureDiamond + ':' + account).toLowerCase()
      await page.evaluate(({key, active}) => {
        if (active) localStorage.setItem(key, JSON.stringify({hash:'0x'+'1'.repeat(64), nonce:99999}))
        else localStorage.removeItem(key)
        window.dispatchEvent(new StorageEvent('storage', {key}))
      }, {key, active})
    }
    const link = async (route) =>
      page
        .locator('a[href="#/' + route + '"]')
        .first()
        .click()
    const ticket = page.locator('aside.ticket')
    async function captureTerms() {
      const folder = process.env.ALPHA06_SCREENSHOTS
      const posting = stage === 'post' || stage === 'request'
      if (posting) {
        const preview = await ticket.locator('.postedRate').innerText()
        assert.ok(preview.includes(stage === 'post' ? '5.00%–100%' : '0%–6.00%'))
      }
      if (!posting && stage !== 'datedRule') return
      const column = page.locator('.desk > .besideTicket')
      async function checkBook(size) {
        assert.equal(await column.evaluate(el => getComputedStyle(el).position), size === 390 ? 'static' : 'sticky')
        if (size === 1366) {
          const box = await column.boundingBox()
          assert.ok(box && box.y < 900 && box.y + box.height > 0)
        }
      }
      const original = page.viewportSize()
      const initial = !!(await page.locator('.app.light').count())
      for (const light of [!initial, initial]) {
        await switchTheme()
        for (const size of [1366, 390]) {
          await page.setViewportSize({width:size, height:900})
          await ticket.locator('.dateTrigger').evaluate(el => el.scrollIntoView({block:'center'}))
          await width()
          assert.equal(!!(await page.locator('.app.light').count()),light)
          await checkBook(size)
          if (folder) await page.screenshot({path:folder+'/'+stage+'-terms-'+size+'-'+(light?'light':'dark')+'.png'})
          const focus = stage === 'post' ? '.ltvResult' : stage === 'datedRule' ? '.ltvChoices' : '.draftRisk'
          await ticket.locator(focus).evaluate(el => el.scrollIntoView({block:'center'}))
          await width()
          if (folder) await page.screenshot({path:folder+'/'+stage+'-preferences-'+size+'-'+(light?'light':'dark')+'.png'})
          if (posting) {
            const reasons = ticket.locator('.matchBreakdown')
            if (await reasons.count()) {
              await reasons.locator('summary').press('Enter')
              await reasons.evaluate(el=>el.scrollIntoView({block:'center'}))
              await width()
              if (folder) await page.screenshot({path:folder+'/'+stage+'-comparison-'+size+'-'+(light?'light':'dark')+'.png'})
              await reasons.locator('summary').press('Enter')
            }
            await ticket.locator('.postedRate').evaluate(el => el.scrollIntoView({block:'center'}))
            await checkBook(size)
            if (folder) await page.screenshot({path:folder+'/'+stage+'-rate-'+size+'-'+(light?'light':'dark')+'.png'})
          }
        }
        await page.setViewportSize(original)
      }
    }
    async function captureManagement(name){
      for(const w of [1280,375]){
        await page.setViewportSize({width:w,height:w===375?835:970})
        await width()
        assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1))
        if(process.env.ALPHA06_SCREENSHOTS) await page.screenshot({path:process.env.ALPHA06_SCREENSHOTS+'/'+name+'-'+w+'.png'})
      }
    }
    const width = async () =>
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
        'Horizontal overflow during ' + stage,
      )
    let offline = stage === 'welcome',
      reject = false
    const tx = []
    let walletWrites = 0
    const ageSelector = toFunctionSelector('getMinTermsAgeSec()')
    let refuseAgeRead = false, refusedReads = 0, recoveredReads = 0
    let reportTime = now
    await page.clock.setFixedTime(new Date(now))
    await page.routeWebSocket('**/*', (ws) => ws.close())
    await page.route('**/*', async (route) => {
      const u = new URL(route.request().url())
      if (stage === 'freshTerms' && u.href === 'https://rpc.vaipakam.com/rpc/84532') {
        const {id, method, params} = route.request().postDataJSON()
        // The market page also probes token data. Only serve the Terms count comparison.
        if (!['eth_chainId','eth_getTransactionCount'].includes(method)) return route.abort()
        if (method === 'eth_getTransactionCount') assert.equal(params[0].toLowerCase(),account.toLowerCase())
        return route.fulfill({headers:{'Access-Control-Allow-Origin':origin},
          json:{id,jsonrpc:'2.0',result:await request(method, params)}})
      }
      if(u.href==='https://indexer.vaipakam.com/health/ingest') return route.fulfill({
        headers:{'Access-Control-Allow-Origin':origin},
        json:{chains:[{chainId:stage==='freshJoint'?421614:84532,replay: {replaying: false}, deployment:{diamond:fixtureDiamond,resetPending:false}}]},
      })
      // Serve a controlled three-day estimate even on the two-day query.
      // The UI must reject the wrong term and never add it to the posted offer.
      if (stage === 'freshBorrow' && u.origin === 'https://indexer.vaipakam.com' && u.pathname === '/market/lend-book') {
        const total = String(25n * 10n ** 18n)
        return route.fulfill({
          headers: { 'Access-Control-Allow-Origin': origin },
          json: {
            chainId: 84532, indexBehind: false, termDays: 3, judgedAt: now / 1000,
            lendingAsset: fixtureTokens.liquidToken2.toLowerCase(),
            collateralAsset: fixtureTokens.mWeth.toLowerCase(),
            allocation: 'balance-counted-once-lowest-floor-first', total, lenders: 1,
            levels: [{ amount: total, rateBps: 500, atLeast: false }],
          },
        })
      }
      if (u.origin !== origin) return route.abort()
      if (u.pathname === '/api/token-check') {
        const rows = stage === 'welcome' ? {
          [deployments[84532].testnetMocks.liquidToken2.toLowerCase()]: { status: 'blocked', reasons: ['Selling may be blocked'], warnings: [] },
        } : ['createRule','datedRule'].includes(stage) ? {
          [deployments[84532].testnetMocks.liquidToken2.toLowerCase()]: {
            status: 'checked', reasons: [], warnings: [reportTime === now ? 'Code may change' : 'Transfers can be paused'],
          },
        } : {}
        return route.fulfill({ json: { id: 84532, time: reportTime, rows } })
      }
      if (u.pathname === '/api/market') {
        if (offline) return route.fulfill({ status: 503 })
        const assets = {
          chainId: 84532,
          lendingAsset: fixtureTokens?.liquidToken2 ?? deployments[84532].testnetMocks.liquidToken2,
          collateralAsset: fixtureTokens?.mWeth ?? deployments[84532].weth,
          assetType: 0,
          collateralAssetType: 0,
        }
        const offers = orders.map((o) => ({
          ...assets,
          offerId: o.id,
          creator: o.owner,
          status: 'active',
          makerTerms: { state: 'current' },
          offerType: o.lender === false ? 1 : 0,
          dueBy: o.dueBy ?? 0,
          amount: String(o.direct),
          amountMax: String(o.direct),
          amountFilled: '0',
          durationDays: o.days,
          collateralAmount: String(o.collateral),
          interestRateBps: o.rate,
          interestRateBpsMax: o.rate,
          expiresAt: o.expiry,
          allowsPartialRepay: true,
          useFullTermInterest: false,
        }))
        if(stage==='lendTake'||stage==='pledgeTake') {
          const request = stage==='lendTake'
          const amount = '100000000000000000000'
          offers.push({...assets,assetType:0,collateralAssetType:1,collateralAsset:fixtureTokens.rentalNft,
            lendingAsset:fixtureTokens.liquidToken2,chainId:84532,collateralTokenId:request?'50012835':'50012837',
            collateralQuantity:request?'2':'0',offerId:id,creator:other,status:'active',makerTerms:{state:'current'},offerType:request?1:0,
            dueBy:0,amount,amountMax:amount,amountFilled:'0',durationDays:3,collateralAmount:'0',interestRateBps:500,
            interestRateBpsMax:500,expiresAt:now/1000+86400,allowsPartialRepay:false,useFullTermInterest:false})
        }
        if(stage==='takeRental'||stage==='supplyRental') {
          const request=stage==='supplyRental'
          const amount='2000000000000000000'
          offers.push({...assets,assetType:1, lendingAsset:fixtureTokens.rentalNft,prepayAsset:fixtureTokens.liquidToken2,
            chainId:84532,tokenId:request?'50012836':'50012834',quantity:'1',offerId:id,creator:other,
            status:'active',makerTerms:{state:'current'},offerType:request?1:0,dueBy:0,amount,amountMax:amount,
            amountFilled:'0',durationDays:3,collateralAmount:'0',interestRateBps:0,interestRateBpsMax:0,
            expiresAt:now/1000+86400,allowsPartialRepay:false,useFullTermInterest:false})
        }
        const loans =
          stage === 'atomic'
            ? [
                {
                  ...assets,
                  loanId: 902,
                  startTime: now / 1000 - 3600,
                  status: 'active',
                  initPrincipal: '1000000000000000000',
                  initRateBps: 425,
                  initDurationDays: 30,
                },
                { ...assets, loanId: 901, startTime: now / 1000 - 7200, status: 'repaid' },
              ]
            : []
        return route.fulfill({ json: { offers, loans, time: now } })
      }
      if (!/^\/(?:assets\/[\w.-]+\.(?:js|css)|(?:mark|icon-dark|logo-light|logo-dark)\.svg)?$/.test(u.pathname))
        return route.abort()
      return route.fulfill({ path: bundle + (u.pathname === '/' ? '/index.html' : u.pathname) })
    })
    let requests = 0
    await page.exposeBinding('walletRPC', async ({ frame }, { method, params }) => {
      if (frame !== page.mainFrame() || new URL(frame.url()).origin !== origin) throw Error('Unexpected wallet origin')
      if (method === 'eth_requestAccounts') requests++
      if (method === 'eth_requestAccounts' || method === 'eth_accounts') return [account]
      if (method === 'eth_sendTransaction' || method === 'eth_signTypedData_v4') {
        walletWrites++
        assert.equal((params[0].from ?? params[0]).toLowerCase(), account.toLowerCase())
        if (stage === 'protectedTransfer' && walletWrites === 2) {
          assert.equal(method, 'eth_sendTransaction')
          return null
        }
        if (reject === method) {
          reject = false
          return null
        }
      } else if (
        !/^eth_(chainId|call|estimateGas|gasPrice|blockNumber|maxPriorityFeePerGas|feeHistory|get(BlockByNumber|BlockByHash|TransactionCount|Code|Balance|TransactionReceipt|TransactionByHash|Logs))$/.test(
          method,
        )
      ) {
        errors.push('Unexpected method ' + method)
        throw Error('Unexpected wallet method')
      }
      // Exercise recovery before any signature. Only the isolated page can
      // encounter this failure. Recheck must read the actual fork value.
      const windowRead = method === 'eth_call' && params[0].data === ageSelector
      if (refuseAgeRead && windowRead) {
        refusedReads++
        throw Error('Test funding window read unavailable')
      }
      if (stage==='rentalRequest' && method==='eth_call' && params[0].data?.startsWith('0x01ffc9a7ad092b5c')) {
        throw Error('Collection support unavailable for this review')
      }
      if (stage === 'freshTerms' && method === 'eth_sendTransaction') {
        assert.equal(params[0].nonce, undefined)
        assert.equal(params[0].to.toLowerCase(),fixtureDiamond.toLowerCase())
        assert.equal(params[0].data.slice(0,10),toFunctionSelector('acceptTerms(uint32,bytes32)'))
      }
      const result = await request(method, params)
      if (stage === 'freshTerms' && method === 'eth_getTransactionCount' && params[1] === 'pending' && !tx.length)
        return '0x' + (BigInt(result) + 1n).toString(16)
      if (windowRead && refusedReads) recoveredReads++
      if (method === 'eth_sendTransaction') tx.push(result)
      return result
    })
    await page.addInitScript(() => {
      const events = new Map()
      window.ethereum = {
        on(event, fn) {
          if (!events.has(event)) events.set(event, new Set())
          events.get(event).add(fn)
        },
        removeListener: (event, fn) => events.get(event)?.delete(fn),
        emit: (event, value) => events.get(event)?.forEach((fn) => fn(value)),
        request: async (payload) => {
          if (window.stallPairing && payload.method === 'eth_requestAccounts') {
            window.waitingForWallet = true
            return new Promise(() => {})
          }
          // The injected connector tries permissions first. Exercise the
          // legacy eth_requestAccounts path without forwarding wallet methods.
          if (payload.method === 'wallet_requestPermissions' || payload.method === 'wallet_revokePermissions')
            throw Object.assign(Error('Unsupported wallet method'), { code: 4200 })
          const result = await window.walletRPC(payload)
          if (result === null && ['eth_sendTransaction', 'eth_signTypedData_v4'].includes(payload.method))
            throw Object.assign(Error('User rejected request'), { code: 4001 })
          return result
        },
      }
    })
    const selectDate = async () => {
      const iso = (n) => new Date(now + n * 86400000).toISOString().slice(0, 10)
      await ticket.locator('.dateTrigger').click()
      await dialog.locator('.monthDays').waitFor()
      if (await btn(iso(0), dialog).count()) assert.ok(await btn(iso(0), dialog).isDisabled())
      if (!(await btn(iso(3), dialog).count())) await click('Next month', dialog)
      await click(iso(3), dialog)
      await dialog.waitFor({ state: 'hidden' })
    }
    const fill = async (amount, collateral, apr = '6') => {
      await selectDate()
      const boxes = ticket.getByPlaceholder('0.00')
      for (const [i, value] of [amount, collateral, apr].entries()) await boxes.nth(i).fill(value)
    }
    const loanRow = () => page.locator('.accountRow').filter({ hasText: new RegExp('Loan #' + id + '\\b') })
    const verifyParts = async () => {
      const rows = dialog.getByLabel('Confirmed loans').locator('.fundFlow')
      await rows.nth(1).waitFor({timeout:10000})
      assert.equal(await rows.count(),2)
      for (const row of await rows.all()) {
        const text = await row.innerText()
        assert.match(text, /Loan #\d+.*mUSDC/)
        assert.match(text, /Lender · 0x[0-9a-f]{40}/i)
        assert.match(text, /% APR · \d+ days/)
      }
    }
    const agree = async (name) => {
      await btn(name, dialog).waitFor()
      assert.ok(await btn(name, dialog).isDisabled())
      for (const box of await dialog.getByRole('checkbox').all()) await box.check()
      await click(name, dialog)
    }
    // Each scenario starts on an isolated branch of the runner's fork.
    async function itemReview(rent,reverse=false) {
      if(!viewport) await mobile()
      await page.evaluate(r=>location.hash='/markets/'+r,(rent?'rent':'nft')+'/'+(reverse?(rent?'request':'lend'):'new'))
      await page.getByLabel('Token ID').fill(String(id))
      await page.getByLabel(rent?/Daily rent/:/Loan amount/).fill('0')
      await click('Review terms')
      await page.getByText(/Check the NFT, amount/).waitFor()
      await page.getByLabel(rent?/Daily rent/:/Loan amount/).fill(rent?'2':'100')
      await click('Review terms')
      await page.getByText(/Verified at block/).waitFor()
      const initial = reverse ? btn('Confirm approval') : btn('Send NFT to your vault').or(btn('Create your vault'))
      assert.ok(await initial.isDisabled())
      if (!reverse) assert.equal(await btn('Confirm approval').count(), 0)
      await width()
      if(viewport && !rent) {
        await page.locator('.rentFigures').getByText('100.041095890410958904 mUSDC',{exact:true}).waitFor({timeout:8000})
        assert.equal(await page.locator('.rentFields input').count(),0)
      }
      if(viewport && rent) {
        await page.locator('.rentRecord').getByText(reverse?'Not yet known':'Vault and collection at opening',{exact:true}).waitFor({timeout:8000})
        await page.locator('.rentFigures').getByText('6.3 mUSDC',{exact:true}).waitFor()
      }
      if(viewport && process.env.ALPHA06_CAPTURE_DIR) await page.screenshot({path:process.env.ALPHA06_CAPTURE_DIR+'/'+stage+'-'+viewport+'-'+theme+'.png',fullPage:true})
      await click('Back')
      assert.equal(tx.length,0)
    }
    async function itemTake(owner, rent=true) {
      await page.evaluate(([id,rent])=>location.hash=(rent?'/markets/rent/':'/markets/nft/')+id,[id,rent])
      await page.locator('.assetForm').waitFor({timeout:10000})
      await click('Review terms')
      await page.getByText(/Verified at block/).waitFor({timeout:12000})
      for (let step = 0; step < 2; step++) {
        const prepare = owner ? btn('Send NFT to your vault').or(btn('Create your vault')) : btn('Confirm approval')
        if (!await prepare.count()) break
        if (owner) assert.equal(await btn('Confirm approval').count(), 0)
        if (rent) await page.getByText('Vault and collection at opening', {exact:true}).waitFor({timeout:8000})
        if (process.env.ALPHA06_CAPTURE_DIR) await captureFresh('-prepare-' + step)
        await page.getByLabel('I accept the terms and risks of this step.').check()
        await prepare.click()
        await page.getByText(owner ? 'Review the next step' : /Approval confirmed/).waitFor({timeout:15000})
        await click('Review terms')
        await page.getByText(/Verified at block/).waitFor({timeout:12000})
      }
      if(!rent) {
        const field = page.getByText('collateralQuantity = '+(owner ? '0' : '2'), {exact:true})
        await field.waitFor({timeout:6000})
        await field.evaluate(el => el.scrollIntoView({block:'center',behavior:'instant'}))
        if(process.env.ALPHA06_CAPTURE_DIR) await captureFresh('-field')
      }
      const submit=btn(rent ? owner?'Rent out my NFT':'Start rental' : owner?'Borrow now':'Fund loan')
      await submit.waitFor({timeout:12000})
      assert.ok(await submit.isDisabled())
      await width()
      if(process.env.ALPHA06_CAPTURE_DIR) await page.screenshot({path:process.env.ALPHA06_CAPTURE_DIR+'/'+stage+'-'+viewport+'-'+theme+'.png',fullPage:true})
      await page.getByLabel('I accept the terms and risks of this step.').check()
      await submit.click()
      await page.getByText('Confirmed. Check Portfolio after indexing.').waitFor({timeout:20000})
      assert.ok(tx.length>=1)
    }
    async function itemContrast() {
      for(const button of await dialog.locator('button.primary').all()){
        const contrast=await button.evaluate(element=>{
          function luminance(rgb) {
            const [r,g,b]=rgb.match(/\d+/g).slice(0,3).map(n=>n/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4)
            return .2126*r+.7152*g+.0722*b
          }
          const style=getComputedStyle(element),a=luminance(style.color),b=luminance(style.backgroundColor)
          return (Math.max(a,b)+.05)/(Math.min(a,b)+.05)
        })
        assert.ok(contrast>=4.5,'NFT action contrast '+contrast)
      }
    }
    async function itemState(name) {
      await click('Manage #'+id)
      if(stage==='noPayout') {
        await dialog.getByText('No assets are recorded for this borrower to claim.',{exact:true}).waitFor({timeout:10000})
        assert.equal(await btn('Claim to vault',dialog).count(),0)
      } else {
        await btn(name,dialog).waitFor({timeout:10000})
        assert.ok(await btn(name,dialog).isEnabled())
      }
      assert.equal(await btn('Return NFT',dialog).count(),Number(stage==='rentalGrace'))
      if(stage==='pledgeGrace') await dialog.getByText('Interest and late charges',{exact:true}).waitFor({timeout:5000})
      if(stage==='pledgeLate') assert.equal(await btn('Repay in full',dialog).count(),0)
      if(stage==='defaultClaim'||stage==='pledgeReturn') {
        await dialog.getByText(/1 × 0x.*#50012837/).waitFor({timeout:5000})
        assert.equal(await dialog.getByText('0 mUSDC',{exact:true}).count(),0)
      }
      if(stage==='rentalGrace') await dialog.getByText(/In grace/).waitFor({timeout:5000})
      await width()
      assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1))
      await itemContrast()
      if(process.env.ALPHA06_CAPTURE_DIR) await captureFresh()
      assert.equal(tx.length,0)
    }
    async function verifyItemRow(multi) {
      const row = page.locator('.accountRow').filter({has:btn('Manage #'+id)})
      await row.getByText(multi ? /ERC-1155 · Quantity 4$/ : /ERC-721 · Quantity 1$/).first().waitFor({timeout:15000})
      await row.evaluate(el => el.scrollIntoView({block:'center',behavior:'instant'}))
      await width()
      if (process.env.ALPHA06_CAPTURE_DIR) await captureFresh(multi ? '' : '-row')
    }
    async function multipleUnits() {
      await verifyItemRow(true)
      await click('Manage #'+id)
      await dialog.getByText(/Quantity 4/).first().waitFor({timeout:10000})
      await width()
      if (process.env.ALPHA06_CAPTURE_DIR) await captureFresh('-detail')
      assert.equal(tx.length,0)
    }
    async function itemPosition(rent,borrower){
      if(viewport) await verifyItemRow(false)
      for(const appearance of theme ? [theme] : ['dark','light']){
        if((await page.locator('.app.light').count()>0)!==(appearance==='light'))await switchTheme()
        await click('Manage #'+id)
        await dialog.getByText(/Grace ends/).first().waitFor()
        assert.equal(await btn('Return NFT').count(),Number(rent&&borrower))
        assert.equal(await dialog.getByRole('button',{name:/Approve payment|Repay in full/}).count(),Number(!rent&&borrower))
        if(viewport) {
          await itemContrast()
          if(!rent) await dialog.getByText('Borrower payoff now',{exact:true}).waitFor({timeout:5000})
          if(rent) await dialog.getByText('4.3 mUSDC',{exact:true}).waitFor({timeout:10000})
          await width()
          assert.ok(await dialog.evaluate(d=>d.scrollWidth<=d.clientWidth+1))
          if(process.env.ALPHA06_CAPTURE_DIR) await captureFresh()
          if(!rent && borrower) {
            await btn('Approve payment',dialog).click()
            await page.getByText('Approval confirmed. Review the payment again.',{exact:true}).waitFor({timeout:20000})
            await click('Manage #'+id)
            await btn('Repay in full',dialog).waitFor({timeout:10000})
            if(process.env.ALPHA06_CAPTURE_DIR) await captureFresh('-payment')
            await btn('Repay in full',dialog).click()
            await page.getByText('Confirmed. Review the updated position in Portfolio.',{exact:true}).waitFor({timeout:20000})
            assert.equal(tx.length,2)
            return
          }
        } else await captureManagement(stage+'-'+appearance)
        await page.keyboard.press('Escape')
        await dialog.waitFor({state:'hidden'})
      }
      assert.equal(tx.length,0)
    }
    const captureFresh = (suffix = '') =>
      page.screenshot({path: (process.env.ALPHA06_CAPTURE_DIR || '/tmp') + '/' + stage + (captureRole ? '-' + captureRole : '') + suffix + '-' + viewport + '-' + theme + '.png'})
    const chooseHomePair = async (quick, capture = false) => {
      await quick.locator('.pairTrigger').click()
      if (capture) {
        await quick.locator('.pairCount').first().waitFor()
        await captureFresh('-picker')
      }
      await quick.locator('.pairSearch input').fill('musdc')
      await quick.locator('.pairOptions button').filter({hasText:'mUSDC / mWETH'}).click()
    }
    const quickReview = async lend => {
      await page.evaluate(()=>location.hash='/home')
      const quick=page.locator('.quick')
      await click(lend?'Lend':'Borrow',quick)
      await chooseHomePair(quick, true)
      const fields = quick.getByPlaceholder('0.00')
      await fields.nth(0).fill('100')
      await quick.locator('.pairTrigger').click()
      await page.keyboard.press('Escape')
      assert.equal(await fields.nth(0).inputValue(),'100')
      await fields.nth(1).fill(lend?'1':'10')
      if(!lend) await fields.nth(2).fill('0.08')
      await quick.locator('.dateTrigger').click()
      const next=new Date(now+3*86400000).toISOString().slice(0,10)
      if (!await btn(next,dialog).count()) await click('Next month',dialog)
      await click(next,dialog)
      const result=quick.locator('.quickRow').filter({hasText:'#'+orders[0].id})
      await result.waitFor({timeout:15000})
      await quick.evaluate(el=>el.scrollIntoView({block:'start'}))
      await width()
      await captureFresh('-form')
      await result.evaluate(el=>el.scrollIntoView({block:'center'}))
      await captureFresh('-matches')
      await quick.locator('.moreOrders').focus()
      await page.keyboard.press('Enter')
      const limits = page.locator('.orderLimits')
      const low = limits.locator('input').first()
      const high = limits.locator('input').last()
      await limits.waitFor({timeout:15000})
      assert.equal(new URL(page.url()).hash,'#/orders/home')
      assert.equal(new URL(page.url()).search,'')
      assert.equal(await low.inputValue(), lend?'':'100')
      assert.equal(await high.inputValue(),'100')
      const match = page.locator('.order').filter({hasText:'#'+orders[0].id})
      await match.first().waitFor({timeout:15000})
      const controls = await limits.locator('.limitInputs :is(input,select,button)').evaluateAll(nodes => nodes.map(el=>el.getBoundingClientRect().height))
      assert.equal(controls.length,4)
      assert.ok(Math.max(...controls)-Math.min(...controls)<2)
      await limits.evaluate(el=>el.scrollIntoView({block:'center'}))
      await width()
      await captureFresh('-filters')
      await low.fill('101')
      await limits.getByRole('alert').waitFor()
      assert.equal(await match.count(),0)
      await captureFresh('-invalid')
      await low.fill('100')
      await match.first().waitFor()
      await limits.getByRole('link',{name:'Home',exact:true}).click()
      await result.waitFor({timeout:15000})
      assert.equal(await fields.first().inputValue(),'100')
      assert.equal(tx.length,0)
      if (lend) {
        const rule = quick.locator('.homeRule')
        await rule.getByText(/As of/).waitFor({timeout:15000})
        assert.equal(await rule.locator('input[inputmode=decimal]').count(),0)
        assert.ok(await rule.locator('button.primary').isDisabled())
        await rule.locator('.ltvChoices button').first().click()
        await rule.getByRole('button',{name:/Add funds/}).and(rule.locator(':enabled')).waitFor({timeout:15000})
        await rule.evaluate(el=>el.scrollIntoView({block:'center'}))
      } else {
        await quick.locator('details summary').last().click()
        await quick.locator('details button.primary:not([disabled])').waitFor({timeout:15000})
        await quick.locator('details button.primary').evaluate(el=>el.scrollIntoView({block:'center'}))
      }
      await width()
      await captureFresh('-new')
      if (!lend) await quick.locator('details summary').last().click()
      await result.locator('button').click()
      await btn('Confirm loan',dialog).waitFor({timeout:20000})
      await captureFresh('-review')
      await page.keyboard.press('Escape')
      await dialog.waitFor({state:'hidden'})
      await quick.locator('.moreOrders').click()
      await limits.locator('.limitsContext').waitFor()
      await limits.locator('.limitInputs button').click()
      await limits.locator('select:enabled').waitFor()
      assert.equal(new URL(page.url()).hash,'#/orders')
      assert.equal(await low.inputValue(),'')
      assert.equal(await high.inputValue(),'')
      await page.evaluate(()=>location.hash='/home')
      await click(lend?'Lend':'Borrow',quick)
      await chooseHomePair(quick)
      const link = quick.locator('.oneTimeOffer')
      await quick.locator('.quickForm').waitFor()
      if (lend) {
        await link.press('Enter')
        await ticket.locator('button[aria-pressed=true]').filter({hasText:'One-time'}).waitFor({timeout:15000})
        assert.equal(new URL(page.url()).hash,'#/markets/mUSDC-mWETH/post-lend')
        await captureFresh('-one-time')
      } else assert.equal(await link.count(),0)
      assert.equal(tx.length,0)
    }
    const freshReview = async (lend) => {
      await ticket.getByText(/Market access ready|Protocol tier checks off/).first().waitFor()
      await click(lend?'Lend':'Borrow',ticket)
      if (lend) {
        const balance = ticket.locator('.marketAuto')
        await balance.getByText(/Each rule’s Reinvest setting/).waitFor()
        assert.equal(await balance.getByText(/Renewal ceiling|Renew through|Include returned interest/).count(), 0)
        await balance.getByPlaceholder('0.00').first().fill('10')
        await click('Add funds', balance)
        await dialog.getByText(/Each rule’s Reinvest setting/).waitFor()
        assert.equal(await dialog.getByText(/Renewal off/).count(), 0)
        await width()
        await captureFresh('-funding')
        await close()
        assert.equal(tx.length, 0)
      }
      await click(lend?'One-time':'Set rate',ticket)
      await ticket.locator('.draftRisk').getByText(/Opening cap/).waitFor()
      await fill('100','0.08','5')
      if (!lend) {
        await ticket.locator('.timingChoice').evaluate(el=>el.scrollIntoView({block:'center'}))
        await captureFresh('-form')
      }
      const writesBeforeComparison = walletWrites
      const timing = btn(lend ? 'About Maximum loan term' : 'About Repayment timing', ticket)
      const dateBeforeHelp = await ticket.locator('.dateTrigger').innerText()
      await timing.press('Enter')
      await page.locator('.guidePanel.brief').waitFor()
      await captureFresh('-term-help')
      await click('How it works →')
      await page.locator('.guidePanel.article').waitFor()
      await page.keyboard.press('Escape')
      await page.locator('.guidePanel').waitFor({state:'hidden'})
      assert.equal(await ticket.locator('.dateTrigger').innerText(),dateBeforeHelp)
      assert.equal(await ticket.locator('input[inputmode=decimal]').first().inputValue(),'100')
      assert.equal(walletWrites,writesBeforeComparison)
      await ticket.locator('.compareTerm').click()
      const sources = page.locator('#date-sources')
      if (lend) {
        await sources.getByText('Shorter requests').waitFor()
      } else {
        const auto = sources.locator('dd').last()
        const term = d => sources.locator('.termChoices button').filter({hasText:'· '+d+'d'})
        await auto.filter({hasText:/^25$/}).waitFor({timeout:15000})
        assert.equal(await sources.locator('.termChoices [aria-pressed=true] > bdi').textContent(),'100')
        await term(2).click()
        await page.getByText('Fresh Auto-lend data unavailable.',{exact:true}).waitFor({timeout:15000})
        assert.equal(await auto.textContent(),'Unavailable')
        assert.equal(await sources.locator('.termChoices [aria-pressed=true] > bdi').textContent(),'100')
        await term(3).click()
        await auto.filter({hasText:/^25$/}).waitFor({timeout:15000})
        await sources.locator('summary').click()
        await sources.getByRole('columnheader',{name:'2d'}).waitFor()
      }
      await sources.evaluate(el=>el.scrollIntoView({block:'center'}))
      await width()
      await captureFresh('-date-sources')
      await sources.getByRole('button',{name:'Edit date'}).click()
      await dialog.locator('.monthDays').waitFor()
      await captureFresh('-edit-date')
      await page.keyboard.press('Escape')
      await dialog.waitFor({state:'hidden'})
      assert.equal(await ticket.getByPlaceholder('0.00').first().inputValue(),'100')
      assert.equal(walletWrites,writesBeforeComparison)
      const risk=ticket.locator('.draftRisk')
      const boxes=ticket.getByPlaceholder('0.00')
      const slider=risk.getByRole('slider',{name:'Target LTV'})
      const metrics = risk.locator('.draftMetrics')
      assert.deepEqual(await metrics.locator('dt').allTextContents(), ['LTV', 'Est. health'])
      assert.match(await metrics.locator('dd').last().innerText(), /^[0-9]/)
      await boxes.nth(lend?1:0).fill('')
      await slider.press('End')
      assert.equal(await boxes.nth(lend?0:1).inputValue(),lend?'100':'0.08')
      const edited=boxes.nth(lend?1:0)
      const before=Number(await edited.inputValue())
      await click('Health factor',risk)
      await risk.getByRole('slider',{name:'Target Health factor'}).press('ArrowRight')
      assert.ok(lend?Number(await edited.inputValue())>before:Number(await edited.inputValue())<before)
      await click(lend?'Collateral':'Loan',risk)
      await click('LTV',risk)
      const held=await edited.inputValue()
      await slider.press('Home')
      assert.equal(await edited.inputValue(),held)
      await boxes.nth(0).fill('80') // 33.34% protocol LTV stays below the Wave 10 fixture’s 40% warning threshold.
      await boxes.nth(1).fill('0.08')
      await risk.locator('summary').click()
      await risk.getByText(/−30%/).waitFor()
      await risk.getByText('Amount bounds checked').waitFor()
      await risk.evaluate(el=>el.scrollIntoView({block:'center'}))
      await width()
      await risk.locator('[data-band=below]').waitFor()
      assert.equal(await slider.getAttribute('max'),'10000')
      assert.equal(await slider.getAttribute('min'),'0')
      assert.equal(await metrics.locator('dd').first().innerText(), '33.34%')
      assert.match(await slider.getAttribute('aria-valuetext'), /^33\.34% /)
      await captureFresh('-risk')
      await boxes.nth(0).fill('200')
      await risk.locator('[data-band=over]').waitFor()
      assert.equal(await boxes.nth(0).inputValue(),'200')
      await risk.evaluate(el=>el.scrollIntoView({block:'center'}))
      await captureFresh('-risk-over')
      await slider.press('End')
      await risk.locator('[data-band=near]').waitFor()
      await risk.evaluate(el=>el.scrollIntoView({block:'center'}))
      await captureFresh('-risk-near')
      await boxes.nth(0).fill('100')
      await boxes.nth(1).fill('0.08')
      await risk.locator('summary').click()
      await click(lend?'Review offer':'Review request',ticket)
      await btn("Confirm order",dialog).or(btn("Recheck",dialog)).first().waitFor()
      assert.ok(await btn("Confirm order",dialog).isVisible(),await dialog.innerText())
      await dialog.getByText(/One wallet signature/).waitFor()
      assert.equal(await dialog.getByText(/Minimum liquidation threshold/).count(),lend?0:1)
      await width()
      await captureFresh()
      const explanations = dialog.locator('.fundFlow small > .topicInfo, .reviewFigures dt > .topicInfo')
      assert.ok(await explanations.count() >= 4)
      assert.ok(await explanations.evaluateAll(icons => icons.every(icon => {
        const box = icon.getBoundingClientRect()
        return box.width >= 44 && getComputedStyle(icon.parentElement).display === 'flex'
      })))
      const disclosure=dialog.getByText(lend?/One wallet signature/:/Minimum liquidation threshold/)
      await disclosure.evaluate(element=>element.scrollIntoView({block:'center'}))
      await captureFresh('-terms')
      if (!lend) {
        const closes=dialog.getByText('Funding closes',{exact:true})
        await closes.evaluate(el=>el.scrollIntoView({block:'center'}))
        await captureFresh('-due-by')
      }
      await agree('Confirm order')
      await page.getByText(/Order posted\./).first().waitFor()
      assert.equal(tx.length,2)
      if (lend) {
        const writes = walletWrites
        await page.evaluate(()=>{location.hash='#/activity/mine'})
        await page.reload()
        const history = page.locator('details').filter({hasText:'Submitted in this tab'}).first()
        await history.locator('summary').click({timeout:15000})
        assert.equal(await history.locator('a').count(),0)
        const entry = history.locator('.inboxToolbar').filter({hasText:tx[1].slice(0,8)})
        await entry.getByRole('button',{name:'Check receipt'}).click()
        await entry.getByText(/Transaction confirmed/).waitFor({timeout:10000})
        assert.ok((await entry.locator('a').getAttribute('href')).endsWith('/tx/'+tx[1]))
        const activityReceipt = page.locator('.alertRow a[href$="/tx/'+tx[1]+'"]')
        await activityReceipt.waitFor({timeout:10000})
        await entry.getByRole('button',{name:'Check receipt'}).click()
        await entry.getByText(/Transaction confirmed/).waitFor()
        assert.equal(await activityReceipt.count(),1)
        await history.getByRole('button',{name:'Clear this tab’s list'}).click()
        await history.waitFor({state:'hidden'})
        assert.equal(await activityReceipt.count(),1)
        assert.equal(walletWrites,writes)
      }
    }
    const scenarios = {
      async freshTerms() {
        const sign = btn('Sign and accept in wallet',dialog)
        await dialog.getByRole('checkbox').last().check()
        await sign.click()
        const acknowledgement = dialog.locator('.termsQueue input')
        await acknowledgement.waitFor({timeout:10000})
        assert.equal(tx.length,0)
        assert.ok(await sign.isDisabled())
        await acknowledgement.check()
        await captureFresh('-review')
        await sign.click()
        await page.getByText(/Terms accepted for/).first().waitFor({timeout:15000})
        assert.equal(tx.length,1)
        const banner = page.locator('.termsSuccess')
        const receipt = banner.getByRole('link', {name:'View transaction'})
        await receipt.focus()
        assert.ok((await receipt.getAttribute('href')).endsWith('/tx/' + tx[0]))
        const check = page.locator('.orderCheck button')
        await check.waitFor()
        assert.ok(await check.evaluate(button => {
          const previous = button.parentElement.previousElementSibling
          return button.getBoundingClientRect().top - previous.getBoundingClientRect().bottom >= 12
        }))
        await page.evaluate(()=>window.scrollTo({top:0, behavior:'instant'}))
        await captureFresh('-confirmed')
        assert.ok(await banner.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
        if (viewport === 390 && theme === 'dark') {
          await page.mouse.move(0,0)
          await page.waitForTimeout(12500)
          assert.ok(await receipt.isVisible(), 'Keyboard focus preserves receipt access')
          await check.focus()
          await banner.waitFor({state:'detached',timeout:16000})
        } else {
          await banner.getByRole('button', {name:'Dismiss confirmation'}).click()
          await banner.waitFor({state:'detached'})
        }
        assert.equal(tx.length,1)
      },
      async freshSlotSale(){
        await click('Manage lending',loanRow())
        await click('Sale options',dialog)
        await dialog.locator('summary').filter({hasText:'Sell now'}).click()
        await dialog.getByText('Enter buyer details manually').click()
        await dialog.getByLabel('Buy offer number').fill('0')
        await click('Review sale')
        await dialog.getByText(/Check the buy offer number/).waitFor()
        assert.equal(tx.length,0)
        await dialog.locator('details:not([open]) > summary').filter({hasText:'Sell now'}).click()
        await click('Find buyers')
        await dialog.getByLabel(/Buying slot 0/).check()
        await click('Review selected buyers · 1')
        await btn('Sell position',dialog).waitFor()
        await width()
        await captureFresh('-review')
        await click('Sell position',dialog)
        await dialog.getByText(/Confirmed. Close to refresh the position/).waitFor()
        assert.equal(tx.length,1)
        await onPosted()
      },
      async freshHandoverLender(){
        await btn('Manage lending',loanRow()).waitFor()
        assert.equal(await loanRow().locator('.handover').count(),0)
        await loanRow().evaluate(el=>el.scrollIntoView({block:'center'}))
        await captureFresh('-no-handover')
        assert.equal(walletWrites,0)
      },
      async freshLenderManage(){
        await click('Manage lending',loanRow())
        await dialog.getByText('Principal outstanding').waitFor()
        await width()
        await captureFresh('-overview')
        await dialog.getByText('Fees and earlier claims').click()
        await dialog.getByText('Earlier sellers owed first').waitFor()
        await click('Renewal settings',dialog)
        await btn('Manage renewal terms',dialog).waitFor()
        await click('Sale options',dialog)
        const listing=dialog.locator('summary').filter({hasText:'List at a price'})
        await listing.click()
        const rate=dialog.getByLabel('Sale APR (%)',{exact:true})
        await rate.fill('5.5')
        await dialog.getByLabel('Listing hours').fill('6')
        await click('About Sale APR and expiry',dialog)
        await page.getByRole('dialog',{name:'Sale APR and expiry',exact:true}).getByRole('button',{name:'Close help'}).click()
        assert.equal(await rate.inputValue(),'5.5')
        await dialog.getByText(/Minimum to vault/).waitFor()
        await rate.evaluate(el=>el.scrollIntoView({block:'center'}))
        await captureFresh('-quote')
        const consent=dialog.getByRole('checkbox',{name:/I accept the risks/})
        await consent.check()
        await click('Review listing')
        await btn('Back to position',dialog).waitFor()
        await click('Back to position',dialog)
        await listing.click()
        assert.equal(await rate.inputValue(),'5.5')
        assert.equal(await consent.isChecked(),false)
        assert.ok(await btn('Review listing').isDisabled())
        await consent.check()
        await click('Review listing')
        await btn('List position',dialog).waitFor()
        await captureFresh('-review')
        reject='eth_sendTransaction'
        await click('List position',dialog)
        await listing.waitFor()
        assert.equal(tx.length,0)
        await listing.click()
        assert.equal(await rate.inputValue(),'5.5')
        assert.equal(await consent.isChecked(),false)
        await consent.check()
        await click('Review listing')
        await click('List position',dialog)
        await dialog.getByText(/Confirmed. Close to refresh the position/).waitFor()
        assert.equal(tx.length,1)
      },
      async freshClaim() {
        await click(/Review all claims/)
        await click('Withdraw later', dialog)
        await click('Review transaction', dialog)
        await btn('Claim to vault', dialog).waitFor()
        await captureFresh('-review')
        await click('Claim to vault', dialog)
        await see(/Claim confirmed/, dialog)
        assert.equal(tx.length, 1)
        const shortcut = btn(/^Review withdrawal /, dialog)
        assert.ok(await shortcut.evaluate(el => el.scrollWidth <= el.clientWidth &&
          Array.from(el.children).every(child => child.scrollWidth <= child.clientWidth)))
        await captureFresh('-confirmed')
        await shortcut.click()
        await btn('Confirm withdrawal', dialog).waitFor()
        await width()
        await captureFresh('-withdrawal')
        assert.equal(tx.length, 1)
        reject = 'eth_sendTransaction'
        await click('Confirm withdrawal', dialog)
        await see(/Unable to continue/, dialog)
        assert.equal(tx.length, 1)
        await onPosted()
      },
      async freshRelease(){
        await click('Manage borrowing',loanRow())
        await btn('Release limits',dialog).press('Enter')
        assert.ok(await dialog.locator('[data-task=collateral] summary').evaluate(el=>el===document.activeElement))
        const field=dialog.getByLabel(/Amount to release/)
        await field.focus()
        assert.deepEqual(await field.evaluate(el=>[el,el.parentElement].map(n=>getComputedStyle(n).outlineStyle)),['none','solid'])
        await field.fill('1')
        assert.ok(await btn('Review collateral release').isDisabled())
        await field.fill('0.001')
        await field.evaluate(el=>el.scrollIntoView({block:'center'}))
        await width()
        await captureFresh('-draft')
        await click('Review collateral release')
        await btn('Release collateral',dialog).waitFor()
        await see(/Estimated health · before → after: [0-9.]+ → [0-9.]+/, dialog)
        await captureFresh('-review')
        await click('Release collateral',dialog)
        await dialog.getByText(/Confirmed. Close to refresh the position/).waitFor()
        assert.equal(tx.length,1)
        await onPosted()
      },
      freshAfterGrace:()=>scenarios.freshDeadlines(true),
      async freshDeadlines(after=false){
        await click(other?'Manage lending':'Manage borrowing',loanRow())
        await dialog.getByText(/Ordinary repayment closed|Late charges can accrue/).first().waitFor()
        assert.equal(await btn('Review listing').count(),0)
        const closed=await dialog.getByText(/Ordinary repayment closed/).count()
        assert.equal(Boolean(closed),after)
        if(!other)assert.equal(await btn('Full repayment').count(),closed?0:1)
        await width()
        await captureFresh((other?'-lender':'-borrower')+(closed?'-after':'-grace'))
        assert.equal(tx.length,0)
      },
      async freshHandover(){
        if (handover) {
          const box = loanRow().locator('.handover')
          await box.locator('summary').click()
          await box.getByLabel('Request number').fill(String(handover))
          await click('Check request',box)
          await box.getByText(/Simulation passed at block/).waitFor()
          await box.evaluate(el=>el.scrollIntoView({block:'center'}))
          await width()
          await captureFresh('-handover')
          await box.locator('summary').click()
        }
        assert.equal(walletWrites,0)
      },
      async freshPosition(){
        await click('Manage borrowing',loanRow())
        await dialog.getByText("Principal outstanding").waitFor()
        await captureFresh("-overview")
        await click('Payment options',dialog)
        await dialog.getByText(/New holder. Vault repayment wait ends/).evaluate(el=>el.scrollIntoView({block:'center'}))
        await width()
        await captureFresh('-holder-wait')
        await click('Review full repayment',dialog)
        await dialog.getByText(/After repayment the borrower position holder/).waitFor()
        await captureFresh('-payoff')
        await page.keyboard.press('Escape')
        await dialog.waitFor({state:'hidden'})
        await click('Manage borrowing',loanRow())
        for (const option of ['Add collateral','Partial repayment']) {
          await click(option,dialog)
          const card=dialog.locator('.draftRisk').filter({hasText:'Current health'})
          const current=parseFloat((await card.locator('strong').innerText()).replace('Current health',''))
          await card.getByLabel('Target health factor').fill((current+0.1).toFixed(2))
          await card.getByRole('button',{name:/Set extra collateral|Set principal payment/}).click()
          await card.getByText(/Estimated after · [0-9]/).waitFor()
          await card.evaluate(el=>el.scrollIntoView({block:'center'}))
          await width()
          await captureFresh(option==='Add collateral'?'-risk-add':'-risk-pay')
        }
        await dialog.getByText(/Estimated debit/).first().waitFor()
        await dialog.locator('.loanFacts[aria-label="Payment estimate"]').evaluate(el=>el.scrollIntoView({block:'center'}))
        await captureFresh("-estimate")
        await click('Review partial repayment',dialog)
        await dialog.getByText(/Estimated health after payment · [0-9]/).waitFor()
        await click('Approve and confirm',dialog)
        await see(/Confirmed\. Wallet debit/)
        await dialog.getByText(/Remaining token approval/).evaluate(el=>el.scrollIntoView({block:'center'}))
        await width()
        await captureFresh('-unused-approval')
        assert.equal(tx.length,2)
      },
      async freshFunding() {
        await ticket.getByText(/Market access ready|Protocol tier checks off/).first().waitFor()
        await click('Lend', ticket)
        const card = ticket.locator('.sharedFunding')
        const owner = captureRole === 'lender'
        const check = async (panel) => {
          assert.equal(await panel.locator('.fundingAmount bdi').textContent(), owner ? '100 mUSDC' : '0 mUSDC')
          await panel.locator('summary').press('Enter')
          assert.deepEqual(await panel.locator('dd').allTextContents(), owner ? ['100 mUSDC','100 mUSDC'] : [])
          await panel.evaluate(el=>el.scrollIntoView({block:'center'}))
          assert.ok(await panel.evaluate(el=>el.scrollWidth <= el.clientWidth + 1))
          await width()
        }
        await check(card)
        await captureFresh()
        await card.locator('.topicInfo').press('Enter')
        await page.locator('.guidePanel[open]').waitFor()
        await captureFresh('-help')
        await page.keyboard.press('Escape')
        await page.locator('.guidePanel[open]').waitFor({state:'hidden'})
        const old = await card.locator('summary').elementHandle()
        await click('Recheck rules', card)
        await old.waitForElementState('hidden')
        await check(card)
        await page.evaluate(()=>{location.hash='#/portfolio/auto'})
        const portfolio = page.locator('#auto')
        await portfolio.locator('.assetOptions button').filter({hasText:'mUSDC'}).click()
        await check(portfolio.locator('.sharedFunding'))
        await captureFresh('-portfolio')
        assert.equal(walletWrites, 0)
        assert.equal(tx.length, 0)
      },
      async freshRuleBook() {
        await page.evaluate(()=>location.hash='/home')
        const quick = page.locator('.quick')
        await click('Borrow',quick)
        await chooseHomePair(quick)
        const inputs = quick.getByPlaceholder('0.00')
        await inputs.nth(0).fill('100')
        await inputs.nth(1).fill('6')
        await inputs.nth(2).fill('0.08')
        await quick.locator('.dateTrigger').click()
        const date = new Date(now + 3*86400000).toISOString().slice(0,10)
        if (!await btn(date,dialog).count()) await click('Next month',dialog)
        await click(date,dialog)
        const panel = quick.locator('.homeFunding')
        const status = panel.getByRole('status')
        await panel.waitFor()
        const loaded = () => panel.locator('button:enabled').filter({hasText:'Refresh'}).waitFor({timeout:20000})
        await loaded()
        const rows = panel.locator('li')
        if (captureRole==='lender') {
          assert.match(await status.innerText(),/No matching rules/)
          assert.equal(await rows.count(),0)
        } else {
          assert.match(await status.innerText(),/Potential after posting/)
          assert.equal(await rows.count(),1)
          assert.equal(await panel.locator('.fundingTotal strong').innerText(),'100 / 100 mUSDC')
          assert.match(await rows.innerText(),/100 mUSDC/)
          assert.match(await rows.innerText(),/5.50%/)
          await inputs.nth(1).fill('5.49')
          assert.equal(await rows.count(),0)
          assert.equal(await panel.locator('.fundingTotal').count(),0)
          await inputs.nth(1).fill('5.50')
          await rows.first().waitFor()
          await panel.locator('.topicInfo').press('Enter')
          await page.locator('.guidePanel[open]').waitFor()
          await page.keyboard.press('Escape')
          await page.locator('.guidePanel[open]').waitFor({state:'hidden'})
          assert.equal(await inputs.first().inputValue(),'100')
          await click('Refresh',panel)
          await loaded()
          await rows.first().waitFor()
        }
        await panel.evaluate(el=>el.scrollIntoView({block:'center'}))
        assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
        await width()
        await captureFresh('-rules')
        assert.equal(walletWrites,0)
        assert.equal(tx.length,0)
      },
      async freshInstant() {
        await ticket.getByText(/Market access ready|Protocol tier checks off/).first().waitFor()
        await click('Borrow', ticket)
        await click('Find matches', ticket)
        await fill('100', '0.08')
        await click('Check instant rate')
        await see(/Auto-lend · Rule/, dialog)
        assert.match(await dialog.innerText(),/Estimated opening health \d+\.\d+/)
        await see('5.50%', dialog)
        await width()
        await dialog.getByText(/Minimum liquidation threshold/).evaluate(el=>el.scrollIntoView({block:'center'}))
        await captureFresh()
        await agree('Borrow now')
        await see(/Loan #\d+ opened at/)
        assert.equal(tx.length,2)
        await width()
      },
      async freshVaultFunding() {
        await scenarios.freshApproval()
      },
      async freshApproval() {
        await page.evaluate(()=>location.hash='/home')
        const quick = page.locator('.quick')
        await click('Lend',quick)
        await chooseHomePair(quick)
        const amount = quick.getByPlaceholder('0.00').first()
        await amount.fill('500')
        await quick.getByPlaceholder('0.00').nth(1).fill('3')
        await quick.locator('.dateTrigger').click()
        const date = new Date(now+3*86400000).toISOString().slice(0,10)
        if (!await btn(date,dialog).count()) await click('Next month',dialog)
        await click(date,dialog)
        await quick.locator('.homeRule .ltvChoices button').first().click()
        const rule = quick.locator('.homeRule')
        assert.match(await quick.innerText(), /Maximum lent at once/)
        assert.match(await rule.innerText(), /After a repayment, this rule can lend other funds/)
        assert.equal(await rule.locator('.homeMinimum bdi').innerText(),'125 mUSDC')
        await rule.evaluate(el=>el.scrollIntoView({block:'center'}))
        await captureFresh('-minimum')
        await quick.locator('.homeRule button.primary').click()
        await click('Check availability',dialog)
        const token = fixtureTokens.liquidToken2
        const allowance = async () => BigInt(await request('eth_call',[{
          to:token,data:encodeFunctionData({abi:erc20Abi,functionName:'allowance',args:[account,fixtureDiamond]}),
        },'latest']))
        const previous = captureRole === 'lender' ? '250' : '750'
        if (stage === 'freshVaultFunding') {
          const review = dialog.locator('.retainedApproval')
          await review.waitFor({timeout:20000})
          assert.match(await review.innerText(), /existing approval stays active/)
          assert.equal(await review.locator('bdi').last().innerText(), (previous === '250' ? '250' : '500')+' mUSDC')
          assert.equal(await allowance(),parseEther(previous))
          const balance = async () => BigInt(await request('eth_call',[{
            to:token,data:encodeFunctionData({abi:erc20Abi,functionName:'balanceOf',args:[account]}),
          },'latest']))
          const before = await balance()
          assert.equal(await btn('Reset token allowance to zero',dialog).count(),0)
          assert.equal(await btn('Approve wallet amount',dialog).count(),0)
          const submit = btn('Confirm add funds',dialog)
          assert.ok(await submit.isDisabled())
          assert.equal(walletWrites,0)
          await width()
          assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
          await captureFresh('-review')
          for(const box of await dialog.getByRole('checkbox').all()) await box.check()
          await submit.click()
          await dialog.getByText(/Confirmed. Close to refresh/).waitFor({timeout:30000})
          assert.equal(tx.length,1)
          const sent = await request('eth_getTransactionByHash',[tx[0]])
          assert.equal(sent.to.toLowerCase(),fixtureDiamond.toLowerCase())
          assert.equal(await allowance(),parseEther(previous))
          assert.equal(await balance(),before)
          assert.equal(BigInt(await request('eth_call',[{to:fixtureDiamond,data:encodeFunctionData({
            abi:parseAbi(['function getLendingBalance(address,address) view returns(uint256)']),
            functionName:'getLendingBalance',args:[account,token],
          })},'latest'])),parseEther('500'))
          await captureFresh('-confirmed')
          return
        }
        await dialog.locator('.approvalReset').waitFor({timeout:20000})
        assert.ok((await dialog.innerText()).includes(previous+' mUSDC'))
        assert.equal(await allowance(),parseEther(previous))
        for(const [i,label] of ['Reset token allowance to zero','Approve wallet amount','Confirm add funds'].entries()){
          const submit = btn(label,dialog)
          await submit.waitFor({timeout:30000})
          assert.equal(tx.length,i)
          assert.ok(await submit.isDisabled())
          assert.equal(await dialog.locator('input:checked').count(),0)
          await width()
          assert.ok(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth+1))
          await captureFresh(['-reset','-approve','-fund'][i])
          for(const box of await dialog.getByRole('checkbox').all())await box.check()
          await submit.click()
          await page.waitForFunction(n=>document.querySelectorAll('dialog[open] a[href*="/tx/"]').length>=n,i+1,{timeout:30000})
          if(i<2){
            const sent = await request('eth_getTransactionByHash',[tx[i]])
            assert.equal(sent.to.toLowerCase(),token.toLowerCase())
            assert.equal(sent.input,encodeFunctionData({abi:erc20Abi,functionName:'approve',args:[fixtureDiamond,i===0?0n:parseEther('500')]}))
          }
        }
        await dialog.getByText(/Confirmed. Close to refresh/).waitFor({timeout:30000})
        assert.equal(tx.length,3)
        assert.equal(await allowance(),0n)
        assert.equal(BigInt(await request('eth_call',[{to:fixtureDiamond,data:encodeFunctionData({
          abi:parseAbi(['function getLendingBalance(address,address) view returns(uint256)']),
          functionName:'getLendingBalance',args:[account,token],
        })},'latest'])),parseEther('500'))
        await captureFresh('-confirmed')
        await page.keyboard.press('Escape')
        await btn('Review rule',quick).waitFor({timeout:20000})
        assert.equal(await amount.inputValue(),'500')
        const opt = quick.locator('.homeReturns input')
        assert.equal(await opt.isChecked(),false)
        await opt.check()
        await quick.locator('.homeReturns').evaluate(el=>el.scrollIntoView({block:'center'}))
        await captureFresh('-opt-in')
        await click('Review rule',quick)
        await dialog.waitFor()
        assert.match(await dialog.innerText(),/Maximum lent at once · 500 mUSDC · Minimum per loan · 125 mUSDC/)
        assert.match(await dialog.innerText(),/After a repayment, this rule can lend other funds/)
        await captureFresh('-rule-review')
        const confirm = async () => {
          await click('Check availability',dialog)
          const submit = dialog.locator('button.primary').filter({hasText:/^Confirm /})
          await submit.waitFor({timeout:20000})
          assert.ok(await submit.isDisabled())
          for(const box of await dialog.getByRole('checkbox').all())await box.check()
          await submit.click()
          await dialog.getByText(/Confirmed. Close to refresh/).waitFor({timeout:30000})
        }
        await confirm()
        const setting = async () => BigInt(await request('eth_call',[{to:fixtureDiamond,data:encodeFunctionData({
          abi:parseAbi(['function getRelendReturns(address,address,address,uint8) view returns(bool,bool)']),
          functionName:'getRelendReturns',args:[account,token,fixtureTokens.mWeth,0],
        })},'latest']))
        assert.equal(tx.length,4)
        assert.equal(await setting(),0n)
        await captureFresh('-created')
        await click('Reinvest returns →',dialog)
        await dialog.getByText(/Anyone can return eligible repayments/).waitFor({timeout:20000})
        assert.equal(tx.length,4)
        await width()
        await captureFresh('-review-returns')
        await confirm()
        assert.equal(tx.length,5)
        assert.equal(await setting(),(1n<<256n)+1n)
        await captureFresh('-reinvested')
      },
      async freshJoint() {
        await ticket.getByText(/Market access ready|Protocol tier checks off/).first().waitFor()
        await click('Borrow',ticket)
        await click('Find matches',ticket)
        await fill('200','0.16','7')
        await click('Check instant rate')
        const options = dialog.locator('.routeList > button[aria-pressed]')
        await options.nth(1).waitFor({timeout:25000})
        assert.equal(await options.count(),2)
        // Balanced prefers one loan when the extra cost is under one basis point.
        assert.match(await options.first().innerText(),/7[.]00%/)
        assert.equal(await dialog.getByText(/Auto-lend · Rule/).count(),1)
        await dialog.getByRole('checkbox').last().check()
        await options.last().click()
        assert.equal(await dialog.getByRole('checkbox').last().isChecked(),false)
        assert.equal(await dialog.getByText(/Auto-lend · Rule/).count(),2)
        await dialog.getByText(/Weighted APR 6[.]50%/).waitFor({timeout:3000})
        await dialog.getByText(/split between lenders/).waitFor({timeout:3000})
        await options.first().evaluate(el=>el.scrollIntoView({block:'center'}))
        await width()
        await captureFresh('-review')
        await dialog.getByRole('checkbox').last().check()
        await pendingInstant(true)
        await btn('Recheck',dialog).waitFor({timeout:5000})
        assert.equal(await options.count(),0)
        assert.equal(await dialog.getByRole('checkbox').count(),0)
        await pendingInstant(false)
        await options.first().waitFor({timeout:5000})
        assert.equal(await dialog.getByRole('checkbox').last().isChecked(),false)
        assert.equal(walletWrites,0)
      },
      async freshBudget() {
        await page.evaluate(()=>location.hash='/home')
        const quick = page.locator('.quick')
        await click('Lend',quick)
        await chooseHomePair(quick)
        const fields = quick.getByPlaceholder('0.00')
        await fields.first().fill('200')
        await fields.nth(1).fill('5')
        await quick.locator('.dateTrigger').click()
        const next = new Date(now+3*86400000).toISOString().slice(0,10)
        if (!await btn(next,dialog).count()) await click('Next month',dialog)
        await click(next,dialog)
        await quick.locator('.combination summary').click()
        await quick.locator('.combination .leg button').first().click()
        await agree('Confirm loan')
        await dialog.getByText(/Loan transaction confirmed/).waitFor({timeout:30000})
        await close()
        assert.equal(await fields.first().inputValue(),'100')
        await quick.getByText(/Remaining lending amount/).evaluate(el=>el.scrollIntoView({block:'center'}))
        await width()
        await captureFresh('-home')
        await fields.first().fill('200')
        assert.equal(await quick.getByText(/Remaining lending amount/).count(),0)
      },
      async freshCompare() {
        const lend = captureRole === 'lender'
        const side = lend ? 'Lend' : 'Borrow'
        const rate = lend ? '5' : '6'
        await page.evaluate(()=>location.hash='/home')
        const quick = page.locator('.quick')
        await click(side,quick)
        await chooseHomePair(quick)
        const fields = quick.getByPlaceholder('0.00')
        await fields.first().fill('200')
        await fields.nth(1).fill(rate)
        if (!lend) await fields.nth(2).fill('0.16')
        await quick.locator('.dateTrigger').click()
        const next = new Date(now+3*86400000).toISOString().slice(0,10)
        if (!await btn(next,dialog).count()) await click('Next month',dialog)
        await click(next,dialog)
        async function verify(root,name) {
          if (lend) await root.locator('.combination summary').click()
          const options = root.locator('.routeList > button[aria-pressed]')
          await options.nth(1).waitFor({timeout:15000})
          assert.equal(await options.count(),2)
          const initial = !lend && name === '-markets' ? 1 : 2
          assert.equal(await root.locator('.allocation .leg').count(),initial)
          await options.last().click()
          assert.equal(await root.locator('.allocation .leg').count(),3-initial)
          await options.first().click()
          assert.equal(await root.locator('.allocation .leg').count(),initial)
          await options.first().evaluate(el=>el.scrollIntoView({block:'center'}))
          await width()
          await captureFresh(name)
          assert.equal(walletWrites,0)
        }
        await verify(quick,'-home')
        if (!lend) {
          await pendingInstant(true)
          await btn('Recheck',quick).waitFor({timeout:5000})
          assert.equal(await quick.locator('.routeList,.quickRow').count(),0)
          await pendingInstant(false)
          await quick.locator('.routeList > button').first().waitFor({timeout:5000})
        }
        await page.evaluate(()=>location.hash='/markets/mUSDC-mWETH')
        await ticket.getByText(/Market access ready|Protocol tier checks off/).first().waitFor()
        await click(side,ticket)
        await click('Find matches',ticket)
        await fill('200',lend?'0.08':'0.16',rate)
        if (lend) await ticket.getByPlaceholder('0.00').nth(2).fill('')
        await verify(ticket,'-markets')
        if (!lend) {
          await pendingInstant(true)
          await btn('Recheck',ticket).waitFor({timeout:5000})
          assert.equal(await ticket.locator('.routeList,.directResults').count(),0)
          await click('Recheck',ticket)
          await dialog.getByText(/Your previous loan is still pending/).waitFor({timeout:12000})
          assert.equal(await dialog.locator('.routeList,.allocation,input[type=checkbox]').count(),0)
          assert.equal(await dialog.locator('a[href$="/tx/0x'+'1'.repeat(64)+'"]').count(),1)
          await width()
          await captureFresh('-pending')
          await close()
          await pendingInstant(false)
          await ticket.locator('.routeList > button').first().waitFor({timeout:5000})
          assert.equal(walletWrites,0)
        }
      },
      async freshCombination() {
        const lend = captureRole === 'lender'
        const side = lend ? 'Lend' : 'Borrow'
        const rate = lend ? '5' : '6'
        await page.evaluate(()=>location.hash='/home')
        const quick = page.locator('.quick')
        await click(side,quick)
        await chooseHomePair(quick)
        const fields = quick.getByPlaceholder('0.00')
        await fields.nth(0).fill('200')
        await fields.nth(1).fill(rate)
        if (!lend) await fields.nth(2).fill('0.16')
        await quick.locator('.dateTrigger').click()
        const next = new Date(now+3*86400000).toISOString().slice(0,10)
        if (!await btn(next,dialog).count()) await click('Next month',dialog)
        await click(next,dialog)
        const card = quick.locator('.combination')
        await card.waitFor({timeout:20000})
        await fields.nth(1).fill('5.5')
        await card.waitFor({state:'detached'})
        await fields.nth(1).fill(rate)
        await card.locator('summary').click()
        const check = async (root,suffix) => {
          await root.locator('.leg').nth(1).waitFor()
          assert.match(await root.innerText(),/5[.]50%/)
          await root.evaluate(el=>el.scrollIntoView({block:'start'}))
          await width()
          await captureFresh(suffix)
          assert.equal(walletWrites,0)
        }
        const reviewCombination = async (root,suffix) => {
          if (lend) await root.locator('.leg button').first().click()
          else await click('Review all or nothing',root)
          const figures = dialog.locator('.reviewFigures')
          await figures.waitFor({timeout:25000})
          assert.match(await figures.innerText(),lend ? /100 mUSDC/ : /200 mUSDC/)
          assert.match(await figures.innerText(),lend ? /6[.]00%/ : /5[.]50%/)
          await width()
          await captureFresh(suffix)
          assert.equal(walletWrites,0)
        }
        await check(card,'-home')
        await reviewCombination(card,'-home-review')
        await page.keyboard.press('Escape')
        await dialog.waitFor({state:'hidden'})
        if (!lend) {
          await fields.first().fill('1000')
          await fields.nth(2).fill('0.80')
          const post = quick.locator('details').filter({hasText:'Post your own order'})
          await post.locator('summary').click()
          const allow = post.getByRole('checkbox',{name:/Allow partial fills/})
          assert.equal(await allow.isChecked(),false)
          await allow.check()
          await post.getByRole('checkbox',{name:/Allow smaller loans/}).check()
          assert.match(await post.innerText(),/125 mUSDC/)
          const calculator = post.locator('.fillEstimate')
          await calculator.locator('summary').click()
          await calculator.locator('input').fill('1')
          await calculator.getByRole('alert').waitFor({timeout:3000})
          assert.equal(await calculator.getByRole('button').count(),0)
          await calculator.locator('input').fill('0.20')
          assert.match(await allow.locator('..').innerText(),/125 mUSDC/)
          await calculator.getByRole('button').click()
          assert.match(await allow.locator('..').innerText(),/200 mUSDC/)
          await post.evaluate(el=>el.scrollIntoView({block:'center'}))
          await width()
          await captureFresh('-flexible')
          await allow.uncheck()
          assert.equal(await post.getByRole('checkbox').count(),1)
          assert.equal(walletWrites,0)
        }
        await page.evaluate(()=>location.hash='/markets/mUSDC-mWETH')
        await ticket.getByText(/Market access ready|Protocol tier checks off/).first().waitFor()
        await click(side,ticket)
        await click('Find matches',ticket)
        await fill('200',lend?'0.08':'0.16',rate)
        const panel = ticket.locator(lend?'.combination':'.allocation')
        if (lend) await panel.locator('summary').click()
        if (lend) {
          await click('Any term',ticket)
          await ticket.getByPlaceholder('0.00').nth(2).fill('')
          await panel.locator('.leg').nth(1).waitFor({timeout:10000})
        }
        await check(panel,'-market')
        await reviewCombination(panel,'-market-review')
        if (lend) {
          await agree('Confirm loan')
          await dialog.getByText(/Loan transaction confirmed/).waitFor({timeout:30000})
          await close()
          assert.equal(await ticket.getByPlaceholder('0.00').first().inputValue(),'100')
          const left = ticket.getByText(/Remaining lending amount/)
          await left.evaluate(el=>el.scrollIntoView({block:'center'}))
          await width()
          await captureFresh('-remaining')
        }
      },
      freshHomeLend:()=>quickReview(true),
      freshHomeBorrow:()=>quickReview(false),
      async freshDated(){
        await link('orders')
        await page.getByPlaceholder('Pair, #ID or address').fill('#'+orders[0].id)
        const row=page.locator('.order').filter({hasText:'Borrower #'+orders[0].id})
        await row.getByText(/3 days if filled now/).waitFor({timeout:15000})
        await row.scrollIntoViewIfNeeded()
        await width()
        await captureFresh('-book')
        await click('Lend',row)
        await btn('Confirm loan',dialog).or(btn('Recheck',dialog)).first().waitFor()
        assert.ok(await btn('Confirm loan',dialog).isVisible(),await dialog.innerText())
        await dialog.getByText('Funding closes',{exact:true}).evaluate(el=>el.scrollIntoView({block:'center'}))
        await width()
        await captureFresh('-review')
        await agree('Confirm loan')
        await dialog.getByText(/Loan transaction confirmed|Check receipts before retrying/).first().waitFor({timeout:30000})
        assert.match(await dialog.innerText(),/Loan #\d+ · 3 days · Due /)
        await width()
        await dialog.getByText(/3 days · Due /).evaluate(el=>el.scrollIntoView({block:'center'}))
        await captureFresh('-receipt')
        assert.equal(tx.length,2)
      },
      freshBorrow:()=>freshReview(false),
      freshLend:()=>freshReview(true),
      pledgeTake:()=>itemTake(true,false),
      lendTake:()=>itemTake(false,false),
      pledgeGrace:()=>itemState('Approve payment'),
      pledgeLate:()=>itemState('Start default settlement'),
      noPayout:()=>itemState(),
      defaultClaim:()=>itemState('Claim to vault'),
      pledgeReturn:()=>itemState('Claim to vault'),
      proceeds:()=>itemState('Claim to vault'),
      multiBorrower:multipleUnits,
      multiLender:multipleUnits,
      multiRenter:multipleUnits,
      multiOwner:multipleUnits,
      pledger:()=>itemPosition(false,true),
      nftLender:()=>itemPosition(false,false),
      supplyRental:()=>itemTake(true),
      takeRental:()=>itemTake(false),
      rentalCharge:()=>itemState('Charge one day of prepaid rent'),
      rentalGrace:()=>itemState('Return NFT'),
      rentalLate:()=>itemState('Start default settlement'),
      rentalRefund:()=>itemState('Claim to vault'),
      rentalClaim:()=>itemState('Claim to vault'),
      rentalOwner:()=>itemPosition(true,false),
      renter:()=>itemPosition(true,true),
      rentalRequest:()=>itemReview(true,true),
      nftLend:()=>itemReview(false,true),
      rentalListing:()=>itemReview(true),
      async protectedTransfer() {
        await page.evaluate(()=>location.hash='/markets/nft/new')
        await page.getByLabel('Token ID').fill(String(id))
        await page.getByLabel(/Loan amount/).fill('100')
        await click('Review terms')
        const send = btn('Send NFT and authorize this order')
        await send.waitFor()
        const box = page.getByLabel('I accept the terms and risks of this step.')
        await box.check()
        await send.evaluate(el=>el.scrollIntoView({block:'center'}))
        await captureFresh('-transfer')
        await page.clock.setFixedTime(new Date(now + 30 * 60_000))
        await send.click()
        const again = btn('Confirm order again')
        await again.waitFor()
        assert.equal(tx.length, 1)
        assert.ok(await again.isDisabled())
        const movement = page.locator('.fundFlow[aria-label="Movement of funds"]')
        await movement.getByText(/Network fees may apply separately/).waitFor()
        const text = await movement.innerText()
        assert.ok(text.includes('Your vault') && text.includes('Reserved in your vault'))
        assert.ok(text.includes('Only the same order') && !text.includes('Your wallet'))
        await movement.locator('.topicInfo').press('Enter')
        await page.locator('.guidePanel[open]').waitFor()
        await page.keyboard.press('Escape')
        await page.locator('.guidePanel[open]').waitFor({state:'hidden'})
        assert.equal(tx.length, 1)
        await box.check()
        await again.evaluate(el=>el.scrollIntoView({block:'center'}))
        await width()
        await captureFresh('-retry')
        await again.click()
        await again.waitFor({state:'hidden'})
        assert.equal(tx.length, 2)
        assert.equal(walletWrites, 3)
      },
      nftRequest:()=>itemReview(false),
      async privateOffer() {
        await link('portfolio/orders')
        await page.setViewportSize({width:375,height:812})
        await link('portfolio/private')
        assert.equal(await page.getByRole('checkbox',{name:'Automatically list this offer publicly'}).count(),0)
        await click('Contacts')
        await page.getByLabel('Nickname',{exact:true}).fill('Test borrower')
        const field=page.getByLabel('Wallet address',{exact:true})
        await field.fill('invalid')
        await click('Save contact')
        await page.getByText('Enter a valid wallet address.').waitFor()
        await field.fill(other)
        await click('Save contact')
        const slot = 'alpha06.private.1.' + account.toLowerCase()
        const savedName = () => page.evaluate(key => JSON.parse(localStorage.getItem(key)).contacts[0]?.name, slot)
        for (const size of [1280,375]) {
          await page.setViewportSize({width:size,height:812})
          for (const light of [true,false]) {
            if (!!(await page.locator('.app.light').count()) !== light) await switchTheme()
            await page.locator(light ? '.app.light' : '.app:not(.light)').waitFor()
            await click('Remove')
            await dialog.getByText('Remove this contact?').waitFor()
            assert.ok((await dialog.innerText()).toLowerCase().includes(other.toLowerCase()))
            assert.ok(await dialog.evaluate(d => d.scrollWidth <= d.clientWidth + 1))
            if (process.env.ALPHA06_SCREENSHOTS) await page.screenshot({
              path: process.env.ALPHA06_SCREENSHOTS+'/contact-review-'+size+'-'+(light?'light':'dark')+'.png',
            })
            await click('Keep contact', dialog)
            assert.equal(await savedName(), 'Test borrower')
          }
        }
        await click('Remove')
        await page.evaluate(key => {
          const book = JSON.parse(localStorage.getItem(key))
          book.contacts[0].name = 'Renamed'
          localStorage.setItem(key, JSON.stringify(book))
          window.dispatchEvent(new StorageEvent('storage',{key}))
        }, slot)
        await click('Remove contact', dialog)
        await page.getByText(/contact changed in another tab/).waitFor()
        assert.equal(await savedName(), 'Renamed')
        await click('Remove')
        await dialog.getByText('Renamed', {exact:true}).waitFor()
        await click('Remove contact', dialog)
        await page.getByText(/Contact removed/).waitFor()
        assert.equal(await savedName(), undefined)
        await page.getByLabel('Nickname',{exact:true}).fill('Test borrower')
        await field.fill(other)
        await click('Save contact')
        await click('Edit nickname')
        await page.getByLabel('Nickname',{exact:true}).fill('Unsaved edit')
        await page.evaluate(key => {
          const book = JSON.parse(localStorage.getItem(key))
          book.contacts[0].name = 'Other tab'
          localStorage.setItem(key, JSON.stringify(book))
          window.dispatchEvent(new StorageEvent('storage',{key}))
        }, slot)
        await page.getByText('Other tab', {exact:true}).waitFor()
        await click('Save contact')
        await page.getByText(/contact changed in another tab/).waitFor()
        await click('Discard edit')
        const signer = privateKeyToAccount(generatePrivateKey())
        const list = {
          owner: signer.address, listId: newListId(), version: 1, name: 'Visitors',
          issuedAt: Math.floor(now / 1000), wallets: [{ wallet: other, nickname: 'Suggested' }],
        }
        const file = {list, signature: await signer.signTypedData(sharedListTypedData(list))}
        await page.getByLabel('Import signed list').setInputFiles({
          name:'list.json', mimeType:'application/json', buffer:Buffer.from(listFileText(file)),
        })
        await see('1 wallet · 1 added · 0 removed · 0 renamed')
        await see('Keep Other tab')
        await click('Save list and new contacts')
        await see('Visitors · v1')
        const next = {...list, version:2, wallets:[{wallet:account,nickname:'Reader'}]}
        const url = await listLink({list:next,signature:await signer.signTypedData(sharedListTypedData(next))}, origin)
        await page.evaluate(hash=>location.hash=hash,new URL(url).hash)
        await click('Review link')
        await see('Removed · Suggested')
        await see('Your wallet · skipped')
        for (const size of [1280,375]) {
          await page.setViewportSize({width:size,height:812})
          for (const light of [true,false]) {
            if (!!(await page.locator('.app.light').count()) !== light) await switchTheme()
            await page.locator(light ? '.app.light' : '.app:not(.light)').waitFor()
            await btn('Save list and new contacts').scrollIntoViewIfNeeded()
            await width()
            await see('1 wallet · 1 added · 1 removed · 0 renamed')
            await see('Removed · Suggested')
          }
        }
        await click('Save list and new contacts')
        await see('Visitors · v2')
        await page.getByLabel('List link',{exact:true}).fill(url)
        await click('Review link')
        await page.getByRole('alert').filter({hasText:'already saved'}).waitFor()
        assert.equal(await page.evaluate(key=>JSON.parse(localStorage.getItem(key)).contacts[0].name,slot),'Other tab')
        await page.getByLabel('List name').fill('Friends')
        await page.locator('.privCheck input').check()
        await click('Sign and export v1 · 1/256')
        await page.getByText('Friends · v1',{exact:false}).click()
        await click('Edit list')
        await page.getByLabel('List name').fill('Family')
        await click('Sign and export v2 · 1/256')
        await page.getByText('Family · v2',{exact:false}).waitFor()
        assert.equal(await page.evaluate(key=>JSON.parse(localStorage.getItem(key)).shared.length,slot),2)
        await page.getByText(/one recipient per offer.*Scheduled publication isn’t available yet/).waitFor()
        await click('Use address')
        await page.getByLabel('You lend · mUSDC').fill('100')
        await page.getByLabel('Collateral · WETH').fill('0.08')
        await page.getByLabel('Loan term in days').fill('3')
        await page.getByLabel('Annual rate (%)').fill('5')
        await click('Review private offer')
        await see('Incomplete testnet report for mUSDC')
        await page.getByText(/I accept these terms/).click()
        // Simulate a write whose storage event has not arrived in this tab.
        await page.evaluate(key => {
          const book = JSON.parse(localStorage.getItem(key))
          book.contacts[0].name = 'Updated from another tab'
          localStorage.setItem(key, JSON.stringify(book))
        }, slot)
        await click('Sign private offer')
        await btn('Copy private link').waitFor()
        assert.equal(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).contacts[0].name, slot), 'Updated from another tab')
        await width()
        assert.equal(tx.length,0)
        assert.equal(await btn('Withdraw schedule').count(),0)
        assert.equal(await btn('Remove listing').count(),0)
        await click('Cancel and recreate')
        assert.equal(await page.getByLabel('You lend · mUSDC').inputValue(),'100')
        await page.getByLabel('Annual rate (%)').fill('5.25')
        await click('Review private offer')
        await btn('Confirm cancellation on-chain').waitFor()
        assert.equal(await btn('Sign private offer').count(),0)
        await click('Confirm cancellation on-chain')
        await page.getByText(/Cancellation confirmed/).waitFor()
        assert.equal(tx.length,1)
        await click('Review private offer')
        await page.getByText(/I accept these terms/).click()
        await click('Sign private offer')
        await btn('Copy private link').waitFor()
        await page.getByText('Private · Filled or cancelled').waitFor()
        assert.equal(tx.length,1)
      },
      async backup() {
        await click('Account controls')
        await click('I’m a backup')
        await dialog.getByLabel('Original account address').fill(account)
        assert.ok(await btn('Check original account').isDisabled())
        await dialog.getByLabel('Original account address').fill(other)
        await click('Check original account')
        await click('Sign backup proof')
        await see(/Copy this proof/)
        assert.match(await dialog.getByLabel('Backup proof').inputValue(), /^\d+\.0x[0-9a-f]+$/i)
        assert.equal(tx.length, 0)
      },
      async recovery() {
        await click('Account controls')
        await dialog.getByText('Set up a recovery address').click()
        await dialog.getByLabel('Backup wallet address').fill(other)
        await dialog.getByLabel('Signed proof').fill('invalid')
        await click('Verify and review')
        await see('Check the backup address, signature and expiration.')
        await dialog.getByLabel('Signed proof').fill(proof)
        await click('Verify and review')
        await see(/The first address waits/)
        await click('Confirm in wallet')
        await see('Confirmed. Check the updated details below.')
        assert.equal(tx.length, 1)
      },
      async limits() {
        await click('Convert or refinance', loanRow())
        await click('Refinance', dialog)
        const limit = btn('Review rate and date limits', dialog)
        await limit.waitFor()
        assert.ok(await limit.isDisabled())
        await dialog.getByLabel('Latest new end').fill(new Date(now + 35 * 86400000).toISOString().slice(0, 10))
        await limit.click()
        await click('Confirm in wallet')
        await see('Confirmed. Check the updated details below.')
        await see(/Current limit/)
        assert.equal(tx.length, 1)
      },
      async groupPayment() {
        await mobile()
        await link('activity/alerts')
        const grouped = page.locator('.alertRow').filter({ hasText: '200 mUSDC total principal' })
        await grouped.waitFor()
        assert.match(await grouped.innerText(), /Loans #\d+, #\d+/)
        await width()
        await grouped.getByText('Manage all parts in Portfolio').click()
        await see(/Collateral · /, page.locator('.borrowingCard').first())
        await click('Repay all parts')
        assert.equal(await btn('Approve and repay all parts', dialog).count(), 0)
        await close()
        assert.equal(tx.length, 0)
        assert.equal(await page.getByText('Save next reminder', { exact: true }).count(), 1)
        await click('Repay all parts')
        await click('Check payoff', dialog)
        await btn('Approve and repay all parts', dialog).waitFor()
        await dialog.getByLabel('Movement of funds').filter({hasText:'Listed loan repayments'}).waitFor()
        await width()
        await click('Approve and repay all parts', dialog)
        await page.locator('.borrowingCard').waitFor({ state: 'hidden', timeout: 120000 })
        await dialog.getByText(/All reviewed loans repaid/).waitFor()
        await close()
        assert.equal(tx.length, 2)
      },
      async reserves() {
        await mobile()
        for (const tab of ['orders','funds']) {
          await link('portfolio/'+tab)
          const lookup = page.locator('.portfolioLookups summary')
          await lookup.click()
          const corners = await lookup.evaluate((el) => getComputedStyle(el).borderTopLeftRadius)
          assert.ok(parseFloat(corners) > 0)
          await lookup.click()
        }
        await link('portfolio')
        await click('Automate', loanRow())
        const checks = dialog.locator('.keeperChecks')
        await checks.waitFor()
        assert.ok(
          await checks.evaluate(
            (el) => parseFloat(getComputedStyle(el).paddingLeft) >= 14 && el.scrollWidth <= el.clientWidth,
          ),
        )
        await page.setViewportSize({ width: 320, height: 844 })
        const tabs = dialog.locator('.switch').first().getByRole('button')
        assert.equal(await tabs.count(), 3)
        assert.equal(await tabs.evaluateAll((buttons) => new Set(buttons.map((b) => b.offsetTop)).size), 1)
        await width()
        await mobile()
        await click('Reserves', dialog)
        const amount = dialog.locator('input[inputmode=decimal]')
        await amount.fill('10000')
        assert.ok(await btn('Review funding', dialog).isDisabled())
        await amount.fill('10')
        await click('Review funding')
        await click('Confirm in wallet')
        await see(/Transaction confirmed/)
        await see(/Payment · 10 mUSDC/)
        await click('Release', dialog)
        await amount.fill('10')
        await click('Review release', dialog)
        await click('Confirm in wallet')
        await see(/Payment · 0 mUSDC/)
        assert.equal(tx.length, 3)
      },
      async request() {
        // The wallet header connects before the ticket finishes checking
        // permissions and inserts the minimum-fill and collateral controls.
        await ticket
          .getByText('Market access ready', { exact: true })
          .or(ticket.getByText('Protocol tier checks off', { exact: true }))
          .waitFor()
        await click('Borrow', ticket)
        await click('Set rate', ticket)
        await fill('100', '0.08')
        await ticket.locator('.draftRisk').getByText(/Opening cap/).waitFor({timeout:20000})
        await captureTerms()
        await ticket.locator('.dueWindow input').check()
        const midnight = new Date(now)
        midnight.setUTCHours(24, 0, 0, 0)
        const windowEnd = ticket.locator('.fundingWindow time')
        await windowEnd.waitFor()
        assert.equal(await windowEnd.getAttribute('datetime'), midnight.toISOString())
        await width()
        await ticket.getByText(/Funding today only/).waitFor()
        refuseAgeRead = true
        await click('Review request', ticket)
        const review = page.getByRole('dialog', { name: 'Review request', exact: true })
        await review.waitFor()
        const recheck = btn('Recheck', review)
        await recheck.waitFor()
        assert.ok(await review.getByRole('alert').isVisible())
        assert.equal(await btn('Confirm order', review).count(), 0)
        assert.equal(tx.length, 0)
        assert.ok(refusedReads > 0, 'Expected the injected funding-window failure')
        // A refusal and a successful review are both terminal. Never wait for
        // a confirmation button while the app is already showing a refusal.
        const confirm = btn('Confirm order', review)
        // Exercise a repeated failure before restoring the real read.
        for (let attempt = 1; attempt <= 3; attempt++) {
          refuseAgeRead = attempt === 1
          const previous = refusedReads
          await recheck.press('Enter')
          await review.locator('[data-review-attempt="' + attempt + '"]').waitFor()
          await confirm.or(recheck).first().waitFor({timeout:120000})
          if (attempt === 1) {
            assert.ok(refusedReads > previous)
            assert.equal(await confirm.count(), 0)
          }
          if (await confirm.isVisible()) break
          assert.equal(tx.length, 0)
          assert.ok(await review.getByRole('alert').count(), 'Review stopped on a protocol condition')
        }
        assert.ok(recoveredReads > 0, 'Recheck did not fetch the funding window')
        if(!await confirm.isVisible()) console.error('Review refusal',await review.getByRole('alert').allTextContents())
        assert.ok(await confirm.isVisible(), 'Request still refused after read-only recheck')
        const cutoff = midnight.toISOString().slice(0, 19).replace('T', ' ') + ' UTC'
        assert.equal(await review.locator('dt', {hasText: /^Funding closes$/}).locator('..').locator('dd').innerText(), cutoff)
        await agree('Confirm order')
        await see(/Order posted\./)
        await close()
        await link('portfolio')
        await link('portfolio/orders')
        await onPosted()
        assert.equal(await btn('Renew remaining request').count(), 0)
        // Move just this isolated branch past the exclusive cutoff.
        await request('evm_setNextBlockTimestamp', [Math.floor(now / 1000) + 86400])
        await request('evm_mine')
        await click('Refresh portfolio')
        await see(/Expired · Cancellation releases funds/)
        await see(/Cancellation only/)
        assert.equal(await btn('Renew remaining request').count(), 0)
        await click('Cancel order')
        await see(/five-minute cancellation delay/)
        // Only the runner can advance Anvil. The page has no mining methods.
        await request('anvil_mine', ['0x20', '0xa'])
        await click('Confirm cancellation')
        await see(/Confirmed\./, dialog)
        assert.equal(tx.length, 3)
      },
      async datedRule() {
        await scenarios.createRule()
      },
      async createRule() {
        await click('Lend', ticket)
        const options = ticket.locator('.ruleOptions')
        await options.waitFor()
        assert.equal(await options.evaluate(el => el.open), false)
        await selectDate()
        const window = ticket.locator('.ruleWindow')
        await window.waitFor()
        const date = new Date(now + 3 * 86400000).toISOString().slice(0,10)
        const last = new Date(now + 2 * 86400000).toISOString().slice(0,10)
        assert.ok((await window.innerText()).includes(last+' 23:59:59 UTC'))
        if (stage === 'datedRule') {
          await options.locator('summary').click()
          const shorter = ticket.getByPlaceholder('Use full window')
          await shorter.fill('4')
          assert.ok(await btn('Review rule', ticket).isDisabled())
          await shorter.fill('')
          await options.locator('summary').click()
          const field = ticket.getByLabel('Maximum loan to value (%)', {exact:true})
          const previous = await field.inputValue()
          const target = ticket.locator('.ltvChoices button').first()
          await target.press('Enter')
          assert.equal(Number(await field.inputValue()), Number((await target.innerText()).slice(0,-1)))
          await captureTerms()
          await field.fill(previous)
          assert.ok((await ticket.locator('.dateTrigger').getAttribute('aria-label')).includes(date))
        } else {
          await options.locator('summary').click()
          await options.getByRole('checkbox').check()
          const days = ticket.getByPlaceholder('1–365')
          await days.fill('366')
          await see(/Choose 1–365 whole days/)
          await days.fill('3')
        }
        await ticket.getByLabel('Maximum lent at once', { exact: true }).fill('100')
        await ticket.getByLabel('Minimum per loan', { exact: true }).fill('100')
        await ticket.getByLabel('Minimum APR (%)', { exact: true }).fill('5.5')
        await click('Review rule')
        await click('Check availability')
        await see('Code may change', dialog)
        reportTime += 1000
        await page.clock.setFixedTime(new Date(reportTime))
        await agree('Confirm create rule')
        await see('The preview changed', dialog)
        assert.equal(tx.length, 0)
        await click('Check availability')
        await see('Transfers can be paused', dialog)
        await agree('Confirm create rule')
        await see(/Confirmed. Close to refresh/)
        assert.equal(tx.length, 1)
      },
      async instruction(){
        await click('Manage lending',loanRow())
        await dialog.locator('summary').filter({hasText:'Standing sale instruction'}).click()
        await dialog.getByLabel('Duration in hours').fill('6')
        assert.ok(await btn('Review instruction').isDisabled())
        await dialog.getByLabel(/I authorize a sale/).check()
        await click('Review instruction')
        await btn('Set sale instruction').waitFor()
        await captureManagement('permission')
        await click('Set sale instruction')
        await dialog.getByText(/Confirmed. Close to refresh the position/).waitFor()
        assert.equal(tx.length,1)
      },
      async sell(){
        await click('Manage lending',loanRow())
        await dialog.locator('summary').filter({hasText:'Sell now'}).click()
        await dialog.getByText("Enter buyer details manually").click()
        assert.ok(await dialog.getByLabel('Buy offer number').isVisible())
        await dialog.getByLabel('Buy offer number').fill('0')
        await click('Review sale')
        await dialog.getByText(/Check the buy offer number/).waitFor()
        assert.equal(tx.length,0)
        await dialog.locator('details:not([open]) > summary').filter({hasText:'Sell now'}).click()
        await click('Find buyers')
        for(const ref of proof.split(','))await dialog.getByLabel('Buy offer #'+ref+' ·').check()
        await captureManagement('buyers')
        await click('Review selected buyers · 2')
        await dialog.getByText('Checking current terms…').waitFor({state:'hidden'})
        assert.ok(await btn('Sell position').isVisible(),await dialog.innerText())
        await captureManagement('sale')
        await click('Sell position')
        await dialog.getByText(/Confirmed. Close to refresh the position/).waitFor()
        assert.equal(tx.length,1)
      },
      async listing() {
        await click('Manage lending',loanRow())
        await dialog.getByText('List at a price',{exact:false}).first().waitFor()
        await captureManagement('lender')
        await dialog.locator('summary').filter({hasText:'List at a price'}).click()
        await dialog.getByLabel('Sale APR (%)',{exact:true}).fill('5.5')
        await dialog.getByLabel('Listing hours').fill('6')
        assert.ok(await btn('Review listing').isDisabled())
        await dialog.getByRole('checkbox').check()
        await click('Review listing')
        await btn('List position').or(dialog.getByRole('status')).first().waitFor()
        await dialog.getByText('Checking current terms…').waitFor({state:'hidden'})
        assert.ok(await btn('List position').isVisible(),await dialog.innerText())
        await captureManagement('listing')
        await click('List position')
        await dialog.getByText(/Confirmed. Close to refresh the position/).waitFor()
        assert.equal(tx.length,1)
      },
      async grace(){
        await click('Manage borrowing',loanRow())
        await dialog.getByText(/In grace/).waitFor()
        await captureManagement('borrower-grace')
        await click('Review full repayment')
        await btn('Approve and confirm').waitFor()
        assert.equal(tx.length,0)
      },
      async overdue(){
        await click('Manage borrowing',loanRow())
        await dialog.getByText(/Adding collateral does not reopen/).waitFor()
        assert.equal(await btn('Full repayment').count(),0)
        assert.equal(await btn('Review add collateral').count(),1)
        await captureManagement('borrower-after-grace')
        assert.equal(tx.length,0)
      },
      async elapsed(){
        await click('Manage lending',loanRow())
        await dialog.getByText(/Ordinary repayment closed/).waitFor()
        assert.equal(await btn('Review listing').count(),0)
        await captureManagement('lender-after-grace')
        await click('Review default settlement')
        await dialog.getByText('Checking current terms…').waitFor({state:'hidden'})
        assert.ok(await btn('Start default settlement').isVisible(),await dialog.innerText())
        await captureManagement('settlement')
        await click('Start default settlement')
        await dialog.getByText(/Confirmed. Close to refresh the position/).waitFor().catch(async()=>{throw Error(await dialog.innerText())})
        assert.equal(tx.length,1)
      },
      async lender() {
        const row = loanRow()
        await click('Manage lending', row)
        await click('Check current position')
        await see(/Payments held for you|outstanding|Principal/i, dialog)
        await dialog.getByText(/Grace ends/).first().waitFor()
        await close()
        await click('Renewal', row)
        await see('Renew with the same lender')
        await dialog.getByLabel('Minimum APR').fill('4')
        await dialog.getByLabel('Maximum APR').fill('6')
        await dialog.getByLabel('Latest end').fill(new Date(now + 35 * 86400000).toISOString().slice(0, 10))
        await click('Review renewal')
        await click('Confirm in wallet')
        await see(/Transaction confirmed/)
        assert.equal(tx.length, 1)
      },
      async payoff() {
        const row = loanRow()
        await btn('Manage borrowing', row).click({ timeout: 600000 })
        await dialog.locator('.loanClock').waitFor()
        await captureManagement('borrower')
        await click('Full repayment')
        await click('Review full repayment')
        await dialog.getByText(/Grace ends/).first().waitFor()
        await click('Approve and confirm')
        await see(/Confirmed\. Wallet debit/)
        await close()
        await see(new RegExp('Loan #' + id + ' · Repaid'))
        await link('activity/alerts')
        await link('activity/mine')
        await see('Loan repaid')
        assert.equal(tx.length, 2)
      },
      async marketAccess() {
        await mobile()
        await click('Account controls')
        await click('Market access', dialog)
        await see('Strict mode · Off', dialog)
        await width()
        await click('Turn on Strict mode', dialog)
        await dialog.locator('.accessReview').getByText('Turn on Strict mode immediately.', { exact: true }).waitFor()
        await captureManagement('strict-review')
        assert.ok(await btn('Confirm in wallet', dialog).isDisabled())
        await width()
        await click('Back', dialog)
        assert.equal(tx.length, 0)
        await click('Turn on Strict mode', dialog)
        await agree('Confirm in wallet')
        await see('Strict mode · On', dialog)
        assert.equal(tx.length, 1)
        await width()
      },
      async positions() {
        await link('portfolio/funds')
        await mobile()
        await click('Exact amounts')
        await click('Short amounts')
        await page.getByText('Check token approvals').click()
        await click('Check wallet')
        await see(/No remaining approvals/)
        await click('Account controls')
        await see('Set up a recovery address')
        await close()
        await page.getByText('Find unused loan reserves').click()
        await page.getByLabel('Borrowing number').fill('999999')
        await click('View reserves')
        await see(/Position verification failed. Check borrowing number, owner and connection./)
        await close()
        await link('portfolio')
        const row = loanRow()
        await click('Convert or refinance', row)
        await click('Convert & repay', dialog)
        await see(/Preview vault sale/)
        await click('Refinance', dialog)
        await see(/Payoff now/)
        await close()
        await click('Automate', row)
        await see('Automatic collateral top-up')
        await click('Reserves', dialog)
        await click('Collateral', dialog)
        await click('Renewal', dialog)
        await click('Rules', dialog)
        await dialog.getByLabel('Add collateral when health falls').check()
        await click('Review automation')
        await click('Confirm in wallet')
        await see(/Transaction confirmed/)
        await click('Reserves', dialog)
        await see(/Remaining gap after full wallet balance/, dialog)
        assert.ok(await btn('Use available wallet balance', dialog).isDisabled())
        assert.ok(await btn('Review funding', dialog).isDisabled())
        await width()
        await close()
        await link('activity/alerts')
        await see(/Open actions for/)
        await link('activity/mine')
        await see(/Confirmed on-chain/)
        await see('Could not load activity.')
        assert.equal(tx.length, 1)
        await width()
      },
      async refinance() {
        await link('portfolio/orders')
        await page.getByText('Fund a refinance request').click()
        const input = page.getByLabel('Request number')
        await input.fill('999999')
        await click('Check request')
        await see(/No supported refinance request found/)
        await input.fill(String(id))
        await click('Check request')
        await agree('Confirm loan')
        await see(/Loan transaction confirmed/)
        assert.equal(tx.length, 2)
      },
      async vault() {
        await link('portfolio/funds')
        await click('Withdraw', page.locator('.funds article').filter({ hasText: 'mUSDC' }))
        await page.getByLabel('Amount to withdraw').fill('1000000')
        await see(/Enter a positive amount/)
        await page.getByLabel('Amount to withdraw').fill('10')
        await page.locator('dialog[open] h2 .topicInfo').first().click()
        await page.locator('.guidePanel.brief').waitFor()
        await page.keyboard.press('Escape')
        assert.equal(await page.getByLabel('Amount to withdraw').inputValue(), '10')
        await click('Check and review')
        await see(/Expected to queue/)
        await dialog.getByLabel('Movement of funds').filter({hasText:'Requested wallet'}).waitFor()
        await click('Confirm withdrawal')
        await see(/Queued payout #/)
        assert.equal(tx.length, 1)
      },
      async release() {
        await link('portfolio/funds')
        await click('Review release')
        await click('Check and review')
        await see(/Expected now/)
        await click('Confirm release')
        await see(/10 mUSDC delivered to/)
        assert.equal(tx.length, 1)
      },
      async rules() {
        await click('Lend', ticket)
        await click('Recheck rules', ticket)
        await ticket.getByText(new RegExp('(?:^|[^a-zA-Z])WETH · Rule ' + (ruleSlot + 1) + '\\b')).click()
        await click('Instant lending settings')
        await click('Enable instant fills')
        await see(/Instant fills enabled. Earliest access/)
        assert.equal(tx.length, 1)
      },
      async returns() {
        await click('Lend', ticket)
        const rule = ticket.locator('details.match').filter({ hasText: new RegExp('(?:^|[^a-zA-Z])WETH · Rule ' + (ruleSlot + 1) + '\\b') })
        await rule.locator('summary').click()
        await rule.getByRole('button', { name: /Reinvest returns|Stop reinvesting/i }).click()
        await click('Check availability')
        assert.equal(await dialog.locator('input[type=checkbox]:checked').count(),0)
        await agree(/Confirm .*reinvest/i)
        await see(/Confirmed. Close to refresh/)
        assert.equal(tx.length, 1)
      },
      async repay() {
        const row = loanRow()
        await btn('Manage borrowing', row).click({ timeout: 600000 })
        await click('Interest only')
        await click('Add collateral')
        await click('Partial repayment')
        await dialog.getByPlaceholder('0.00').fill('20')
        await click('Review partial repayment')
        await click('Approve and confirm')
        await see(/Confirmed\. Wallet debit/)
        await close()
        await link('activity/alerts')
        await link('activity/mine')
        await see('Partial repayment')
        await see(/Confirmed on-chain/)
        assert.equal(tx.length, 2)
      },
      async claim() {
        await page.locator('header .bellBadge').waitFor({ timeout: 600000 })
        await checkIcons()
        await click(/Review (all claims|first )/)
        await dialog.locator('.claimRow input:checked').first().waitFor()
        const selected = await dialog.locator('.claimRow input:checked').count()
        assert.ok(selected > 0)
        await see(new RegExp('^' + selected + ' selected'), dialog)
        await click('Clear all', dialog)
        await see(/0 selected/, dialog)
        assert.equal(await dialog.locator('.claimRow input:checked').count(), 0)
        await close()
        await link('activity/alerts')
        for (const appearance of ['light', 'dark']) {
          if (!!(await page.locator('.app.light').count()) !== (appearance === 'light')) await switchTheme()
          await see(/Open actions for/)
          await page
            .getByRole('button', { name: new RegExp('Review .*#' + id + '\\b') })
            .first()
            .click()
          await see(/Estimated payout/, dialog)
          await see(/Available to claim/, dialog)
          const permission = dialog.locator('.claimPermission')
          await permission.getByText(/^Automatic claims are (unavailable|off)/).waitFor()
          const info = permission.locator('.topicInfo')
          await info.press('Enter')
          await page.locator('dialog.guidePanel[open]').waitFor()
          await page.keyboard.press('Escape')
          await page.locator('dialog.guidePanel[open]').waitFor({state:'hidden'})
          await captureManagement('claim-permission-' + appearance)
          assert.equal(tx.length, 0)
          if (appearance === 'light') await close()
        }
        await click('Review withdrawal or collateral options')
        await click('Withdraw later', dialog)
        await see(/Remember this choice/, dialog)
        await click('Review transaction')
        await click('Claim to vault')
        await see(/Claim confirmed/)
        await click(/^Review withdrawal /, dialog)
        await btn('Confirm withdrawal', dialog).waitFor()
        assert.equal(tx.length, 1)
      },
      async post() {
        await click('Lend', ticket)
        await click('One-time', ticket)
        await fill('100', '', '5')
        const inputs = ticket.getByPlaceholder('0.00')
        const target = ticket.locator('.ltvChoices button').first()
        await target.press('Enter')
        const pledge = await inputs.nth(1).inputValue()
        assert.ok(Number(pledge) > 0)
        await inputs.first().fill('200')
        assert.ok(Number(await inputs.nth(1).inputValue()) > Number(pledge))
        await inputs.first().fill('100')
        assert.equal(await inputs.nth(1).inputValue(), pledge)
        await captureTerms()
        await inputs.nth(1).fill('0.08')
        assert.equal(await target.getAttribute('aria-pressed'), 'false')
        assert.equal(tx.length, 0)
        await click('Review offer')
        await dialog.getByText('Funding closes', {exact:true}).waitFor()
        assert.ok((await dialog.innerText()).includes(new Date(now+3*86400000).toISOString().slice(0,10)+' UTC'))
        reject = 'eth_sendTransaction'
        await agree('Confirm order')
        await see(/Check receipts before retrying/)
        assert.equal(tx.length, 0)
        await click('Recheck', dialog)
        await agree('Confirm order')
        await see(/Order posted\./)
        await close()
        await see(/Confirmed on-chain · Wallet block \d+/)
        await link('orders')
        await see(/5.00%/)
        await link('portfolio')
        await see(/Refresh portfolio/)
        assert.equal(tx.length, 2)
      },
      async atomic() {
        await link('orders')
        await page.getByPlaceholder('Pair, #ID or address').fill('#' + orders[0].id)
        await see('#' + orders[0].id)
        await page.getByLabel('Order side').selectOption({ index: 1 })
        await link('markets')
        await link(market)
        await page.locator('.comparison summary').click()
        for (const id of [97, 421614]) {
          await page.locator('.comparison a[href^="?network=' + id + '#/' + market + '/"]').waitFor()
        }
        await width()
        await page.locator('.comparison summary').click()
        const tab = (name) => click(name, page.locator('.marketTabs'))
        await tab('Rates')
        await tab('Loan history')
        const rows = page.locator('.loanHistory tbody tr')
        await rows.nth(1).waitFor()
        const viewport = page.viewportSize()
        for (const size of [320, 390]) {
          await page.setViewportSize({ width: size, height: 844 })
          await switchTheme()
          await width()
          assert.equal(await rows.count(), 2)
          for (const row of await rows.all()) {
            const fields = row.locator('td')
            assert.equal(await fields.count(), 6)
            assert.ok(
              await fields.evaluateAll((cells) =>
                cells.every((cell) => {
                  const rect = cell.getBoundingClientRect()
                  const scroll = cell.closest('.scroll')
                  return (
                    rect.width > 0 &&
                    rect.height > 0 &&
                    rect.left >= 0 &&
                    rect.right <= innerWidth &&
                    cell.innerText.trim() &&
                    cell.scrollWidth <= cell.clientWidth + 1 &&
                    scroll.scrollWidth <= scroll.clientWidth + 1
                  )
                }),
              ),
            )
          }
          assert.equal(await rows.first().locator('[data-label="Term"]').innerText(), '30d')
          assert.equal(await rows.last().getByText('Unknown', { exact: true }).count(), 3)
        }
        await page.setViewportSize(viewport)
        for (const name of ['Risk', 'Orders', 'Order book']) await tab(name)
        const grouping = page.locator('.aprTrigger')
        await grouping.click()
        await close()
        assert.match(await grouping.innerText(), /0.01%/)
        await grouping.click()
        await click('0.25%', dialog)
        assert.match(await grouping.innerText(), /0.25%/)
        await click('Check recent orders')
        await see(/Checked .*market orders/)
        await click('Borrow', ticket)
        await fill('101', '0.16')
        await click('Review smaller loan', ticket)
        await btn('Confirm loan', dialog).waitFor()
        assert.equal(tx.length, 0)
        await close()
        assert.equal(await ticket.getByPlaceholder('0.00').first().inputValue(), '101')
        await fill('200', '0.16')
        await see(/5.25%/)
        await click('Review separately')
        await btn('Confirm loan').waitFor()
        await close()
        await click('Review all or nothing')
        await dialog.getByLabel('Movement of funds').filter({hasText:'Collateral across the loans'}).waitFor()
        await agree('Confirm all loans')
        await see(/Opened loans #\d+ and #\d+/)
        await verifyParts()
        assert.equal(tx.length, 2)
      },
      async mixed() {
        await mobile()
        await click('Borrow', ticket)
        await fill('200', '0.16')
        await click('About Compare borrowing options',ticket)
        await click('How it works →')
        await width()
        await page.keyboard.press('Escape')
        assert.equal(await ticket.getByPlaceholder('0.00').first().inputValue(),'200')
        assert.equal(tx.length,0)
        await ticket.getByText('Routing · Cost and loan count').click()
        await click('Fewest loans', ticket)
        await width()
        await click('Cost and loan count', ticket)
        await ticket.getByText('Routing · Cost and loan count').click()
        await click('Check instant rate')
        await see(/Weighted APR 5.25%/, dialog)
        await see(new RegExp('Auto-lend · Rule ' + (ruleSlot + 1) + '\\b'), dialog)
        await see(new RegExp('Pro-rata · Order #' + orders[0].id + '\\b'), dialog)
        await width()
        await agree('Borrow now')
        await see(/Loans #.*opened/)
        await verifyParts()
        assert.equal(tx.length, 2)
        await see('Keep separate', dialog)
        await width()
        await click('Group both loans', dialog)
        await see(/Loans grouped/, dialog)
        assert.equal(tx.length, 3)
      },
      async shortfall() {
        await mobile()
        // The first portfolio read can hydrate many positions on a cold archive fork.
        // Wait for the exact loan before starting the normal interaction timeout.
        const automate = btn('Automate', loanRow())
        await automate.waitFor({ timeout: 600000 })
        await automate.click()
        await see(/Shared target/, dialog)
        await see(/No recent top-up scan verified|skipped in the current preview/, dialog)
        await click('Prepare collateral funding', dialog)
        const amount = dialog.locator('input[inputmode=decimal]')
        assert.ok(Number(await amount.inputValue()) > 0)
        await width()
        await click('Review funding', dialog)
        await see(/collateral reserve/, dialog)
        assert.equal(tx.length, 0)
        await click('Confirm in wallet', dialog)
        await see(/Transaction confirmed/)
        await see(/Covers estimate/, dialog)
        assert.equal(tx.length, 2)
      },
      async instant() {
        await mobile()
        await click('Borrow', ticket)
        await click('Set rate', ticket)
        await fill('100', '0.08')
        await ticket.locator('.draftRisk').getByText(/Opening cap/).waitFor({timeout:20000})
        await click('Review request')
        await btn('Confirm order').waitFor()
        await close()
        await click('Find matches', ticket)
        await fill('100', '0.08', '5')
        await click('Check instant rate')
        await see(/No full instant quote/)
        await close()
        await fill('100', '0.08')
        await click('Check instant rate')
        await see('5.50%', dialog)
        await see(new RegExp('Auto-lend · Rule ' + (ruleSlot + 1) + '\\b'), dialog)
        await width()
        await agree('Borrow now')
        await see(/Loan #\d+ opened at/)
        assert.equal(tx.length, 2)
        await width()
      },
    }

    const market = 'markets/' + pair.id
    const connect = async () => {
      const prompts = requests
      const writes = walletWrites
      const header = await page.locator('header button.primary').elementHandle()
      await click('Connect wallet', page.locator('header'))
      const choice = page.getByText(/^Browser Wallet/)
      await choice.waitFor({ timeout: 10000 })
      assert.equal(requests, prompts, 'Opening the menu must not request wallet access')
      assert.equal(walletWrites, writes, 'Opening the menu must not sign or send')
      assert.ok(await header.evaluate(el => el.isConnected), 'Loading the menu must preserve the active page')
      await header.dispose()
      await choice.click({ timeout: 10000 })
      await page.locator('header button.primary').filter({ hasText: /0x/ }).waitFor({ timeout: 15000 })
    }
    const checkIcons = async () => {
      const centers = await page.locator('header .icon svg').evaluateAll((icons) =>
        icons.map((icon) => {
          const rect = icon.getBoundingClientRect()
          return rect.top + rect.height / 2
        }),
      )
      assert.equal(centers.length, 2)
      assert.ok(Math.max(...centers) - Math.min(...centers) < 1, 'Header icons must share a center line')
    }
    const mobile = async () => {
      await page.setViewportSize({ width: 390, height: 844 })
      await width()
    }
    try {
      await page.goto(
        origin +
          '/#/' +
          (stage === 'welcome'
            ? 'markets'
            : ['freshTerms','freshFunding','freshJoint','freshInstant','freshBorrow','freshLend','post', 'request', 'createRule', 'datedRule', 'atomic', 'rules', 'instant', 'mixed', 'returns'].includes(stage)
              ? market
              : 'portfolio'),
      )
      if (stage === 'welcome') {
        await see('Market data could not refresh.')
        offline = false
        await click('Retry Base Sepolia')
        await page.locator('.networkFailure').filter({hasText:'Base Sepolia'}).waitFor({state:'detached'})
        await page.getByRole('link',{name:'Home',exact:true}).click()
        await see('What would you like to do?')
        await click('Settings')
        await page.locator('.locale summary').click()
        await page.locator('.locale button[lang=ar]').click()
        await page.waitForFunction(()=>document.dir==='rtl')
        assert.ok(await page.evaluate(()=>document.cookie.includes('vaipakam_lang=ar')))
        await page.locator('.locale summary').click()
        await page.locator('.locale button[lang=en]').click()
        await page.waitForFunction(() => document.documentElement.lang === 'en' && document.dir === 'ltr')
        await close()
        await page.locator('.quickFoot a[href="#/markets/rent"]').click()
        await page.locator('a[href="#/markets/rent/new"]').click()
        const rental = page.locator('.rentEditor')
        const token = rental.getByRole('textbox', { name: 'Token ID', exact: true })
        const access = btn('Connect to check market access', rental)
        try {
          await token.fill('-1')
          assert.equal(await token.inputValue(), '-1')
          assert.equal(await rental.locator('.access').count(), 0)
          await token.clear()
          await token.pressSequentially('0')
          assert.equal(await token.inputValue(), '0')
          await access.waitFor({ timeout: 15000 })
          assert.ok(await access.isEnabled())
          assert.equal(requests, 0)
          assert.equal(walletWrites, 0)
        } catch (cause) {
          // Only log known form states. Never dump the page, wallet data or URLs.
          console.error('Disconnected rental check', {
            editor: await rental.count(),
            zero: await token.inputValue({ timeout: 500 }).catch(() => null) === '0',
            riskPanel: await rental.locator('.tokenCheck').count(),
            accessButtons: await rental.locator('button.access').count(),
            expectedLabel: await access.count(),
            walletRequested: requests > 0,
            pageErrors: errors.length,
          })
          if (process.env.ALPHA06_SCREENSHOTS)
            await rental.screenshot({path:process.env.ALPHA06_SCREENSHOTS+'/welcome-rental.png',timeout:2000}).catch(() => {})
          throw cause
        }
        await page.locator('header nav a[href="#/markets"]').click()
        await page.locator('a[href="#/markets/nft"]').click()
        await page.getByRole('heading',{name:/NFT collateral/}).first().waitFor()
        await see('Lend against an NFT')
        await page.locator('header nav a[href="#/markets"]').click()
        await click('Choose networks · All networks')
        await dialog.getByLabel('Search networks').fill('Arbitrum')
        assert.equal(await dialog.getByRole('checkbox').count(),2)
        await click('Reset',dialog)
        await dialog.getByLabel('All networks').uncheck()
        assert.ok(await btn('Apply',dialog).isDisabled())
        await dialog.getByRole('checkbox',{name:/Base Sepolia/}).check()
        await click('Apply',dialog)
        await click('Create order')
        await click('Borrow',dialog)
        await dialog.getByText('Set my own rate').click()
        await page.locator('.tokenCheck summary').click()
        await see('Selling may be blocked')
        await see('Transfer and resale risks', page.locator('.tokenCheck'))
        assert.equal(await btn('Set rate',ticket).getAttribute('aria-pressed'),'true')
        await page.locator('header nav a[href="#/markets"]').click()
        await click('All pairs')
        await page.getByPlaceholder('Search markets').fill('mUSDC')
        await click('Watch ' + pair.id+' on Base Sepolia')
        await click('Watchlist')
        const brand = page.getByRole('link', { name: 'Vaipakam markets', exact: true }).locator('img:visible')
        const checkLogo = async (file) => {
          await page.waitForFunction(
            ([img, name]) => img.currentSrc.endsWith('/' + name) && img.complete && img.naturalWidth > 0,
            [await brand.elementHandle(), file],
          )
        }
        await checkLogo('logo-dark.svg')
        await checkIcons()
        for (const width of [851, 1051, 1121, 1201]) {
          await page.setViewportSize({ width, height: 844 })
          assert.ok(
            await page
              .locator('header')
              .evaluate(
                (header) =>
                  header.querySelector('.primary').getBoundingClientRect().bottom <=
                  header.getBoundingClientRect().bottom,
              ),
            'Wallet action wrapped below the header at ' + width,
          )
        }
        await switchTheme()
        await checkLogo('logo-light.svg')
        await mobile()
        await checkLogo('logo-light.svg')
        // A wider wallet label can consume the wordmark space at the same viewport.
        const wallet = page.locator('header button.primary')
        await wallet.evaluate((button) => {
          button.style.minWidth = '200px'
        })
        await checkLogo('mark.svg')
        await wallet.evaluate((button) => {
          button.style.removeProperty('min-width')
        })
        await checkLogo('logo-light.svg')
        await page.setViewportSize({ width: 320, height: 844 })
        await checkLogo('mark.svg')
        await switchTheme()
        await checkLogo('icon-dark.svg')
        await checkIcons()
        await mobile()
        await switchTheme()
        await click('Settings');await click('How it works')
        await click('About How Vaipakam works',dialog)
        await page.keyboard.press('Escape')
        await page.getByRole('dialog',{name:'How it works',exact:true}).waitFor()
        assert.equal(await dialog.count(),1)
        await close()
        await link(market)
        await ticket.waitFor()
        await width()
        await page.evaluate(() => {
          window.stallPairing = true
        })
        await click('Connect wallet', page.locator('header'))
        await page.getByText(/^Browser Wallet/).click()
        await page.waitForFunction(() => window.waitingForWallet)
        await page.keyboard.press('Escape')
        await click('Cancel and reload')
        await page.waitForFunction(() => !window.stallPairing)
        assert.equal(tx.length, 0)
        await connect()
        await click('Browse for now')
        await click('Review risks and terms')
        const sign = btn('Sign and accept in wallet')
        assert.ok(await sign.isDisabled())
        await dialog.getByRole('checkbox').last().check()
        await sign.click()
        await see(/Terms accepted for/)
        await page.locator('header button.primary').click()
        const disconnect = page.getByText('Disconnect', { exact: true })
        await disconnect.waitFor({ timeout: 10000 })
        await page.evaluate(() => window.ethereum.emit('accountsChanged', []))
        await disconnect.waitFor({ state: 'hidden', timeout: 3000 })
        await btn('Connect wallet', page.locator('header')).waitFor({ timeout: 3000 })
        await connect()
        await link('portfolio')
        await see(/Refresh portfolio/)
        assert.equal(await dialog.count(), 0)
        const choice = () => page.evaluate(() => sessionStorage.getItem('alpha06.selectedWallet'))
        const initial = await choice()
        assert.ok(initial)
        const prompts = requests
        await page.reload()
        await see(/Refresh portfolio/)
        assert.equal(await choice(), initial, 'Reload must keep the selected wallet')
        assert.equal(requests, prompts, 'Restoring a wallet must not request access again')
        assert.equal(await dialog.count(), 0)
        await page.evaluate(() => {
          const key = 'alpha06.selectedWallet'
          const [id] = JSON.parse(sessionStorage.getItem(key))
          sessionStorage.setItem(key, JSON.stringify([id, '0x' + '1'.repeat(40)]))
        })
        await page.reload()
        await page.waitForFunction(() => !sessionStorage.getItem('alpha06.selectedWallet'))
        await btn('Connect wallet', page.locator('header')).waitFor()
        assert.equal(requests, prompts, 'An account mismatch must leave the picker idle')
        await connect()
        const beforeDisconnect = requests
        await page.evaluate(() => window.ethereum.emit('chainChanged', '0x1'))
        await btn('Wallet network options', page.locator('header')).click({ timeout: 3000 })
        await btn('Switch to Base Sepolia', dialog).waitFor()
        await click('Disconnect')
        await btn('Connect wallet', page.locator('header')).waitFor()
        await page.reload()
        await btn('Connect wallet', page.locator('header')).waitFor()
        assert.equal(await page.evaluate(() => sessionStorage.getItem('alpha06.selectedWallet')), null)
        assert.equal(requests, beforeDisconnect)
        assert.equal(tx.length, 1)
      } else {
        if (stage === 'atomic') {
          await link('orders')
          await page.getByPlaceholder('Pair, #ID or address').fill('#' + orders[0].id)
          await click('Borrow')
          await page.getByText(/^Browser Wallet/).click()
          await see('Take order #' + orders[0].id, dialog)
          await btn('Confirm loan', dialog).waitFor()
          assert.equal(tx.length, 0)
          await close()
        } else await connect()
        assert.ok(Object.hasOwn(scenarios, stage), 'Missing browser scenario')
        if (theme) assert.equal(await page.locator('.app.light').count(), theme === 'light' ? 1 : 0)
        await scenarios[stage]()
      }
      for (const hash of tx) assert.equal((await request('eth_getTransactionReceipt', [hash])).status, '0x1')
      assert.deepEqual(errors, [])
      console.log('Browser passed', stage, tx.length)
    } catch (cause) {
      if(viewport) console.error((await page.locator('body').innerText()).slice(-1400))
      throw new Error('Browser journey failed: ' + stage, { cause })
    }
  } finally {
    await browser.close()
  }
}
