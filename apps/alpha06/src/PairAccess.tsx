import { useTransactionText } from './transactionContext.ts'
import { marketText } from './help/marketText.ts'
import { DisplayLanguage } from './displayContext.ts'
import { WalletAction } from './walletContext.ts'
import {network} from './chains.ts'
import { useWalletProvider } from './walletContext.ts'
import { UnlockTime } from './UnlockTime.tsx'
import { useContext } from 'react'
import { TermsContext } from './Welcome.tsx'
import { useEffect, useState } from 'react'
import { ShieldCheck, Clock3 } from 'lucide-react'
import type { Address, Hex } from 'viem'
import { type Pair, short } from './model.ts'
import { enableAccess, marketAccess, explorer, type AccessSnapshot } from './protocol.ts'
import { GateNotice, Dialog } from './ui.tsx'

export function useAccess(pair: Pair, account?: Address) {
  const selectedProvider = useWalletProvider()
  const { revision } = useContext(TermsContext)
  const [snapshot, update] = useState<AccessSnapshot>()
  const [failed, fail] = useState(false)
  const [tick, retry] = useState(0)
  const refresh = () => {
    update(undefined)
    fail(false)
    retry((n) => n + 1)
  }
  useEffect(() => {
    update(undefined)
    fail(false)
  }, [account, pair])
  useEffect(() => {
    let live = true
    if (!account) return
    const wallet = account
    async function check() {
      try {
        const provider = selectedProvider
        if (!provider) throw Error()
        const next = await marketAccess(pair, wallet, provider)
        if (live) {
          update(next)
          fail(false)
        }
      } catch {
        if (live) {
          update(undefined)
          fail(true)
        }
      }
    }
    check()
    const timer = setInterval(() => retry((n) => n + 1), 30000)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [pair, account, tick, revision, selectedProvider])
  const data =
    snapshot?.account === account && snapshot?.pair.id === pair.id && snapshot.provider === selectedProvider
      ? snapshot
      : undefined
  return { data, ready: !!data && !data.access.stop && !data.access.setup, failed, refresh }
}

export function PairAccess({
  state,
  account,
  connect,
}: {
  state: ReturnType<typeof useAccess>
  account?: Address
  connect?: () => void
}) {
  const txText = useTransactionText()
  const m = marketText(useContext(DisplayLanguage))
  const terms = useContext(TermsContext)
  const { data, ready, failed, refresh } = state
  const [review, select] = useState<AccessSnapshot>()
  const [result, status] = useState('')
  const [hash, track] = useState<Hex>()
  const [busy, wait] = useState(false)
  const [agree, accept] = useState(false)
  const step = review?.access.setup
  async function submit() {
    if (!review || busy || !agree) return
    wait(true)
    try {
      await enableAccess(review, (text, h) => {
        status(text)
        if (h) track(h)
      })
      status('Access update confirmed. Checking the next step.')
      select(undefined)
    } catch (error) {
      status(error instanceof Error && error.message.startsWith('Token check ·') ? error.message : 'Could not confirm the update. Check your wallet and any receipt before retrying.')
      select(undefined)
    } finally {
      wait(false)
      accept(false)
      refresh()
    }
  }
  const a = data?.access
  if (!account)
    return (
      <button className="access" onClick={connect}>
        <ShieldCheck />
        <WalletAction fallback={m('connect')} />
      </button>
    )
  return (
    <section className={'access ' + (ready && data?.gate ? 'ready' : '')}>
      <div className="between">
        <b>
          {a?.unlock ? <Clock3 /> : <ShieldCheck />}{' '}
          {ready
            ? data?.gate
              ? 'Market access ready'
              : 'Protocol tier checks off'
            : a?.unlock
              ? 'Waiting for access'
              : 'Market access'}
        </b>
        {a?.need !== undefined && (
          <small>
            Tier {a.held} · Needs {a.need}
          </small>
        )}
      </div>
      {ready && <small>Your vault allows this pair. Check token risks separately.</small>}
      {data?.gate === false && <GateNotice />}
      {!data ? (
        failed ? (
          <button onClick={refresh}>Check access again</button>
        ) : (
          <small>Checking {network.name}…</small>
        )
      ) : a?.stop ? (
        <p role="status">
          {a.stop} {a.unlock ? <UnlockTime at={a.unlock} /> : null}
        </p>
      ) : a?.setup ? (
        <button
          onClick={() => {
            if (a.setup === 'Terms') return terms.open()
            accept(false)
            track(undefined)
            status('')
            select(data)
          }}
        >
          Review {a.setup.toLowerCase()}
        </button>
      ) : null}
      {!review && result && !ready && <small role="status">{result}</small>}
      {!review && (a?.pending || hash) && (
        <a href={explorer + '/tx/' + (a?.pending || hash)} target="_blank" rel="noreferrer">
          {txText('View receipt')}
        </a>
      )}
      {review && (
        <Dialog topic="settings/risk-tiers" title={'Review ' + step?.toLowerCase()} close={busy ? undefined : () => select(undefined)}>
          <p>
            {network.name} · {short(account)} · {review.pair.coin} / {review.pair.collectible ? review.pair.collectible.contract+' #'+review.pair.collectible.token : review.pair.pledge}
          </p>
          <p>Changing access cannot clear a token warning or prove that you can sell the collateral.</p>
          {review.tokenWarning && <p role="alert">Token risks · {review.tokenWarning}</p>}
          {!review.gate && <GateNotice />}
          {step === 'Risk level' ? (
            <p>
              This changes your entire vault to tier {review.access.risk?.level} across all markets.{' '}
              {review.access.risk?.level === 2
                ? 'It permits high-risk assets, including tokens that may be difficult to sell.'
                : 'It allows pairs with liquid assets.'}{' '}
              Existing permissions may expand.
            </p>
          ) : step === 'Pair consent' ? (
            <p>
              Allow this high-risk pair until you revoke consent or the terms change. Collateral may be difficult to
              sell and can lose its value.
            </p>
          ) : (
            <p>Your strict mode requires a separate acknowledgement before you can use this pair.</p>
          )}
          <p>Funds can be lost. A waiting period may apply. This step places no order and pays network gas.</p>
          <label className="check">
            <input type="checkbox" checked={agree} disabled={busy} onChange={(e) => accept(e.target.checked)} />I accept
            these risks and this access change.
          </label>
          <button className="primary" disabled={!agree || busy} onClick={submit}>
            {txText('Confirm in wallet')}
          </button>
          <p role="status">{result}</p>
        </Dialog>
      )}
    </section>
  )
}
