// Fingerprint of the frozen /terms/v1 document. Never sign an unrecognized revision.
export const termsHash = '0xc532127269b264af1f4c6549739a7c5687e7f8a8a56f2c8aff30a8f3242e405a'
export const supportedTerms = (version: number, hash: string) => version === 1 && hash === termsHash
export function delegateOf(code: string) {
  return /^0xef0100[0-9a-f]{40}$/i.test(code) ? '0x' + code.slice(8) : undefined
}
