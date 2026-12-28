import { queueState } from './termsQueue.ts'
import { useDisplayText } from './displayContext.ts'
import { network } from './chains.ts'
import { useWalletProvider } from './walletContext.ts'
import { createContext, useState, useEffect, useRef } from 'react'
import { ShieldCheck, ExternalLink, X } from 'lucide-react'
import type { Address, Hex } from 'viem'
import { Dialog } from './ui.tsx'
import { short } from './model.ts'
import { delegateOf, termsProblem } from './terms.ts'
import { forgetMissingTerms, walletTerms, signTerms, explorer, type WalletTerms } from './protocol.ts'

function AcceptedTerms({ account, hash }: { account: Address; hash: Hex }) {
  const t = useDisplayText()
  const [dismissed, dismiss] = useState(false)
  const [hover, setHover] = useState(false)
  const [focus, setFocus] = useState(false)
  useEffect(() => {
    if (dismissed || hover || focus) return
    let timeout: number | undefined
    function schedule() {
      window.clearTimeout(timeout)
      if (!document.hidden) timeout = window.setTimeout(() => dismiss(true), 12000)
    }
    schedule()
    document.addEventListener('visibilitychange', schedule)
    return () => {
      document.removeEventListener('visibilitychange', schedule)
      window.clearTimeout(timeout)
    }
  }, [dismissed, hover, focus])
  if (dismissed) return null
  return (
    <div className="access ready termsSuccess" onMouseEnter={() => setHover(true)} onMouseLeave={() => setHover(false)}
      onFocus={() => setFocus(true)} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setFocus(false) }}>
      <span role="status">{t('Terms accepted for')} <bdi dir="ltr">{short(account)}</bdi>.</span>
      <a href={explorer + '/tx/' + hash} target="_blank" rel="noreferrer">
        {t('View transaction')} <ExternalLink aria-hidden />
      </a>
      <button type="button" aria-label={t('Dismiss confirmation')} onClick={() => dismiss(true)}><X aria-hidden /></button>
    </div>
  )
}

export const TermsContext = createContext<{ open: () => void; revision: number }>({ open: () => {}, revision: 0 })
export function Welcome({
  account,
  request,
  updated,
  disconnect,
}: {
  account: Address
  request: number
  updated: () => void
  disconnect?: () => void
}) {
  const t = useDisplayText()
  const selectedProvider = useWalletProvider()
  const retained = useRef<Extract<WalletTerms, { kind: 'required' }> | undefined>(undefined)
  const [state, set] = useState<WalletTerms>()
  const [opened, show] = useState(false)
  const [failure, fail] = useState(false)
  const [attempt, retry] = useState(0)
  const [agree, accept] = useState(false)
  const [aware, ack] = useState(false)
  const [busy, wait] = useState(false)
  const [status, say] = useState('')
  const [checked, confirmQueue] = useState(false)
  const [refreshing, refresh] = useState(false)
  const [checkedAt, stamp] = useState(0)
  const [queue, checkQueue] = useState(false)
  const [receipt, track] = useState<Hex>()
  useEffect(() => {
    let live = true
    let timer: number | undefined
    const previous = retained.current
    retained.current = undefined
    async function check() {
      try {
        if (!selectedProvider) throw Error()
        const next = await walletTerms(account, selectedProvider, queue)
        if (!live) return
        if (
          !previous ||
          next.kind !== 'required' ||
          previous.account !== next.account ||
          previous.provider !== next.provider ||
          previous.code !== next.code ||
          previous.recognized !== next.recognized
        ) {
          accept(false)
          ack(false)
          confirmQueue(false)
        }
        if (next.kind === 'required' && next.counts) {
          stamp(Date.now())
          if (previous?.counts?.[0] !== next.counts[0] || previous.counts[1] !== next.counts[1] ||
              queueState(next.counts, next.comparison) !== 'walletOnly') confirmQueue(false)
          say(
            next.counts[0] === next.counts[1]
              ? 'Counts match now. You can request acceptance again.'
              : 'Wallet transaction counts differ. No request was sent. Check your wallet activity and network, then check again.',
          )
        }
        fail(false)
        set(next)
        if (next.kind === 'current') {
          show(false)
          updated()
        } else if (next.kind === 'pending') {
          track(next.hash)
          timer = window.setTimeout(check, 10000)
        } else if (next.kind === 'required' && !previous?.counts && !document.querySelector('dialog[open]')) {
          show(true)
        }
      } catch {
        if (live) fail(true)
      } finally {
        if (live) refresh(false)
      }
    }
    if (!previous?.counts || previous.account !== account || previous.provider !== selectedProvider) set(undefined)
    check()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [account, request, attempt, updated, selectedProvider, queue])
  const blocked = state?.kind === 'required' && state.counts && state.counts[0] !== state.counts[1]
  const reason = blocked && state?.kind === 'required' && state.counts
    ? queueState(state.counts, state.comparison) : undefined
  const manual = reason === 'walletOnly' && !!disconnect
  function recheck() {
    refresh(true)
    if (state?.kind === 'required') retained.current = state
    retry((x) => x + 1)
  }
  useEffect(() => {
    if (refreshing || !blocked || !opened || busy || failure || state?.kind !== 'required') return
    const timer = window.setInterval(() => {
      if (document.hidden) return
      refresh(true)
      retained.current = state
      retry((x) => x + 1)
    }, 15000)
    return () => window.clearInterval(timer)
  }, [refreshing, blocked, opened, busy, failure, state])
  const notice = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (status && !busy) notice.current?.scrollIntoView({ block: 'center', behavior: 'instant' })
  }, [status, busy, blocked])
  const hash = state?.kind === 'pending' ? state.hash : receipt
  const link = hash && (
    <a href={explorer + '/tx/' + hash} target="_blank" rel="noreferrer">
      {t('View transaction')} <ExternalLink />
    </a>
  )
  const queueHelp = t('Check your wallet’s Activity on this network. An earlier pending request can hold up the queue. Do not sign again while either request is pending.')
  if (busy && receipt && opened && state?.kind === 'required') {
    return (
      <Dialog key="submitted" title={t('Risks and terms')}>
        <div className="welcome termsSubmitted">
          <div className="row"><ShieldCheck /> {network.name} · <bdi>{short(account)}</bdi></div>
          <h3 role="status">{t('Waiting for confirmation…')}</h3>
          <p>{queueHelp}</p>
          <small>{t('Your wallet returned an ID. It may not appear in the explorer until the network receives it.')}</small>
          <bdi dir="ltr">{receipt}</bdi>
          {link}
        </div>
      </Dialog>
    )
  }
  if (state?.kind === 'current')
    return hash ? <AcceptedTerms key={hash} account={account} hash={hash}/> : null
  if (!state && !failure) return <small role="status">{t('Checking wallet terms…')}</small>
  if (failure || state?.kind !== 'required' || !opened) {
    return (
      <div className="between access termsNotice" role="status">
        <span>
          {failure
            ? t('Could not verify wallet terms.')
            : state?.kind === 'pending'
              ? t('Waiting for your access transaction.')
              : state?.kind === 'unsupported'
                ? 'This app cannot verify the current terms. Signing is unavailable.'
                : 'Review the risks and terms before opening a loan or posting an order.'}
          {' '}{link}
        </span>
        {!failure && state?.kind === 'pending' && state.missing && (
          <div className="missingTerms">
            <p>{queueHelp}</p>
            <p>{t('The network cannot find this transaction. Check your wallet first. Removing this reference does not cancel it. Signing again may cost gas twice.')}</p>
            <button disabled={busy || !selectedProvider || state.provider !== selectedProvider} onClick={async () => {
              if (busy || !selectedProvider || state.provider !== selectedProvider) return
              wait(true)
              try {
                await forgetMissingTerms(account, selectedProvider, state.hash)
                track(undefined)
                say('')
                retry(x => x + 1)
              } catch {
                fail(true)
              } finally {
                wait(false)
              }
            }}>{t('Remove saved reference')}</button>
          </div>
        )}
        <button onClick={() => retry((x) => x + 1)}>
          {!failure && state?.kind === 'required' ? t('Review risks and terms') : t('Check again')}
        </button>
      </div>
    )
  }
  const delegate = delegateOf(state.code)
  const ok = agree && (!delegate || aware)
  async function confirm() {
    if (busy || refreshing || state?.kind !== 'required' || state.provider !== selectedProvider || (blocked && !(manual && checked)) || !ok) return
    let requested = false
    let submitted = false
    wait(true)
    track(undefined)
    say('Checking this wallet…')
    try {
      await signTerms(state, (message, h) => {
        requested = true
        if (h) submitted = true
        say(h ? 'Waiting for confirmation…' : message)
        if (h) track(h)
      }, !!blocked)
      say('')
    } catch (error) {
      const problem = termsProblem(error, submitted ? 'receipt' : requested ? 'wallet' : 'check')
      if (
        !submitted &&
        problem !== 'Wallet or terms changed. Review again.' &&
        (!requested || problem === 'Request declined in your wallet.')
      )
        retained.current = state
      confirmQueue(false)
      checkQueue(problem === 'Wait for pending wallet transactions to finish.')
      say(problem)
    } finally {
      refresh(true)
      wait(false)
      retry((x) => x + 1)
    }
  }
  function dismiss() {
    retained.current = undefined
    accept(false)
    ack(false)
    confirmQueue(false)
    say('')
    show(false)
  }
  return (
    <Dialog topic="start/wallet" title={t('Risks and terms')} close={busy ? undefined : dismiss}>
      <div className="welcome">
        <div className="row">
          <ShieldCheck /> {network.name} · {short(account)}
        </div>
        <p>{t('Review once for this wallet. We’ll ask again if the protocol requires new terms.')}</p>
        <ul>
          <li>{t('Borrowers can lose collateral if its value falls or payment is late.')}</li>
          <li>{t('Lenders may receive less than they lent, or get collateral that is hard to sell.')}</li>
          <li>
            {t(
              'The software, price feeds, tokens and networks this platform relies on can fail or be attacked. These risks come with every blockchain system.',
            )}
          </li>
          <li>
            {t(
              'You can lose some or all of your funds. There is no insurance against loss, and no one can reverse a transaction.',
            )}
          </li>
        </ul>
        {delegate && (
          <div className="risk">
            {t('This wallet delegates control to')}{' '}
            <a href={explorer + '/address/' + delegate} target="_blank" rel="noreferrer">
              <bdi>{delegate}</bdi>
            </a>
            {state.recognized && (
              <small>
                {t('Contract code matches')} · <bdi>MetaMask EIP-7702 Stateless DeleGator</bdi>
              </small>
            )}
            {t('Its code can act for you. If you don’t recognize it, stop and check your wallet.')}
            <label className="check">
              <input type="checkbox" checked={aware} disabled={busy} onChange={(e) => ack(e.target.checked)} />
              {t('I recognize this delegation and understand the risk.')}
            </label>
          </div>
        )}
        <a href="https://vaipakam.com/terms/v1" target="_blank" rel="noreferrer">
          {t('Read Vaipakam terms · version 1')} <ExternalLink />
        </a>
        <label className="check">
          <input type="checkbox" checked={agree} disabled={busy} onChange={(e) => accept(e.target.checked)} />
          {t('I understand the risks and accept these terms for this wallet.')}
        </label>
        <p>
          {t(
            'Signing records acceptance on {network} and costs test {gas} for gas. It grants no token approvals or market permissions.',
          )
            .replace('{network}', network.name)
            .replace('{gas}', network.nativeCurrency.symbol)}
        </p>
        {status && (
          <p className="termsStatus" role="status" ref={notice}>
            {t(status)}
          </p>
        )}
        {blocked && state.counts && (
          <div className="termsQueue">
            <small>{t('Confirmed count')} / {t('Including pending')}</small>
            <div>{t('Wallet')} <bdi>{state.counts.join(' / ')}</bdi></div>
            <div>Vaipakam RPC <bdi>{state.comparison?.join(' / ') ?? '—'}</bdi></div>
            <small>{refreshing ? t('Checking this wallet…') : t('Last checked') + ' · ' + new Date(checkedAt).toLocaleTimeString()}</small>
            <p>{t(reason === 'pending'
              ? 'The network also sees pending activity. Wait for confirmation.'
              : manual
                ? 'Only your wallet reports an extra transaction. It may still be waiting. Continuing may delay acceptance or cost extra gas.'
                : 'The network check is inconclusive. Verify the network and reconnect your wallet.')}</p>
            {disconnect && <small>{t('To reconnect, disconnect here and select Connect wallet again.')}</small>}
            <a href={explorer + '/address/' + account} target="_blank" rel="noreferrer">
              {t('View wallet activity')} <ExternalLink />
            </a>
            {manual && (
              <label className="check">
                <input type="checkbox" checked={checked} disabled={busy || refreshing}
                  onChange={e => confirmQueue(e.target.checked)} />
                {t('I checked my wallet and found no pending transaction. Let my wallet choose the transaction number.')}
              </label>
            )}
          </div>
        )}
        {link}
      </div>
      {(!blocked || manual) && (
        <button className="primary" disabled={busy || refreshing || !ok || (!!blocked && !checked)} onClick={confirm}>
          {busy ? t('Confirming…') : t('Sign and accept in wallet')}
        </button>
      )}
      {blocked && (
        <div className="queueActions">
          <button className={manual ? 'queueRetry' : 'primary queueRetry'} disabled={busy || refreshing} onClick={recheck}>
            {t('Check again')}
          </button>
          {disconnect && <button disabled={busy || refreshing} onClick={() => { dismiss(); disconnect() }}>
            {t('Disconnect')}
          </button>}
        </div>
      )}
      <button disabled={busy} onClick={dismiss}>
        {t('Browse for now')}
      </button>
    </Dialog>
  )
}
