// Local presentation rules only. Never infer listing or consent from eligibility.
// The publication API and widened access ABI have not been deployed.
export const publicationEnabled = false
export type Publication = 'private' | 'scheduled' | 'listed' | 'withdrawn'
export function publicationPlan(publicAt: bigint | undefined, optIn = true) {
  const scheduled = !!publicAt && optIn
  return { scheduled, requiresConsent: scheduled, release: scheduled ? publicAt : undefined }
}
export function publicationAction(state: Publication) {
  switch (state) {
    case 'scheduled':
      return {
        label: 'Withdraw schedule',
        warning:
          'This offer can never be listed again. Link holders can still accept when eligible. Only cancellation on-chain stops fills.',
      }
    case 'listed':
      return {
        label: 'Remove listing',
        warning:
          'Removal is permanent. Anyone with the signed offer can still take it while eligible. Cancel on-chain to stop fills.',
      }
    case 'withdrawn':
      return { label: null, warning: 'Cancel and sign a new offer to list again.' }
    default:
      return { label: null, warning: '' }
  }
}
export function progressAt(total: bigint, consumed: bigint, closed: boolean, ready?: bigint) {
  if (total <= 0n || consumed < 0n || consumed > total) throw Error('Cannot verify the fill record.')
  const remaining = closed ? 0n : total - consumed
  const gap = ready === undefined ? undefined : ready < remaining ? remaining - ready : 0n
  return { remaining, ready, gap }
}

// UI copy for the future contract and listing service. Keep the plan separate
// from any authorization: a change of offer or release invalidates consent.
export function publicationReview(publicAt: bigint | undefined, optIn = true) {
  const plan = publicationPlan(publicAt, optIn)
  if (!publicAt)
    return {
      label: 'Private link only',
      hint: 'Only the named wallet can accept. Anyone with the link can read the terms.',
      ...plan,
    }
  return {
    ...plan,
    label: 'Automatically list this offer publicly',
    hint: plan.scheduled
      ? 'Sign separate permission for this offer. Listing requires remaining funds at release.'
      : 'Anyone with the link can still accept after public access starts. List manually when eligible.',
  }
}
