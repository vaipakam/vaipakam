/** One open offer in a list, with its cancellation. */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { usePublicClient } from 'wagmi';
import { copy } from '../content/copy';
import { useActiveChain } from '../chain/useActiveChain';
import { useDiamondWrite } from '../contracts/diamond';
import { ReviewReceipt } from './ReviewReceipt';
import { useTokenMeta } from '../contracts/erc20';
import { AssetType } from '../lib/types';
import { formatTokenAmount, shortAddress } from '../lib/format';
import { captureTxError } from '../lib/errors';
import { assertRowActionStillValid } from '../contracts/preflights';
import type { IndexedOffer } from '../data/indexer';
import { useMayCancelOffer } from '../data/offerHolder';
import { beginFlow } from '../chainOnly/walletReads';

export function OfferRow({ offer }: { offer: IndexedOffer }) {
  const isRental = offer.assetType !== AssetType.ERC20;
  const meta = useTokenMeta(isRental ? undefined : offer.lendingAsset);
  const { onSupportedChain, address, readChain } = useActiveChain();
  const publicClient = usePublicClient({ chainId: readChain.chainId });
  // #3744 — who may cancel follows the offer's position token, not its
  // creator, except that a refinance request stays its creator's: the
  // Diamond's own cancel answers it (`useMayCancelOffer`).
  const mayChange = useMayCancelOffer(offer.offerId);
  const isHolder = mayChange === true;
  const { write } = useDiamondWrite();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const amount = meta.data
    ? formatTokenAmount(offer.amountMax, meta.data.decimals)
    : '…';
  const isLending = offer.offerType === 0;
  const title = isRental
    ? `${copy.positions.offerRow.yourNftListing} · ${shortAddress(offer.lendingAsset)} #${offer.tokenId}`
    : `${isLending ? copy.positions.offerRow.yourLendingOffer : copy.positions.offerRow.yourBorrowRequest} · ${amount} ${meta.data?.symbol ?? ''}`;

  async function cancel() {
    const flow = beginFlow();
    setBusy(true);
    setError(null);
    try {
      // RPC read-diet PR A (§4.1.2) — blocking click-time preflight:
      // this list row refreshes at push latency, so simulate the exact
      // cancel before the wallet prompt (revert → inline reason,
      // transport trouble → fail open, the chain still enforces).
      if (publicClient && address) {
        await assertRowActionStillValid({
          publicClient,
          diamond: readChain.diamondAddress,
          account: address,
          functionName: 'cancelOffer',
          args: [BigInt(offer.offerId)],
        });
      }
      await write(flow, 'cancelOffer', [BigInt(offer.offerId)]);
      void queryClient.invalidateQueries({ queryKey: ['myOffers'] });
      void queryClient.invalidateQueries({ queryKey: ['activeOffers'] });
    } catch (err) {
      setError(captureTxError(err));
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  }

  const lockedStr = isRental
    ? copy.positions.offerRow.youNft(shortAddress(offer.lendingAsset), offer.tokenId)
    : `${amount} ${meta.data?.symbol ?? ''}`;

  return (
    <div>
      <div className="item-row">
        <span className="row-main">
          <span className="row-title">{title}</span>
          <br />
          <span className="row-sub">
            {copy.positions.offerRow.waitingAccept(offer.offerId)}
            {error ? (
              <>
                <br />
                <span style={{ color: 'var(--danger)' }}>{error}</span>
              </>
            ) : null}
          </span>
        </span>
        {!isHolder ? (
          <span className="badge badge-neutral">
            {mayChange === false ? copy.positions.offerRow.held : copy.positions.offerRow.holderUnread}
          </span>
        ) : (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={!onSupportedChain || busy}
            onClick={() => setConfirming((c) => !c)}
          >
            {copy.positions.offerRow.cancel}
          </button>
        )}
      </div>
      {isHolder && confirming ? (
        // Cancelling is a write like any other — it gets the same
        // six-row receipt before the wallet prompt (unlocks the
        // committed side and burns the offer's position NFT).
        <div className="card" style={{ marginTop: 8 }}>
          <ReviewReceipt
            data={{
              youReceive: copy.positions.offerRow.receiptUnlocked(lockedStr),
              youLock: copy.positions.offerRow.receiptNothing,
              youMayOwe: copy.positions.offerRow.receiptNothing,
              youCanLose: copy.positions.offerRow.receiptLose,
              fees: copy.positions.offerRow.receiptFees,
              whenThisEnds: copy.positions.offerRow.receiptEnds,
            }}
          />
          <div className="cluster" style={{ marginTop: 12 }}>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setConfirming(false)}
              disabled={busy}
            >
              {copy.positions.offerRow.keep}
            </button>
            <button
              type="button"
              className="btn btn-danger btn-sm"
              style={{ flex: 1 }}
              disabled={busy}
              onClick={() => void cancel()}
            >
              {busy
                ? copy.positions.offerRow.cancelling
                : copy.positions.offerRow.confirmCancel}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
