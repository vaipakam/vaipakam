export function marketMatches(q: string, fields: string[]) {
  const haystack = fields.join(' ').toLowerCase()
  return q.toLowerCase().split(/[\s/]+/).every(term => haystack.includes(term))
}

type Key = 'watch' | 'alpha06:opened' | 'alpha06:sort'
function storage(key: Key) {
  return key === 'alpha06:opened' ? sessionStorage : localStorage
}
export function readMarketPreference(key: Key) {
  try {
    return storage(key).getItem(key)?.split(',').filter(Boolean) ?? []
  } catch {
    return []
  }
}
export function persistMarketPreference(key: Key, values: string[]) {
  try {
    storage(key).setItem(key, values.join(','))
    return true
  } catch {
    return false
  }
}
export function recordMarket(key: string) {
  const previous = readMarketPreference('alpha06:opened')
  persistMarketPreference('alpha06:opened', [key, ...previous.filter(k => k !== key)].slice(0, 10))
}

export function assetMatch(pair: {coin:string; pledge:string}, loan:string, pledge:string) {
  return (!loan || loan === pair.coin) && (!pledge || pledge === pair.pledge)
}
