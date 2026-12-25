import { createContext, useContext } from 'react'
import { translate, type Language } from './language.ts'

export const DisplayLanguage = createContext<Language>('en')
export function useDisplayText() {
  const language = useContext(DisplayLanguage)
  return (key: string) => translate(language, key)
}
