/**
 * #4537 A4 — what the loan page's basket top-up card reads, at one block.
 * The read itself and the receipt parsers are the shared ones
 * (`@vaipakam/lib/basketTopUpRead`, the same alpha05 reads); the rule for
 * which step is open is `@vaipakam/lib/basketTopUp`. This file only binds
 * the read to the connected wallet and its refresh.
 *
 * A read that fails is an unknown (`data` undefined, or a `null` field),
 * never a guess.
 */
import { useQuery } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import type { Address, PublicClient } from 'viem';
import { readBasketTopUp } from '@vaipakam/lib/basketTopUpRead';
import { useActiveChain } from '../chain/useActiveChain';
import { signalAware } from '../chain/railHealth';
import { freshData } from '../lib/freshData';

export {
  collateralFunded,
  collateralWithdrawn,
  readBasketTopUp,
  reserveLegSet,
  topUpCalls,
  topUpCleared,
  topUpFund,
  topUpLevelsSet,
  type BasketTopUpRead,
} from '@vaipakam/lib/basketTopUpRead';

const REFRESH_MS = 30_000;

/** The card's read for the connected wallet. */
export function useBasketTopUp(args: {
  loanId: number;
  holdsBorrowerPosition: boolean;
  active: boolean;
  lendingAsset: Address;
}) {
  const { readChain, address } = useActiveChain();
  const client = usePublicClient({ chainId: readChain.chainId });
  const q = useQuery({
    queryKey: ['basketTopUp', readChain.chainId, args.loanId, address?.toLowerCase(), args.holdsBorrowerPosition, args.active],
    enabled: Boolean(address) && Boolean(client),
    refetchInterval: signalAware(REFRESH_MS),
    queryFn: () =>
      readBasketTopUp(
        { client: client as PublicClient, diamond: readChain.diamondAddress as Address },
        {
          loanId: BigInt(args.loanId),
          wallet: address as Address,
          holdsBorrowerPosition: args.holdsBorrowerPosition,
          active: args.active,
          lendingAsset: args.lendingAsset,
        },
      ),
  });
  return { ...q, data: freshData(q) };
}
