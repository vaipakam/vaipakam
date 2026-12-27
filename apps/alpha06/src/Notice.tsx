import { createContext, useContext } from 'react'
import type { Language } from './language.ts'
import { conditional } from './conditional.ts'

export const NoticeLanguage=createContext<Language>('en')
export function Notice({text}:{text:string}){
  const language=useContext(NoticeLanguage)
  const value=conditional(language,text)
  return value===text ? text : <span lang={language} dir="auto">{value}</span>
}
