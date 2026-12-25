import { useContext, useSyncExternalStore } from 'react'
import { DisplayLanguage } from '../displayContext.ts'
import { guideCopy, loadGuide } from './catalogue.ts'

// Keep the app and any open draft usable even if a language chunk fails.
// A late response populates only its own locale, never the current selection.
const listeners = new Set<() => void>()
function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
export function prepareGuide(language: Parameters<typeof loadGuide>[0]) {
  void loadGuide(language).then(() => listeners.forEach(update => update()), () => {
    // Keep the English source and its language tag when offline.
  })
}
export function useGuide() {
  const language = useContext(DisplayLanguage)
  const copy = useSyncExternalStore(subscribe, () => guideCopy(language))
  return { language, copy }
}
