import { preferenceLabels } from '../src/preferenceLabels.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync, readdirSync } from 'node:fs'
import { topics, topicIds, searchTopics } from '../src/help/topics.ts'
import { personalEvents, reinvestments } from '../src/activity.ts'
import { assets } from '../src/model.ts'
import { observation } from '../src/keeperScans.ts'

const files = readdirSync('src').filter(x => x.endsWith('.tsx')).map(x => readFileSync('src/'+x,'utf8')).join('\n')
test('all help paths resolve, support search and have contextual entry points', () => {
  assert.equal(new Set(topicIds.map(id=>topics[id][0])).size, topicIds.length)
  for (const id of topicIds) {
    assert.match(id,/^[a-z]+\/[a-z-]+$/)
    assert.ok(files.includes(id),id)
    assert.ok(searchTopics(topics[id][0]).includes(id))
    assert.ok(topics[id].every(s=>s.length>0))
  }
  assert.deepEqual(searchTopics('  ReInvestment NETWORK '),['lending/auto-lend','lending/reinvestment'])
  assert.deepEqual(searchTopics('zzz-missing-topic'),[])
  for(const [,id] of files.matchAll(/<Help topic="([^"]+)"/g)) assert.ok(Object.hasOwn(topics,id))
})
test('objective comparison labels and plain-language vault actions',()=>{
  assert.doesNotMatch(files+JSON.stringify(topics),/\b(best match|best overall|best rate|best lend APR|best borrow APR|recommended action|risk-free|passive income|escrow|deposit to vault|guaranteed|pooled|lending pool|P2P|trustless|auto-staking)\b/i)
})
test('reinvestment identifies the owner, token, loan and unique event across loaded pages',()=>{
  const wallet='0xabc'
  const event = {loanId:10,offerId:null,txHash:'0x'+'a'.repeat(64),blockAt:123,chainId:84532,logIndex:1,
    kind:'HeldRecommittedToIntent',args:{owner:wallet,amount:String(30n*10n**18n)}}
  const held = personalEvents({chainId:84532,wallet,events:[event],nextBefore:null,walletComplete:true},wallet)
  assert.equal(reinvestments(held,wallet)[0].amount,undefined)
  const other = personalEvents({chainId:84532,wallet,events:[
    {...event,kind:'IntentMatched',logIndex:2,args:{lender:wallet,lendingAsset:assets.mUSDC}},
    {...event,kind:'IntentLoanRolled',logIndex:3,args:{owner:wallet,lendingAsset:assets.mUSDC,rolledAmount:String(90n*10n**18n)}}
  ],nextBefore:null,walletComplete:true},wallet)
  assert.deepEqual(reinvestments([...held,...held,...other],wallet).map(e=>e.amount),['30 mUSDC','90 mUSDC'])
  assert.deepEqual(reinvestments([...held,...other],'0xdef'),[])
})
test('only named, fresh, network-specific reasons are displayed',()=>{
  const read=(reason:string,now=101)=>observation({chainId:84532,steps:[{diamond:'0xabc',observedAt:100,pass:'matcher',step:'roll',running:false,armed:false,reason}]},'0xabc','roll',now)
  assert.equal(read('internal details')?.reason,undefined)
  assert.equal(read('GAS_TOKEN_UNCONFIGURED',1001),undefined)
  assert.match(read('GAS_TOKEN_UNCONFIGURED')!.reason!,/not configured/)
})

import { openingEvents } from '../src/openings.ts'
import { createRequire } from 'node:module'
import { toEventSelector } from 'viem'
test('receipt loan terms match both exported opening events',()=>{
  const abi = createRequire(import.meta.url)('@vaipakam/contracts/abis/_shared.json')
  for(const e of openingEvents) {
    const ref = abi.find((a: {name:string})=>a.name===e.name)
    assert.equal(toEventSelector(e),toEventSelector(ref))
    assert.deepEqual(e.inputs.map(i=>!!i.indexed), ref.inputs.map((i:{indexed:boolean})=>!!i.indexed))
  }
})
test('lender guidance explains the overlap without inferring a payout',()=>{
  for(const id of ['lending/records','portfolio/interest'] as const) assert.match(topics[id][1],/include interest already held/)
  assert.doesNotMatch(files,/Current accrual excludes past payments|Unpaid interest before fees/)
})

import { related, results, sections, terms } from '../src/help/navigation.ts'
test('guide sections cover all links and search includes glossary aliases', () => {
  for (const id of topicIds) {
    assert.ok(sections[id.split('/')[0]])
    assert.ok(!related(id).includes(id))
    for (const key of related(id)) assert.ok(topics[key])
  }
  assert.ok(results('pay back').includes('borrowing/repayment'))
  assert.deepEqual(terms('missing-abc'), [])
  assert.equal(results('').length, topicIds.length)
})

import { transactionLabel } from '../src/transactionText.ts'
import { article, timingRows } from '../src/help/navigation.ts'
import { marketLabels } from '../src/help/marketText.ts'
import { languages } from '../src/language.ts'
import { guideCopy, loadGuide } from '../src/help/catalogue.ts'

test('all guide articles and definitions are locally searchable, including English aliases', async () => {
  for (const language of languages) {
    await loadGuide(language)
    const copy = guideCopy(language)
    if (language !== 'en') {
      assert.ok(copy)
      assert.equal(Object.keys(copy.articles).length, 57)
      assert.equal(Object.keys(copy.sections).length, 9)
      assert.ok(copy.empty && copy.unavailable)
    }
    for (const id of topicIds) {
      const a = article(id, language)
      assert.equal(a.language, language, id)
      assert.ok(a.title.trim() && (id === 'borrowing/timing' || a.brief.trim()) && a.detail.trim())
      assert.ok(results(a.title,language).includes(id))
      if (language !== 'en' && copy && id in copy.articles) {
        assert.notEqual(a.brief, topics[id][1])
        assert.notEqual(a.detail, topics[id][2])
      }
    }
    const entries = terms('',language)
    assert.equal(entries.length,9)
    for (const [id, name, meaning] of entries) {
      assert.ok(name.trim() && meaning.trim())
      assert.ok(results(meaning,language).includes(id))
    }
    assert.ok(results('pay back',language).includes('borrowing/repayment'))
    assert.deepEqual(terms('missing-abc',language),[])
    assert.ok(article('settings/channels', language).detail.includes('@VaipakamBot'))
    assert.ok(article('settings/channels', language).detail.includes(
      preferenceLabels['Anyone who sees your personal phrase or optional marker in a private chat can copy them. Neither proves who sent the message.'][language]))
  }
})

test('repayment and funding have distinct searchable explanations in every display language', async () => {
  for (const language of languages) {
    await loadGuide(language)
    for (const label of Object.values(marketLabels)) assert.ok(label[language].trim())
    const rows = timingRows(language)
    assert.deepEqual(rows.map(([name]) => name), ['Due date','Funding closes'].map(name => transactionLabel(language,name)))
    assert.equal(new Set(rows.map(([name]) => name)).size, 2)
    assert.equal(new Set(rows.map(([,detail]) => detail)).size, 2)
    for (const [name] of rows) assert.ok(results(name,language).includes('borrowing/timing'))
    for (const id of ['markets/ltv','markets/search-term','markets/date-sources','markets/request-terms','lending/loan-term','borrowing/timing'] as const) {
      const topic = article(id,language)
      assert.equal(topic.language,language)
      assert.ok(results(topic.title,language).includes(id))
    }
    assert.notEqual(article('markets/request-terms',language).brief, article('markets/date-sources',language).brief)
    assert.equal(article('portfolio/vault',language).language,language)
  }
  assert.match(article('borrowing/timing','en').detail,/3 June gives five/)
  assert.match(article('borrowing/timing','en').detail,/1 June gives seven days/)
  assert.deepEqual(results('not-a-real-topic','ar'),[])
})

test('partial fill explanations distinguish lending, borrowing, and a single full fill', () => {
  for (const language of languages) {
    const topic = article('markets/terms', language)
    assert.equal(topic.language, language)
    assert.ok(results(topic.title, language).includes('markets/terms'))
    assert.notEqual(marketLabels.partBorrow[language], marketLabels.partLend[language])
    assert.notEqual(marketLabels.entire[language], marketLabels.invalidMin[language])
    if (language !== 'en') {
      for (const row of [marketLabels.earlier, marketLabels.invalidCutoff, marketLabels.unknownSplit,
        marketLabels.splitDetail, marketLabels.partBorrow, marketLabels.partLend]) {
        assert.notEqual(row[language], row.en)
      }
    }
  }
  assert.match(article('markets/terms', 'en').detail, /fund just the minimum and close a request/)
})

test('service availability and private chat status are distinct signature boundaries', async () => {
  await loadGuide('es')
  const detail = article('settings/channels', 'es').detail
  assert.match(detail, /disponibilidad, sin firma/)
  assert.match(detail, /estado del vínculo con el chat sí requiere una firma de la billetera/)
  assert.match(article('settings/channels','en').detail,/Check status .*requires a wallet signature/)
})

import { matchText, preferenceNotes } from '../src/matchText.ts'
import { tripleLimit } from '../src/routing.ts'

test('borrowing help separates single offers from routes and uses the actual options and search bound',async()=>{
  for (const language of languages) {
    await loadGuide(language)
    const {brief, detail}=article('borrowing/routes',language)
    const msg=matchText(language)
    assert.ok(detail.includes(msg('compare')))
    assert.ok(detail.includes(msg('searchLimit')+' · '+tripleLimit))
    for(const option of ['cost','balanced','fewest'] as const) {
      assert.ok(detail.includes(msg(option)+' · '+msg(preferenceNotes[option])))
      assert.ok(results(msg(option),language).includes('borrowing/routes'))
    }
    if(language==='en')assert.match(brief,/one to three loans.*falls short/)
    else assert.notEqual(brief,topics['borrowing/routes'][1])
  }
})

import { vaultCoverage, vaultCoverageHelp } from '../src/ruleCopy.ts'
test('Auto-lend help explains conditional coverage without asserting a wallet balance', async () => {
  for (const language of languages) {
    await loadGuide(language)
    const {detail} = article('lending/auto-lend', language)
    assert.ok(detail.includes(vaultCoverageHelp(language)))
    assert.ok(!detail.includes(vaultCoverage(language)))
    if (language !== 'en') assert.notEqual(vaultCoverageHelp(language), vaultCoverageHelp('en'))
  }
  assert.match(vaultCoverageHelp('en'), /^If spendable vault funds/)
})
