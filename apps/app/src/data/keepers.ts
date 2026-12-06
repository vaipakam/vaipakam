/**
 * Keeper approvals, read-only plus revoke (#3934 K3).
 *
 * No loan step this app offers reads a keeper permission any more: K1 made
 * the early close (0x08) and the offset completion (0x02) the holder's own,
 * K2 made the listing (0x04) and the sale completion (0x01) the holder's own
 * sale instruction, #3042 retired the refinance bit (0x10), and K3 opened
 * the in-place extension (0x20) to anyone under both sides' limits and
 * retired the roll bit (0x80) with it. So the
 * app grants nothing. It still lists the keepers a wallet approved earlier,
 * so they can be revoked and keeper access switched off, and it names a
 * retired bit as granting nothing. The bits it does not know (the
 * capital-deployment and vault-lock bits other surfaces use) are reported
 * as kept, never edited.
 */
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import { DIAMOND_ABI_VIEM } from '../contracts/diamond';
import { useActiveChain } from '../chain/useActiveChain';
import { signalAware } from '../chain/railHealth';

/** Bits that no contract path reads any more: COMPLETE_LOAN_SALE 0x01,
 *  COMPLETE_OFFSET 0x02, INIT_EARLY_WITHDRAW 0x04, INIT_PRECLOSE 0x08,
 *  REFINANCE 0x10, EXTEND 0x20 and AUTO_ROLL 0x80. A keeper holding one
 *  can do nothing with it, and the contracts refuse a new grant of it. */
export const RETIRED_ACTIONS_MASK = 0xbf;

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
