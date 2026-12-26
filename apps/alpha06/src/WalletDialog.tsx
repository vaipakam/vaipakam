import { ConnectKitProvider, getDefaultConfig, useModal } from 'connectkit'
import { useContext, useLayoutEffect, useRef } from 'react'
import { DisplayLanguage } from './displayContext.ts'
import { translate } from './language.ts'
import { network } from './chains.ts'
import { options, projectId } from './walletOptions.ts'

// ConnectKit uses this call to register the name and icon for its dialogs.
// Wagmi already owns the explicit connectors. Never construct a second config.
getDefaultConfig(options)

function OpenPicker({ closed }: { closed: () => void }) {
  const { open, setOpen } = useModal()
  const shown = useRef(false)
  useLayoutEffect(() => {
    if (open) shown.current = true
    else if (shown.current) closed()
    else setOpen(true)
  }, [open, setOpen, closed])
  return null
}

export default function WalletDialog({ light, requested, closed }: {
  light: boolean
  requested: boolean
  closed: () => void
}) {
  const lang = useContext(DisplayLanguage)
  // Only use locales shipped with ConnectKit. The Alpha06 notice uses the
  // selected language even when the third-party menu falls back to English.
  const locales = {
    en: 'en-US', es: 'es-ES', fr: 'fr-FR', de: 'en-US', ta: 'en-US',
    hi: 'en-US', zh: 'zh-CN', ja: 'ja-JP', ko: 'en-US', ar: 'ar-AE',
  } as const
  return (
    <ConnectKitProvider
      mode={light ? 'light' : 'dark'}
      options={{
        // Explicitly override the picker default so connecting never asks for a chain switch.
        initialChainId: undefined,
        language: locales[lang],
        walletConnectName: 'WalletConnect',
        hideBalance: true,
        disclaimer: projectId ? undefined : (
          <span>{translate(lang, 'WalletConnect pairing is unavailable on {network}.').replace('{network}', network.name)}</span>
        ),
      }}
    >
      {requested && <OpenPicker closed={closed} />}
    </ConnectKitProvider>
  )
}
