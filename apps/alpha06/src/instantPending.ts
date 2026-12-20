import {networkId} from './chains.ts'
import type { Address, Hex } from 'viem'

type Pending = { hash: Hex; nonce: number }
const memory = new Map<string, Pending>()
export function submission(account: Address, diamond: Address) {
  const key = ('instant:' + networkId + ':' + diamond + ':' + account).toLowerCase()
  function read(): Pending | undefined {
    try {
      const value = JSON.parse(localStorage.getItem(key) || 'null')
      if (value && /^0x[a-f0-9]{64}$/i.test(value.hash) && Number.isSafeInteger(value.nonce) && value.nonce >= 0)
        return value
    } catch {
      /* Storage unavailable */
    }
    return memory.get(key)
  }
  function save(value: Pending) {
    try {
      localStorage.setItem(key, JSON.stringify(value))
      memory.delete(key)
    } catch {
      memory.set(key, value)
    }
  }
  function clear(hash: Hex) {
    if (read()?.hash !== hash) return
    memory.delete(key)
    try {
      localStorage.removeItem(key)
    } catch {
      /* Storage unavailable */
    }
  }
  function assertClear() {
    if (read()) throw Error('Check the previous instant transaction before borrowing again.')
  }
  return { read, save, clear, assertClear }
}
