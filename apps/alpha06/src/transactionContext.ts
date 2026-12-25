// Loaded with the transaction panels. General display hooks also serve the landing page.
import { useContext } from 'react'
import { DisplayLanguage } from './displayContext.ts'
import { translate } from './language.ts'
import { liquidationText, repaymentText, tokenNoticeText } from './repaymentCopy.ts'
import type { Stamp } from './openingStamp.ts'
import { advancedText } from './advancedText.ts'
import { transactionLabel } from './transactionText.ts'

export function useTransactionText() {
  const language = useContext(DisplayLanguage)
  return (text: string, amounts?: {amount: string; due?: string}) =>
    text === 'Borrow' ? translate(language, text) : transactionLabel(language, text, amounts)
}

export function useAdvancedText() {
  return advancedText(useContext(DisplayLanguage))
}

export function useLiquidationText() {
  const language=useContext(DisplayLanguage)
  return (stamp: Stamp) => liquidationText(stamp,language)
}

export function useTokenNotice() {
  const language=useContext(DisplayLanguage)
  return (text:string,heading=true) => (heading ? repaymentText(language)('Token risks')+' · ' : '')+tokenNoticeText(text,language)
}
