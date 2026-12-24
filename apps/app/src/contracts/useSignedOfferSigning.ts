/**
 * SignedOffer EIP-712 signer (#1131 slice D) — the maker half of the
 * gasless order book. Mirrors `usePermit2Signing`'s idiom: a `sign`
 * function the ticket calls with the fully-built wire order; it asks
 * the wallet for ONE typed-data signature over the canonical domain
 * `{name: 'Vaipakam SignedOffer', version: '1', chainId,
 * verifyingContract: <diamond>}` (LibSignedOffer.sol / the indexer's
 * ingest gate both pin this exact shape) and returns the signature
 * ready for `POST /signed-offers`.
 *
 * Like the Permit2 hook, signing errors are NOT caught here — a wallet
 * that refuses EIP-712 throws out of `sign` and the ticket surfaces it
 * (there is no fallback: gasless posting IS the signature).
 */
import { useCallback } from 'react';
import type { Hex } from 'viem';
import { useWalletClient } from 'wagmi';
import { copy } from '../content/copy';
import { useActiveChain } from '../chain/useActiveChain';
import {
  SIGNED_OFFER_TYPES,
  signedOfferTypedMessage,
  type SignedOrderWire,
} from '../lib/signedOffer';
import { assertFiguresReadThroughWallet, type ReadGeneration } from '../chainOnly/walletReads';
import { orderOpeningRefusal } from './openingRule';
import { flowSettled } from '../chainOnly/standingApprovals';
import { approvalsUsed } from './approvalFlow';

export function useSignedOfferSigning() {
  const { address, walletChain } = useActiveChain();
  const { data: walletClient } = useWalletClient();

  const sign = useCallback(
    async (flow: ReadGeneration, order: SignedOrderWire): Promise<Hex> => {
      if (!address || !walletChain) throw new Error(copy.errors.walletNotConnected);
      if (!walletClient) throw new Error(copy.errors.walletClientUnavailable);
      // #4431 rule C — a signed offer opens the maker's side, so the copy
      // refuses one whose ERC-20 legs it cannot clear (the order's own fields).
      const refusal = orderOpeningRefusal(walletChain.chainId, order);
      if (refusal !== null) throw new Error(refusal);
      assertFiguresReadThroughWallet(walletClient, flow);
      const signature = await walletClient.signTypedData({
        account: address,
        domain: {
          name: 'Vaipakam SignedOffer',
          version: '1',
          chainId: walletChain.chainId,
          verifyingContract: walletChain.diamondAddress,
        },
        types: SIGNED_OFFER_TYPES,
        primaryType: 'SignedOffer',
        message: signedOfferTypedMessage(order),
      });
      // The order is the step's purpose: the approval it made for the order
      // stands by design, for the fill to draw (Codex #4636 r14), so a later
      // read-again records nothing of this step's.
      flowSettled(flow);
      approvalsUsed(flow);
      return signature;
    },
    [address, walletChain, walletClient],
  );

  const canSign = Boolean(walletClient) && Boolean(address) && Boolean(walletChain);

  return { sign, canSign };
}
