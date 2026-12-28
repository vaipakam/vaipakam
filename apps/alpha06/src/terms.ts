// Fingerprint of the frozen /terms/v1 document. Never sign an unrecognized revision.
export const termsHash = '0xc532127269b264af1f4c6549739a7c5687e7f8a8a56f2c8aff30a8f3242e405a'
export const supportedTerms = (version: number, hash: string) => version === 1 && hash === termsHash
export function delegateOf(code: string) {
  return /^0xef0100[0-9a-f]{40}$/i.test(code) ? '0x' + code.slice(8) : undefined
}

export function termsProblem(error: unknown, stage: 'check' | 'wallet' | 'receipt') {
  if (stage === 'receipt') return 'Check the transaction receipt before retrying.'
  let cause = error
  for (let depth = 0; depth < 8 && cause && typeof cause === 'object'; depth++) {
    const { code, message, name, cause: nested } = cause as Record<string, unknown>
    if (code === 4001 || name === 'UserRejectedRequestError') return 'Request declined in your wallet.'
    if (code === -32002) return 'Open your wallet to finish the pending request.'
    if (name === 'InsufficientFundsError') return 'You need more gas tokens in your wallet.'
    if (typeof message === 'string') {
      if (message.startsWith('Wallet or network changed.') || message === 'Wallet or terms changed.')
        return 'Wallet or terms changed. Review again.'
      if (
        message === 'Wait for pending wallet transactions before changing access.' ||
        message === 'An access transaction is pending.'
      )
        return 'Wait for pending wallet transactions to finish.'
    }
    cause = nested
  }
  return stage === 'check'
    ? 'Could not verify the wallet or simulate acceptance. Check your network and retry.'
    : 'No receipt yet. Check wallet activity before retrying.'
}
