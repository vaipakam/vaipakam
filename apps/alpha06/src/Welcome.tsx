import { useDisplayText } from './displayContext.ts'
import {network} from './chains.ts'
import { useWalletProvider } from './walletContext.ts'
import { createContext, useState, useEffect } from 'react'
import { ShieldCheck, ExternalLink } from 'lucide-react'
import type { Address, Hex } from 'viem'
import { Dialog } from './ui.tsx'
import { short } from './model.ts'
import { delegateOf } from './terms.ts'
import { walletTerms, signTerms, explorer, type WalletTerms } from './protocol.ts'

export const TermsContext = createContext<{ open: () => void; revision: number }>({ open: () => {}, revision: 0 })
export function Welcome({ account, request, updated }: { account: Address; request: number; updated: () => void }) {
  const t = useDisplayText()
  const selectedProvider = useWalletProvider()
  const [state, set] = useState<WalletTerms>()
  const [opened, show] = useState(false)
  const [failure, fail] = useState(false)
  const [attempt, retry] = useState(0)
  const [agree, accept] = useState(false)
  const [aware, ack] = useState(false)
  const [busy, wait] = useState(false)
  const [status, say] = useState('')
  const [receipt, track] = useState<Hex>()
  useEffect(() => {
    let live = true
    let timer: number | undefined
    async function check() {
      try {
        if (!selectedProvider) throw Error()
        const next = await walletTerms(account, selectedProvider)
        if (!live) return
        fail(false)
        set(next)
        if (next.kind === 'current') {
          show(false)
          updated()
        } else if (next.kind === 'pending') {
          track(next.hash)
          timer = window.setTimeout(check, 10000)
        } else if (next.kind === 'required' && !document.querySelector('dialog[open]')) {
          show(true)
        }
      } catch {
        if (live) fail(true)
      }
    }
    set(undefined)
    accept(false)
    ack(false)
    check()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [account, request, attempt, updated, selectedProvider])
  const hash = state?.kind === 'pending' ? state.hash : receipt
  const link = hash && (
    <a href={explorer + '/tx/' + hash} target="_blank" rel="noreferrer">
      View transaction <ExternalLink />
    </a>
  )
  if (state?.kind === 'current')
    return hash ? (
      <div className="between access ready" role="status">
        Terms accepted for {short(account)}. {link}
      </div>
    ) : null
  if (!state && !failure) return <small role="status">{t('Checking wallet terms…')}</small>
  if (failure || state?.kind !== 'required' || !opened) {
    return (
      <div className="between access termsNotice" role="status">
        <span>
        {failure
          ? t('Could not verify wallet terms.')
          : state?.kind === 'pending'
            ? 'Waiting for your access transaction.'
            : state?.kind === 'unsupported'
              ? 'This app cannot verify the current terms. Signing is unavailable.'
              : 'Review the risks and terms before opening a loan or posting an order.'}
        {link}</span>
        <button onClick={() => retry((x) => x + 1)}>
          {!failure && state?.kind === 'required' ? t('Review risks and terms') : t('Check again')}
        </button>
      </div>
    )
  }
  const delegate = delegateOf(state.code)
  const ok = agree && (!delegate || aware)
  async function confirm() {
    if (busy || !ok || state?.kind !== 'required') return
    wait(true)
    say('Checking this wallet…')
    try {
      await signTerms(state, (message, h) => {
        say(h ? 'Waiting for confirmation…' : message)
        if (h) track(h)
      })
      say('')
    } catch {
      say('Acceptance could not be confirmed. Check your wallet and any receipt before trying again.')
    } finally {
      wait(false)
      retry((x) => x + 1)
    }
  }
  return (
    <Dialog topic="start/wallet" title="Risks and terms" close={busy ? undefined : () => show(false)}>
      <div className="welcome">
        <div className="row">
          <ShieldCheck /> {network.name} · {short(account)}
        </div>
        <p>Review once for this wallet. We’ll ask again if the protocol requires new terms.</p>
        <ul>
          <li>Borrowers can lose collateral if its value falls or payment is late.</li>
          <li>Lenders may receive less than they lent, or get collateral that is hard to sell.</li>
          <li>
            The software, price feeds, tokens and networks this platform relies on can fail or be attacked. These risks
            come with every blockchain system.
          </li>
          <li>
            You can lose some or all of your funds. There is no insurance against loss, and no one can reverse a
            transaction.
          </li>
        </ul>
        {delegate && (
          <div className="risk">
            This wallet delegates control to{' '}
            <a href={explorer + '/address/' + delegate} target="_blank" rel="noreferrer">
              {delegate}
            </a>
            . Its code can act for you. If you don’t recognize it, stop and check your wallet.
            <label className="check">
              <input type="checkbox" checked={aware} disabled={busy} onChange={(e) => ack(e.target.checked)} />I
              recognize this delegation and understand the risk.
            </label>
          </div>
        )}
        <a href="https://vaipakam.com/terms/v1" target="_blank" rel="noreferrer">
          Read Vaipakam terms · version 1 <ExternalLink />
        </a>
        <label className="check">
          <input type="checkbox" checked={agree} disabled={busy} onChange={(e) => accept(e.target.checked)} />I
          understand the risks and accept these terms for this wallet.
        </label>
        <p>
          Signing records acceptance on {network.name} and costs test {network.nativeCurrency.symbol} for gas. It grants no token approvals or market
          permissions.
        </p>
        {status && <p role="status">{status}</p>}
        {link}
      </div>
      <button className="primary" disabled={busy || !ok} onClick={confirm}>
        {busy ? 'Confirming…' : 'Sign and accept in wallet'}
      </button>
      <button disabled={busy} onClick={() => show(false)}>
        Browse for now
      </button>
    </Dialog>
  )
}
