import { useContext, useState } from 'react'
import type { Address, EIP1193Provider } from 'viem'
import { DisplayLanguage } from './displayContext.ts'
import { checkHandover } from './checkHandover.ts'
import { useWalletProvider } from './walletContext.ts'
import { handoverText } from './handoverText.ts'
import { Help } from './help/Guide.tsx'

export function Handover({ account, id, unique = false }: { account: Address; id: number; unique?: boolean }) {
  const provider = useWalletProvider()
  const words = handoverText[useContext(DisplayLanguage)]
  const [value, edit] = useState('')
  const [pending, wait] = useState(false)
  const [result, set] = useState<{ provider: EIP1193Provider; text: string }>()
  const valid = /^[1-9][0-9]{0,76}$/.test(value)
  async function inspect() {
    if (!provider || pending || !valid) return
    wait(true)
    set(undefined)
    try {
      const answer = await checkHandover(account, provider, BigInt(id), BigInt(value))
      set({
        provider,
        text:
          typeof answer === 'bigint'
            ? words[4] + ' ' + answer
            : answer === 'allowance'
              ? words[9]
              : answer === 'unlinked'
                ? words[5]
                : words[6],
      })
    } catch {
      set({ provider, text: words[7] })
    } finally {
      wait(false)
    }
  }
  return (
    <details className="handover">
      <summary>{words[0]}</summary>
      <div className="handoverHint">
        <p>{unique ? words[8] : words[1]}</p>
        <Help topic="borrowing/repayment" />
      </div>
      {!unique && (
        <>
          <div className="handoverCheck">
            <label>
              {words[2]}
              <input
                inputMode="numeric"
                maxLength={77}
                value={value}
                disabled={pending}
                onChange={(e) => {
                  edit(e.target.value)
                  set(undefined)
                }}
              />
            </label>
            <button type="button" disabled={!valid || !provider || pending} onClick={inspect}>
              {pending ? '…' : words[3]}
            </button>
          </div>
          <p role="status">{result && result.provider === provider ? result.text : ''}</p>
        </>
      )}
    </details>
  )
}
