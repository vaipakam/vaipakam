/**
 * The one list of network names this Worker shows. Every message to an owner
 * names a network through `networkName`, and the Worker's chain table
 * (`env.ts`) takes its names from here too.
 */
const NETWORK_NAMES: Readonly<Record<number, string>> = {
  8453: 'Base',
  1: 'Ethereum',
  42161: 'Arbitrum',
  10: 'Optimism',
  1101: 'Polygon zkEVM',
  56: 'BNB Chain',
  137: 'Polygon',
  84532: 'Base Sepolia',
  11155111: 'Sepolia',
  421614: 'Arbitrum Sepolia',
  11155420: 'Optimism Sepolia',
  80002: 'Polygon Amoy',
  97: 'BNB Testnet',
};

/** The network's name, or its number for a network without one here. */
export function networkName(chainId: number): string {
  return NETWORK_NAMES[chainId] ?? String(chainId);
}
