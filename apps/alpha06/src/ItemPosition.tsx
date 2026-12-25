import { useTransactionText } from './transactionContext.ts'
import { NftLoanPosition } from './NftLoanPosition.tsx'
import { useNftLoanText } from './nftLoanCopy.ts'
import { RentalPosition } from './RentalPosition.tsx'
import { useDisplayText } from './displayContext.ts'
import { useState } from 'react'
import type { Address, Hex } from 'viem'
import { settlement, settle } from './collectibles.ts'
import { explorer } from './protocol.ts'
import { useWalletProvider } from './walletContext.ts'
import { Dialog } from './ui.tsx'

export function ManageItem({ account, id, borrower }: { account: Address; id: number; borrower: boolean }) {
  const t = useDisplayText(),
    l = useNftLoanText(),
    tx = useTransactionText()
  const provider = useWalletProvider()
  const [data, set] = useState<Awaited<ReturnType<typeof settlement>>>()
  const [busy, wait] = useState(false),
    [message, say] = useState(''),
    [hash, track] = useState<Hex>()
  async function act(action?: 'settle' | 'default' | 'day') {
    if (!provider || busy) return
    wait(true)
    say(l('checking'))
    track(undefined)
    try {
      if (!action) {
        set(await settlement(account, provider, BigInt(id), borrower))
        say('')
        return
      }
      if (
        !data ||
        data.provider !== provider ||
        data.account !== account ||
        data.borrower !== borrower ||
        data.id !== BigInt(id)
      )
        throw Error()
      await settle(
        data,
        (text, h) => {
          say(text)
          if (h) track(h)
        },
        action,
      )
      say(action === 'settle' && !data.approved ? l('approved') : l('confirmed'))
      set(undefined)
    } catch {
      say(l('failed'))
      set(undefined)
    } finally {
      wait(false)
    }
  }
  const loan = data
  return (
    <>
      <button disabled={busy || !provider} onClick={() => act()}>
        {l('manage')} #{id}
      </button>
      {message && <small role="status">{tx(message)}</small>}
      {hash && (
        <a href={explorer + '/tx/' + hash} target="_blank" rel="noreferrer">
          {tx('View receipt')}
        </a>
      )}
      {loan && (
        <Dialog
          title={t(loan.rent ? 'NFT rentals' : 'NFT collateral') + ' #' + id}
          topic={loan.rent ? 'nfts/renting' : 'nfts/collateral'}
          close={busy ? undefined : () => set(undefined)}
        >
          <section className="management">
            {loan.rent ? (
              <RentalPosition loan={loan} busy={busy} act={act} />
            ) : (
              <NftLoanPosition loan={loan} busy={busy} act={act} />
            )}
            {busy && <p role="status">{tx(message)}</p>}
          </section>
        </Dialog>
      )}
    </>
  )
}
