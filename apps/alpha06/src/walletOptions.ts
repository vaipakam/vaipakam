import { http } from 'wagmi'
import { coinbaseWallet, injected, safe, walletConnect } from 'wagmi/connectors'
import { chains, network } from './chains.ts'

export const projectId = import.meta.env.VITE_WALLETCONNECT_PROJECT_ID?.trim() || ''
const appName = 'Vaipakam'
const appUrl = location.origin
const appIcon = appUrl + '/mark.svg'
const appDescription = 'Fixed-rate lending and borrowing on ' + network.name + '.'
export const framed = window.parent !== window
export const options = {
  appName,
  appUrl,
  appIcon,
  appDescription,
  chains,
  transports: { 84532:http(),421614:http(),97:http() },
  walletConnectProjectId: projectId,
  enableAaveAccount: false,
  ssr: false,
  connectors: [
    // EIP-6963 supplies named extensions. Keep a fallback for legacy browsers,
    // without listening twice to the same injected MetaMask provider.
    ...('ethereum' in window ? [injected()] : projectId ? [injected({ target: 'metaMask' })] : []),
    coinbaseWallet({ appName, appLogoUrl: appIcon, preference: { options: 'all', telemetry: false } }),
    ...(projectId
      ? [
          walletConnect({
            projectId,
            showQrModal: false,
            telemetryEnabled: false,
            metadata: {
              name: appName,
              url: appUrl,
              icons: [appIcon],
              description: appDescription,
              redirect: { universal: appUrl },
            },
          }),
        ]
      : []),
    ...(framed
      ? [safe({ allowedDomains: [/^https:\/\/app\.safe\.global$/], shimDisconnect: true, unstable_getInfoTimeout: 3000 })]
      : []),
  ],
}
