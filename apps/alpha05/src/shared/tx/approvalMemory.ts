/**
 * What this device asked the wallet to approve, kept from before the prompt
 * opens. A closed tab cannot put an approval back, and no chain read lists
 * every approval a wallet gave, so Settings › Approvals checks these too:
 * an approval left behind for a token no position names is still found. It
 * records what was ASKED, never that an approval stands; the page reads that
 * from the chain. No row is dropped for its age: an old approval may still
 * stand. Per wallet and network, on this device only.
 */
type Hex = `0x${string}`;

export interface AskedApproval {
  asset: Hex;
  /** One ERC-721 token; null for a token's allowance or a collection. */
  tokenId: string | null;
}

const keyOf = (chainId: number, account: Hex) => `alpha05.askedApprovals.${chainId}.${account.toLowerCase()}`;

function valid(x: unknown): x is AskedApproval {
  const a = x as Partial<AskedApproval> | null;
  return typeof a?.asset === 'string' && /^0x[0-9a-fA-F]{40}$/.test(a.asset) && (a.tokenId === null || (typeof a.tokenId === 'string' && /^\d{1,78}$/.test(a.tokenId)));
}

export function askedApprovals(chainId: number, account: Hex): AskedApproval[] {
  try {
    const list: unknown = JSON.parse(localStorage.getItem(keyOf(chainId, account)) ?? '[]');
    return Array.isArray(list) ? list.filter(valid) : [];
  } catch {
    return [];
  }
}

export function rememberApproval(chainId: number, account: Hex, asset: Hex, tokenId: bigint | null = null): void {
  const row: AskedApproval = { asset: asset.toLowerCase() as Hex, tokenId: tokenId === null ? null : tokenId.toString() };
  const rest = askedApprovals(chainId, account).filter((r) => r.asset.toLowerCase() !== row.asset || r.tokenId !== row.tokenId);
  try {
    localStorage.setItem(keyOf(chainId, account), JSON.stringify([row, ...rest]));
  } catch {
    // Storage is unavailable: the list falls back to the chain's own records.
  }
}
