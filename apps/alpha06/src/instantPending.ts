import {networkId} from './chains.ts'
import { isAddressEqual, type Address, type Hex, type TransactionReceipt } from 'viem'

type Pending = { hash: Hex; nonce: number }
export function matchesInstantReceipt(
  receipt: Pick<TransactionReceipt, 'transactionHash' | 'from' | 'to' | 'status'>,
  hash: Hex, account: Address, diamond: Address,
) {
  return receipt.transactionHash === hash &&
    (receipt.status === 'success' || receipt.status === 'reverted') &&
    !!receipt.to && isAddressEqual(receipt.to, diamond) && isAddressEqual(receipt.from, account)
}

const memory = new Map<string, Pending>()
const listeners = new Set<() => void>()
export function observeInstant(listener: () => void) {
  listeners.add(listener)
  if (typeof window !== 'undefined') window.addEventListener('storage', listener)
  return () => {
    listeners.delete(listener)
    if (typeof window !== 'undefined') window.removeEventListener('storage', listener)
  }
}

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
    listeners.forEach(notify => notify())
  }
  function clear(hash: Hex) {
    if (read()?.hash !== hash) return
    memory.delete(key)
    try {
      localStorage.removeItem(key)
    } catch {
      /* Storage unavailable */
    }
    listeners.forEach(notify => notify())
  }
  function assertClear() {
    if (read()) throw Error('Check the previous instant transaction before borrowing again.')
  }
  return { read, save, clear, assertClear }
}
