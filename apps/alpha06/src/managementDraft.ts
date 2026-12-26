import { createContext, useContext, useState } from 'react'

// Only non-authorizing edits live for the lifetime of one Manage dialog.
// Never restore consent, buyer selection, quotes, calldata or a signature.
export const DraftFields = createContext<Map<string, string> | null>(null)
export function useField(name: string, initial = '') {
  const cache = useContext(DraftFields)
  const [value, set] = useState(() => cache?.get(name) ?? initial)
  return [
    value,
    (next: string) => {
      cache?.set(name, next)
      set(next)
    },
  ] as const
}
