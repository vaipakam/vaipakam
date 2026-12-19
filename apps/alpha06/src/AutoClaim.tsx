import { useEffect, useState } from 'react'
import type { Position } from './protocol.ts'
import { claimPermission, configureClaim } from './autoClaim.ts'

export function AutoClaim({
  position: p,
  disabled,
  lock,
}: {
  position: Position
  disabled: boolean
  lock: (busy: boolean) => void
}) {
  const [mode, set] = useState<string>('Checking permission…')
  const [message, show] = useState('')
  useEffect(() => {
    let live = true
    claimPermission(p)
      .then((value) => {
        if (live) set(value)
      })
      .catch(() => {
        if (live) set('Automatic claims unavailable or unverified on this deployment. Check manually after repayment.')
      })
    return () => {
      live = false
    }
  }, [p])
  async function update() {
    lock(true)
    try {
      set(await configureClaim(p, mode === 'off', show))
      show('Permission updated.')
    } catch {
      show('Could not confirm a change. Reopen this loan to check before retrying.')
    } finally {
      lock(false)
    }
  }
  return (
    <details>
      <summary>Automatic vault claim{mode === 'enabled' && ' · On'}</summary>
      {mode === 'enabled' || mode === 'off' ? (
        <>
          <p>
            After full repayment, anyone can trigger this one claim of {p.borrower ? p.pair.pledge : p.pair.coin} to
            your vault for loan #{p.id}. No wallet withdrawal. Transferring the position ends permission.
          </p>
          <p>Executor availability is unverified. Check Portfolio and claim manually if needed.</p>
          <button disabled={disabled} onClick={update}>
            {mode === 'enabled' ? 'Revoke permission' : 'Allow one vault claim'}
          </button>
        </>
      ) : (
        <p>{mode === 'manual' ? 'This position needs manual review after repayment.' : mode}</p>
      )}
      <p role="status">{message}</p>
    </details>
  )
}
