// Notification delivery and a person's explicit acknowledgement are independent.
export type Reads = { time: number; ids: string[] }
export function decodeReads(raw: string | null): Reads {
  try {
    const value = JSON.parse(raw || 'null')
    if (
      Number.isSafeInteger(value?.time) &&
      value.time >= 0 &&
      Array.isArray(value.ids) &&
      value.ids.every((x: unknown) => typeof x === 'string')
    )
      return value
  } catch {
    /* A damaged record must never hide an unread alert. */
  }
  return { time: 0, ids: [] }
}

export function reconcileReads(
  previous: Reads,
  active: string[],
  time: number,
  hasFeed: boolean,
  mark: string[] = [],
): Reads {
  const current = new Set(active)
  // Never clear another tab's newer acknowledgements from an older snapshot.
  const retained = previous.ids.filter(
    (id) => time < previous.time || current.has(id) || (!hasFeed && id.startsWith('match')),
  )
  const ids = [...new Set([...retained, ...mark.filter((id) => current.has(id))])]
  return { time: Math.max(time, previous.time), ids }
}
