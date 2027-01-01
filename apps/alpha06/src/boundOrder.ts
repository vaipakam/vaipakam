// A bound transfer and its order share a deadline. Starting the transfer
// still requires a fresh review and room for two wallet confirmations.
export function orderDeadline(reviewed: bigint, expires: bigint) {
  const end = reviewed + 1200n
  return expires > 0n && expires < end ? expires : end
}

export function canStartTransfer(reviewed: bigint, now: bigint, end: bigint) {
  return now >= reviewed && now <= reviewed + 300n && end - now >= 300n
}

export function declined(error: unknown) {
  let cause = error
  for (let i = 0; i < 8 && cause && typeof cause === 'object'; i++) {
    const { code, cause: next } = cause as { code?: number; cause?: unknown }
    if (code === 4001) return true
    cause = next
  }
  return false
}
