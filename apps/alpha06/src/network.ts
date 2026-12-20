// Only verified deployments may supply market and transaction data.
const base = 'https://indexer.vaipakam.com'
const configured = import.meta.env?.VITE_INDEXER_ORIGIN
export const indexer = configured === base ? configured : base
export const supportedNetwork = !import.meta.env?.VITE_DEFAULT_CHAIN_ID ||
  import.meta.env.VITE_DEFAULT_CHAIN_ID === '84532'
