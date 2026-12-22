/**
 * #3721 — "Approved for transfer to …" on the loan page, for each position
 * token the connected wallet holds that carries a transfer approval, with a
 * one-tap removal.
 *
 * Facts only: who the approved address is, what it can do (move the position
 * at once, with what it is worth, since the position's payouts follow its
 * token) and when the approval ends. An approval that cannot be read is said
 * to be unread, never shown as none. No approval: nothing is shown.
 */
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { copy } from '../content/copy';
import { useActiveChain } from '../chain/useActiveChain';
import { useDiamondWrite } from '../contracts/diamond';
import { POSITION_NFT_ABI } from '../contracts/positionNft';
import { captureTxError } from '../lib/errors';
import { CopyAddress } from './CopyAddress';
import { positionApprovalQueryKey, usePositionApproval } from '../data/positionApproval';
import { beginFlow } from '../chainOnly/walletReads';

const ZERO = '0x0000000000000000000000000000000000000000' as const;

export function PositionApprovalNotice({
  tokenId,
  side,
  held,
}: {
  tokenId: string;
  side: 'lender' | 'borrower';
  /** True only when the connected wallet holds this token now. */
  held: boolean;
}) {
  const approval = usePositionApproval(tokenId, held);
  const { write } = useDiamondWrite();
  const { walletChain, readChain, onSupportedChain } = useActiveChain();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const a = copy.positions.details.approval;

  if (!held || approval === undefined || approval === null) return null;
  if (approval === 'unread') {
    return (
      <div className="banner banner-warn" role="status" data-testid={`position-approval-${side}`}>
        <span className="banner-body">{side === 'lender' ? a.lenderUnread : a.borrowerUnread}</span>
      </div>
    );
  }

  async function remove() {
    const flow = beginFlow();
    if (!walletChain) return;
    setBusy(true);
    setError(null);
    try {
      await write(flow, 'approve', [ZERO, BigInt(tokenId)], {
        target: { address: walletChain.positionNft.nft, abi: POSITION_NFT_ABI },
      });
      await queryClient.invalidateQueries({
        queryKey: positionApprovalQueryKey(readChain.chainId, tokenId),
      });
    } catch (err) {
      setError(captureTxError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="banner banner-warn" role="alert" data-testid={`position-approval-${side}`}>
      <div className="banner-body">
        <strong>{a.title}</strong>
        <p style={{ margin: '4px 0' }}>{side === 'lender' ? a.lenderApproved : a.borrowerApproved}</p>
        {/* The full address, so it can be checked character by character,
            and the copy chip beside it. */}
        <p className="mono" style={{ margin: '4px 0', overflowWrap: 'anywhere' }}>
          {approval}
        </p>
        <CopyAddress address={approval} />
        <p style={{ margin: '4px 0' }}>{a.whatItCanDo}</p>
        <p className="muted" style={{ margin: '4px 0' }}>
          {a.whenItEnds}
        </p>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busy || !onSupportedChain || !walletChain}
          onClick={() => void remove()}
        >
          {busy ? a.removing : a.remove}
        </button>
        {error ? (
          <p className="field-hint" style={{ color: 'var(--danger)', marginTop: 8 }}>
            {error}
          </p>
        ) : null}
      </div>
    </div>
  );
}
