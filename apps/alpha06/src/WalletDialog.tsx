import { ConnectKitProvider, getDefaultConfig, useModal } from 'connectkit'
import { useLayoutEffect, useRef } from 'react'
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
  return (
    <ConnectKitProvider
      mode={light ? 'light' : 'dark'}
      options={{
        // Explicitly override the picker default so connecting never asks for a chain switch.
        initialChainId: undefined,
        walletConnectName: 'WalletConnect',
        hideBalance: true,
        disclaimer: projectId ? undefined : (
          <span>WalletConnect pairing is unavailable. Use a browser wallet on {network.name} or choose Coinbase Wallet.</span>
        ),
      }}
    >
      {requested && <OpenPicker closed={closed} />}
    </ConnectKitProvider>
  )
}
