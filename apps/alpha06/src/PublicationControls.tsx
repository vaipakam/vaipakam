import {DisplayLanguage} from './displayContext.ts'
import {useContext} from 'react'
import {privateText} from './privateCopy.ts'
import { useState } from 'react'
import { publicationAction, publicationEnabled, publicationReview, type Publication } from './publication.ts'

// Only the offer editor can supply an eligibility time. Never derive one from
// a local preference, URL or the offer expiry. Opt-in is not consent.
export function PublicationChoice({
  access,
}: {
  access?: { publicAt: bigint; optIn: boolean; change: (value: boolean) => void }
}) {
  const tr=privateText(useContext(DisplayLanguage))
  const choice = publicationReview(access?.publicAt, access?.optIn)
  if (!publicationEnabled)
    return (
      <p>
        {tr(publicationReview(undefined).hint)} {tr('This deployment supports one recipient per offer. Scheduled publication isn’t available yet.')}
      </p>
    )
  if (!access || !access.publicAt) return <p>{tr(publicationReview(undefined).hint)}</p>
  return (
    <div className="privRow">
      <label className="privCheck">
        <input type="checkbox" checked={choice.scheduled} onChange={(e) => access.change(e.target.checked)} />
        {choice.label}
      </label>
      <p>Anyone can accept from {new Date(Number(access.publicAt) * 1000).toLocaleString()}.</p>
      <p>{choice.hint}</p>
    </div>
  )
}

// The status adapter must be scoped to a single signed offer. A withdrawal
// uses its own signature and never calls the on-chain cancellation route.
type Listing = { state: Publication; release?: bigint; withdraw: () => void }
export function PublicationStatus({ listing, fill }: { listing?: Listing; fill: string }) {
  const tr=privateText(useContext(DisplayLanguage))
  const [confirm, ask] = useState<Listing>()
  if (!publicationEnabled || !listing) return <strong>{tr('Private')} · {tr(fill)}</strong>
  const action = publicationAction(listing.state)
  const label = { private: 'Private', scheduled: 'Scheduled', listed: 'Listed', withdrawn: 'Listing withdrawn' }[
    listing.state
  ]
  return (
    <div>
      <strong>
        {label}
        {listing.state === 'scheduled' && listing.release
          ? ' for ' + new Date(Number(listing.release) * 1000).toLocaleString()
          : ''}{' '}
        · {fill}
      </strong>
      {action.label && <button onClick={() => ask(listing)}>{action.label}</button>}
      {action.label && confirm === listing ? (
        <div className="privRow">
          <p>{action.warning}</p>
          <button onClick={() => ask(undefined)}>Keep listing</button>
          <button
            onClick={() => {
              ask(undefined)
              listing.withdraw()
            }}
          >
            Sign permanent withdrawal
          </button>
        </div>
      ) : (
        !action.label && action.warning && <p>{action.warning}</p>
      )}
    </div>
  )
}
