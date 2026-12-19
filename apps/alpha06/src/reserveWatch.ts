export function watchKey(account: string, diamond: string, group: bigint) {
  return 'alpha06:84532:reserve:' + [diamond.toLowerCase(), account.toLowerCase(), group].join(':')
}
export function watchThreshold(key: string) {
  try {
    const raw = localStorage.getItem(key)
    return raw && /^[1-9]\d{0,77}$/.test(raw) ? BigInt(raw) : 0n
  } catch {
    return 0n
  }
}
