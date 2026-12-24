import { liquidationText, repaymentText, tokenNoticeText } from './repaymentCopy.ts'
import type { Stamp } from './openingStamp.ts'
import { advancedText } from './advancedText.ts'
import { transactionLabel } from './transactionText.ts'
import { createContext, useContext } from 'react'
import { translate, type Language } from './language.ts'

export const DisplayLanguage = createContext<Language>('en')
export function useDisplayText() {
  const language = useContext(DisplayLanguage)
  return (key: string) => translate(language, key)
}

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
