/**
 * #4064 — when the app offers vault protection. The rule is the shared one in
 * `@vaipakam/lib/protectionPrompt`, so this app and alpha05 cannot drift; this
 * module only feeds it what this app reads.
 *
 * - The offer rides the FIRST deposit: the one made while the wallet has no
 *   vault yet (the deposit creates it). A vault emptied later is not a first
 *   deposit.
 * - The one later reminder shows on the Vault page once the vault's value is
 *   known to be at or above the threshold, and never again for that wallet
 *   and network once it has shown. Protection stays a choice (VLT-460).
 *
 * The vault's value is the protocol's own numeraire value of each ERC-20 row
 * the Vault page lists, collateral leg (rounded down). An illiquid token
 * counts as nothing, as the protocol values it. A token whose class or value
 * could not be read, a price the protocol distrusts, or an asset list read
 * only in part makes the sum a lower bound: a lower bound at or above the
 * threshold still proves the vault is worth at least that much, and below it
 * the value is unknown, so no reminder fires on a figure the app cannot back.
 */
import { useQuery } from '@tanstack/react-query';
import type { PublicClient } from 'viem';
import { usePublicClient } from 'wagmi';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import { LIQUIDITY_ANSWER, liquidNow } from '@vaipakam/lib/liquidityAnswer';
import {
  offerProtectionAtDeposit,
  PROTECTION_REMINDER_THRESHOLD_NUMERAIRE,
  showProtectionReminder,
} from '@vaipakam/lib/protectionPrompt';
import { useActiveChain } from '../chain/useActiveChain';
import type { VaultAssetRow } from './vault';

export { offerProtectionAtDeposit, showProtectionReminder, PROTECTION_REMINDER_THRESHOLD_NUMERAIRE };

type Hex = `0x${string}`;

/** One row's value as read: a 1e18 numeraire figure, or null when it could
 *  not be read or the protocol would not stand behind one. */
export type RowValue = bigint | null;

/**
 * The vault's value for the reminder rule: the sum when every part is known,
 * the sum when an incomplete sum already reaches the threshold (a proven
 * floor), and null otherwise.
 */
export function vaultValueForReminder(values: readonly RowValue[], listComplete: boolean): bigint | null {
  let sum = 0n;
  let complete = listComplete;
  for (const v of values) {
    if (v === null) complete = false;
    else sum += v;
  }
  if (complete || sum >= PROTECTION_REMINDER_THRESHOLD_NUMERAIRE) return sum;
  return null;
}

/** The browser key recording that the reminder has shown for this wallet on
 *  this network. Under the `vaipakam.` prefix, so "Delete my data" clears it. */
export function reminderKey(chainId: number, account: Hex): string {
  return `vaipakam.protectionReminderShown:${chainId}:${account.toLowerCase()}`;
}

/** Whether the reminder has shown for this wallet and network. A storage
 *  that cannot be read counts as shown, so the reminder never repeats
 *  because the browser forgot it. */
export function reminderShown(storage: Pick<Storage, 'getItem'> | null, chainId: number, account: Hex): boolean {
  if (storage === null) return true;
  try {
    return storage.getItem(reminderKey(chainId, account)) !== null;
  } catch {
    return true;
  }
}

/** Records that the reminder has shown. A failed write is dropped: the
 *  reminder may then show once more in another session, never more often. */
export function markReminderShown(storage: Pick<Storage, 'setItem'> | null, chainId: number, account: Hex, at: number): void {
  if (storage === null) return;
  try {
    storage.setItem(reminderKey(chainId, account), String(at));
  } catch {
    /* dropped, see above */
  }
}

/** The browser's local storage, or null where it cannot be reached. */
export function browserStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** `OracleFacet.PriceStatus` position 2: the price sources disagree. */
const PRICE_DISTRUSTED = 2;

/**
 * One row's numeraire value by the protocol's own rule: a distrusted price is
 * unknown, an illiquid asset is worth nothing, a liquid one is valued by
 * `getNumeraireValue` (collateral leg). Any failed read is unknown, never
 * zero.
 */
export async function readRowValue(c: PublicClient, diamond: Hex, token: Hex, amount: bigint): Promise<RowValue> {
  if (amount === 0n) return 0n;
  try {
    const [status] = (await c.readContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getAssetPriceStatus',
      args: [token],
    })) as readonly [number, bigint, number];
    if (Number(status) === PRICE_DISTRUSTED) return null;
    const answer = await c.readContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: LIQUIDITY_ANSWER,
      args: [token],
    });
    const liquid = liquidNow(answer);
    if (liquid === null) return null;
    if (!liquid) return 0n;
    return (await c.readContract({
      address: diamond,
      abi: DIAMOND_ABI_VIEM,
      functionName: 'getNumeraireValue',
      args: [token, amount, false],
    })) as bigint;
  } catch {
    return null;
  }
}

/**
 * The reminder's value fact for the rows the Vault page already shows.
 * `listComplete` is false when the page itself says its list may be missing
 * balances (unreadable tokens, unscanned candidates, or position gaps).
 */
export function useVaultReminderValue(rows: readonly Pick<VaultAssetRow, 'token' | 'total'>[] | undefined, listComplete: boolean) {
  const { readChain, address } = useActiveChain();
  const publicClient = usePublicClient({ chainId: readChain.chainId });
  const key = (rows ?? []).map((r) => `${r.token.toLowerCase()}:${r.total.toString()}`).join(',');
  return useQuery({
    queryKey: ['protectionReminderValue', readChain.chainId, address?.toLowerCase(), key, listComplete],
    enabled: publicClient !== undefined && rows !== undefined && Boolean(address),
    staleTime: 60_000,
    // Prices move while balances stay put, and a failed read must be retried:
    // re-value once a minute while the page is open (the app turns off
    // window-focus refetching, and no balance change re-keys this query).
    refetchInterval: 60_000,
    queryFn: async () => {
      const values = await Promise.all(
        rows!.map((r) => readRowValue(publicClient!, readChain.diamondAddress, r.token, r.total)),
      );
      return vaultValueForReminder(values, listComplete);
    },
  });
}
