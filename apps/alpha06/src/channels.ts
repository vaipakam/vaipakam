export const agent = 'https://agent.vaipakam.com'
const testnets = [84532, 421614, 97]
export function configured(flag: unknown, origin: unknown, id: number) {
  return flag === 'true' && origin === agent && testnets.includes(id)
}

export const paths = {
  status: '/telegram/status',
  link: '/link/telegram',
  unlink: '/unlink/telegram',
  test: '/telegram/test',
  set: '/telegram/phrase',
  clear: '/telegram/phrase/clear',
}
export type Action = keyof typeof paths

/** #4888 — the marker id a select value names: one of `ids` (the shared
 *  list), else 0, no marker. A value off the list never reaches the signed
 *  fingerprint or the request. */
export function markerChoice(value: string, ids: readonly number[]): number {
  if (!/^[1-9][0-9]{0,4}$/.test(value)) return 0
  const id = Number(value)
  return ids.includes(id) ? id : 0
}
const date = (seconds: unknown) =>
  typeof seconds === 'number' && Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 8640000000000
    ? new Date(seconds * 1000).toLocaleString()
    : 'time unknown'

export function answer(action: Action, id: number, result: Record<string, unknown>): { text: string; link?: string } {
  if (result.ok !== true) throw Error()
  if (action === 'link') {
    // The agent can return an explicit null URL with a one-time Telegram code.
    // Pin the alert bot. Never redirect a code to an alternative destination.
    const { code, bot_url } = result
    if (!testnets.includes(id) || typeof code !== 'string' || !/^[A-HJ-NP-Z2-9]{24}$/.test(code))
      return { text: 'Telegram setup unavailable. The alert service did not provide a valid code.' }
    const link = 'https://t.me/VaipakamBot?start=' + code
    if (bot_url !== null && (typeof bot_url !== 'string' ||
      !/^https:\/\/t\.me\/VaipakamBot\?start=[A-HJ-NP-Z2-9]{24}$/i.test(bot_url) ||
      bot_url.split('=')[1] !== code)) throw Error()
    return {
      text: 'Link pending. Start @VaipakamBot in your private chat within 10 minutes. Keep this link private. Check status after starting.',
      link,
    }
  }
  if (action === 'status') {
    if (result.chain_id !== id || typeof result.linked !== 'boolean') throw Error()
    let text = result.linked ? 'Linked · ' + date(result.linked_at) : 'No linked chat on this network.'
    if (result.pending != null) {
      const pending = result.pending as Record<string, unknown>
      if (!result.linked || !['unlink', 'replace'].includes(String(pending.kind))) throw Error()
      text +=
        ' · Pending ' + (pending.kind === 'unlink' ? 'removal' : 'replacement') + ' · ' + date(pending.effective_at)
    }
    return { text }
  }
  if (action === 'test') return { text: 'Test accepted by the alert service. Receipt is unconfirmed.' }
  if (action === 'unlink') {
    const pending = result.pending ?? []
    if (!Array.isArray(pending)) throw Error()
    return {
      text:
        'Removal accepted · ' +
        (result.scope === 'wallet' ? 'all networks' : result.scope === 'chain' ? 'this network' : 'scope unknown') +
        pending
          .map((p) => ' · Still linked on network ' + Number(p.chain_id) + ' until ' + date(p.effective_at))
          .join(''),
    }
  }
  return {
    text:
      'Phrase ' +
      (action === 'set' ? 'set' : 'cleared') +
      ' · ' +
      (result.scope === 'all' ? 'all networks' : result.scope === 'network' ? 'this network' : 'scope unknown'),
  }
}

const labels = new Map([
  ['grace_entered', 'Grace period started'],
  ['grace_ended', 'Grace period ended'],
  ['loan_ended', 'Loan ended'],
  ['offer_terms', 'Offer terms recorded'],
  ['slot_terms', 'Auto-lend terms recorded'],
  ['loan_matched', 'Loan opened'],
  ['loan_repaid', 'Loan repaid'],
  ['partial_repay', 'Partial repayment'],
  ['loan_defaulted', 'Loan default recorded'],
  ['internal_matched', 'Loan closed by matching'],
  ['hf_warn', 'Health warning'],
  ['hf_alert', 'Health alert'],
  ['hf_critical', 'Critical health alert'],
  ['protection_changed', 'Protected account update'],
  ['protection_lowered', 'Access settings changed'],
])
export function events(input: unknown[]) {
  const seen = new Set<number>()
  return input
    .flatMap((item) => {
      if (!item || typeof item !== 'object') return []
      const { kind, createdAt, id } = item as Record<string, unknown>
      const label = typeof kind === 'string' && labels.get(kind)
      if (
        !label ||
        typeof id !== 'number' ||
        !Number.isSafeInteger(id) ||
        id < 1 ||
        seen.has(id) ||
        typeof createdAt !== 'number' ||
        date(createdAt) === 'time unknown'
      )
        return []
      seen.add(id)
      return [{ label, id, at: createdAt * 1000 }]
    })
    .sort((a, b) => b.at - a.at)
}

export function validFields(data: unknown) {
  if (!data || typeof data !== 'object' || !('fields' in data)) return false
  return Array.isArray(data.fields) && data.fields.every(f => typeof f === 'string')
}
