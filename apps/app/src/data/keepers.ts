/**
 * Keeper permissions (Phase 6) — the master switch and the per-keeper
 * action whitelist the contracts enforce for a keeper acting for a
 * user. Both are strictly OPT-IN (defaults off); a keeper can never
 * receive funds.
 *
 * Two bits can still be granted (LibVaipakam.KEEPER_ACTION_ALL = 0x140),
 * and both are account-scoped, so no per-loan switch gates either:
 *   - LOCK_VAULT 0x100: lock the owner's protected account when the owner
 *     sends LOCK from the linked chat (ProtectedAccountFacet.lockVaultFor).
 *     app offers this one.
 *   - SIGNED_FILL 0x40: fill standing lending offers that ask for a keeper.
 *     It gates the lender-intent surface app does not have, so app never
 *     offers it; a keeper holding it keeps it on save (extraBitsNote).
 * Every loan-lifecycle bit is retired: early close (0x08) and the offset
 * completion (0x02) became the holder's own steps (K1); the listing (0x04)
 * and the sale completion (0x01) became the holder's own sale instruction
 * (K2); the in-place extension (0x20) and the relend of repaid money (0x80)
 * need no keeper since K3 (#3934): an agreed extension may be run by
 * anyone, and the relend is the owner's own setting. A keeper that still
 * holds a retired bit is told so (RETIRED_ACTIONS_MASK), and a save drops
 * it. Since no loan-keyed action remains, app shows no per-loan keeper
 * switch any more.
 */
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import { DIAMOND_ABI_VIEM } from '../contracts/diamond';
import { useActiveChain } from '../chain/useActiveChain';
import { copy } from '../content/copy';
import { signalAware } from '../chain/railHealth';

export interface KeeperActionDef {
  bit: number;
  label: string;
  /** Display line for whose loans the action drives. */
  side: string;
  blurb: string;
}

/** Bits mirror LibVaipakam.KEEPER_ACTION_*; strings live in
 *  copy.keepers.actions under the SAME keys, so neither side can
 *  drift by reordering. Display order: borrower actions first.
 *
 *  A FUNCTION, not a module constant: spreading the copy proxy at
 *  module scope would freeze the import-time language (Codex #1309
 *  r3) — calling per render re-reads through the i18n-aware proxy. */
export const KEEPER_ACTIONS = (): KeeperActionDef[] => [
  { bit: 0x100, ...copy.keepers.actions.lock },
];

/** Bits a keeper may still HOLD from before that no contract path reads
 *  any more: COMPLETE_LOAN_SALE 0x01, COMPLETE_OFFSET 0x02,
 *  INIT_EARLY_WITHDRAW 0x04, INIT_PRECLOSE 0x08, EXTEND 0x20 and
 *  AUTO_ROLL 0x80 (K3, #3934). None can be granted now (each is outside
 *  LibVaipakam.KEEPER_ACTION_ALL = 0x140, so a grant reverts); a keeper
 *  holding one can do nothing with it, and a save drops it. */
export const RETIRED_ACTIONS_MASK = 0x0f | 0x20 | 0x80;

/** Sum of the bits app exposes (language-independent, so a real
 *  constant is fine). */
export const EXPOSED_ACTIONS_MASK = KEEPER_ACTIONS().reduce(
  (m, a) => m | a.bit,
  0,
);

/** Contract cap on whitelist size (LibVaipakam.MAX_APPROVED_KEEPERS). */
export const MAX_APPROVED_KEEPERS = 5;

export interface KeeperEntry {
  keeper: `0x${string}`;
  /** Raw on-chain mask; null when the read FAILED — an entry whose
   *  mask is unknown must never be edited (writing a synthesized
   *  default would silently overwrite real permissions). */
  actions: number | null;
}

export interface KeeperConfig {
  enabled: boolean;
  keepers: KeeperEntry[];
}

export function useKeeperConfig() {
  const { readChain, address } = useActiveChain();
  const readClient = usePublicClient({ chainId: readChain.chainId });

  return useQuery({
    queryKey: ['keeperConfig', readChain.chainId, address?.toLowerCase()],
    enabled: Boolean(readClient) && Boolean(address),
    // RPC read-diet PR A — receipt-patched own-wallet state; the
    // stretched net only delays the (harmless) reconcile (§4.1.2).
    refetchInterval: signalAware(60_000),
    queryFn: async (): Promise<KeeperConfig> => {
      const diamond = readChain.diamondAddress;
      const [enabled, list] = await Promise.all([
        readClient!.readContract({
          address: diamond,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'getKeeperAccess',
          args: [address!],
        }) as Promise<boolean>,
        readClient!.readContract({
          address: diamond,
          abi: DIAMOND_ABI_VIEM,
          functionName: 'getApprovedKeepers',
          args: [address!],
        }) as Promise<readonly `0x${string}`[]>,
      ]);
      const keepers = await Promise.all(
        list.map(async (keeper): Promise<KeeperEntry> => {
          try {
            const actions = (await readClient!.readContract({
              address: diamond,
              abi: DIAMOND_ABI_VIEM,
              functionName: 'getKeeperActions',
              args: [address!, keeper],
            })) as number | bigint;
            return { keeper, actions: Number(actions) };
          } catch {
            return { keeper, actions: null };
          }
        }),
      );
      return { enabled, keepers };
    },
  });
}
