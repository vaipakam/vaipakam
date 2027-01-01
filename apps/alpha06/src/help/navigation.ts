import { ruleReuse, vaultCoverageHelp } from '../ruleCopy.ts'
import { matchText } from '../matchText.ts'
import { fundingWords } from '../fundingWords.ts'
import { preferenceLabels } from '../preferenceLabels.ts'
import { guideCopy } from './catalogue.ts'
import { marketText } from './marketText.ts'
import { translate, type Language } from '../language.ts'
import { timingLabels } from '../timingLabels.ts'
import { topics, searchTopics, topicIds, type Topic } from './topics.ts'

export const sections = {
  start:'Getting started', markets:'Markets', borrowing:'Borrowing', lending:'Lending',
  portfolio:'Portfolio and vault', automation:'Automation', settings:'Settings and alerts',
  private:'Private offers', nfts:'NFTs and rentals',
}
export const glossary = [
  ['markets/interest','APR','The fixed annual rate used to calculate interest.','annual percentage rate'],
  ['markets/ltv','LTV','The loan amount as a percentage of the collateral value.','loan to value'],
  ['portfolio/vault','Vault','Your account on a network where available and reserved assets are recorded.','balance'],
  ['portfolio/deadlines','Maturity','The time when payment is due.','due date deadline'],
  ['borrowing/repayment','Repayment','A payment towards an outstanding loan.','pay back payoff'],
  ['portfolio/claims','Claim','The step that makes eligible proceeds available in the position holder’s vault.','claimable proceeds'],
  ['automation/reserves','Reserve','Funds set aside for a borrowing.','reserved funds'],
  ['private/lists','Wallet list','Signed addresses and suggested nicknames for choosing a recipient.','address book contacts'],
  ['settings/channels','Notifications','Optional alerts for supported events.','telegram messages'],
] as const satisfies readonly [Topic,string,string,string][]
export function terms(query: string, language: Language = 'en') {
  const words = query.toLowerCase().trim().split(/\s+/)
  const copy = guideCopy(language)
  return glossary.flatMap(([id, name, meaning, aliases]) => {
    const localized = copy?.glossary[id] ?? [name, meaning]
    const text = [name, meaning, aliases, ...localized].join(' ').toLowerCase()
    return words.every(w => text.includes(w)) ? [[id, ...localized] as const] : []
  })
}
export function timingRows(language: Language) {
  const t = marketText(language)
  const label = (name: keyof typeof timingLabels) => language === 'en' ? name : timingLabels[name][language]
  return [[label('Due date'), t('by')], [label('Funding closes'), t('on')]]
}

export function article(id: Topic, language: Language) {
  const t = marketText(language)
  const local = (title: string, brief: string, detail: string) => ({ title, brief, detail, language })
  switch (id) {
    case 'nfts/collateral':
    case 'nfts/renting': {
      const [title, brief, detail] = guideCopy(language)?.articles[id] ?? topics[id]
      return local(title, brief, detail + '\n' + t('protectedOrder'))
    }
    case 'markets/interest':
    case 'settings/channels': {
      const translated = guideCopy(language)?.articles[id]
      const [title, brief, detail] = translated ?? topics[id]
      const lang = translated ? language : 'en'
      const caution = id === 'markets/interest' ? marketText(lang)('midpoint') : preferenceLabels['Anyone who sees your personal phrase or optional marker in a private chat can copy them. Neither proves who sent the message.'][lang]
      return { title, brief, detail: detail + '\n' + caution, language: lang }
    }
    case 'borrowing/timing': return local(t('timing'), '', t('worked'))
    case 'markets/request-terms': return local(t('requests'), t('demand'), t('compare')+' '+t('matched'))
    case 'markets/date-sources': return local(t('funding'), t('supply'), language === 'en'
      ? topics[id][2] : [t('compare'),t('separate'),t('wallet')].join(' '))
    case 'markets/order-term': return local(t('loanTerm'), t('exactFilter'), t('direct')+' '+t('by'))
    case 'markets/ltv': return local(translate(language, 'Loan to value'),
      translate(language, 'LTV compares the loan value with the collateral value at the quoted block. Prices can change before funding.'),
      (language === 'en' ? topics[id][2] : [
        translate(language, 'One amount stays fixed while LTV or health adjusts the other. The marker shows the opening cap. Amber is the last 10 percentage points through the cap. Red means above it.'),
        translate(language, 'Colors only show distance from the cap. At 0% there is no loan. Rounding or the minimum order can raise the first step. Matches may differ from search limits. Auto-lend has its own LTV limit. Health on an active loan includes outstanding debt.'),
      ].join(' ')) + '\n' + t('draftRounding') + ' ' + t('tradeoff') + ' ' + t('autoPledge'))
    case 'borrowing/weighted':
    case 'lending/instant': {
      const translated = guideCopy(language)?.articles[id]
      const [title, brief, detail] = translated ?? topics[id]
      const lang = translated ? language : 'en'
      return { title, brief, detail: detail + '\n' + matchText(lang)('joint') + ' ' + matchText(lang)('routeScope') + '\n' + matchText(lang)('receiptHold'), language: lang }
    }
    case 'markets/terms': return local(t('fills'), t('splitBrief'), t('splitDetail') + '\n' + t('smallerHelp') + ' ' + t('firstReason') + ' ' + t('limits') + '\n' + matchText(language)('smallParts') + '. ' + matchText(language)('closes') + ' ' + matchText(language)('feeRatio'))
    case 'markets/search-term': return local(t('search'), t('filter'), t('filterDetail'))
    case 'lending/loan-term': return local(t('loan'), t('demand'), t('onceWindow')+' '+t('direct'))
    case 'lending/reinvestment': {
      const [title,brief,detail] = guideCopy(language)?.articles[id] ?? topics[id]
      return local(title, brief, detail+' '+fundingWords[language][7]+' '+fundingWords[language][8])
    }
    case 'lending/auto-lend': {
      const [title,brief,detail] = guideCopy(language)?.articles[id] ?? topics[id]
      return {title,brief,detail:t('sharedNote')+' '+t('fundingLimits')+' '+t('ruleWindow')+' '+detail+' '+fundingWords[language][1]+' '+ruleReuse(language)+' '+vaultCoverageHelp(language),language:guideCopy(language)?.articles[id] ? language : 'en' as const}
    }
    default: {
      const translated = guideCopy(language)?.articles[id]
      if (translated) return local(...translated)
      const [title,brief,detail] = topics[id]
      return {title,brief,detail,language:'en' as const}
    }
  }
}

export function results(query: string, language: Language = 'en') {
  const words = query.toLowerCase().trim().split(/\s+/)
  const local = topicIds.filter(id => {
    const { title, brief, detail } = article(id, language)
    const text = [title,brief,detail,...(id === 'borrowing/timing' ? timingRows(language).flat() : [])].join(' ').toLowerCase()
    return words.every(word=>text.includes(word))
  })
  return [...new Set([...searchTopics(query), ...terms(query,language).map(([id])=>id), ...local])]
}
export function related(current: Topic) {
  return topicIds.filter(id=>id!==current && id.split('/')[0]===current.split('/')[0]).slice(0,3)
}
