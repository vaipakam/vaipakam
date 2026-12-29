/**
 * #4973 — the signer's side of a payout step another wallet sends: what is
 * signed, in full, then a link to pass on. The payout is read again right
 * before the wallet opens, so the message states it as it stands.
 */
import { useState } from 'react';
import type { PublicClient } from 'viem';
import { useConfig } from 'wagmi';
import { safetyStepTypedData } from '@vaipakam/lib/safetyStep';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { copyText } from '../address/AddressBook';
import { useCopy } from '../copy/useCopy';
import { refusalFromError } from '../eligibility/refusal';
import { randomNonce } from '../desk/signedOrder';
import type { TokenMetaMap } from '../reads/tokens';
import { signTypedDataFor } from '../tx/walletGuard';
import { Notice } from '../ui/Notice';
import { formatUtc } from '../ui/format';
import { payoutStep, payoutStepLink, type PayoutStepAction, type SignedPayoutStep } from './payoutStep';
import { payoutWords } from './QueueAction';
import { queueClock, queueVerdict, readAccountQueue, readQueueRow, type PendingPayout } from './queue';

interface Props {
  id: bigint;
  action: PayoutStepAction;
  payout: PendingPayout;
  chain: SupportedChain;
  own: OwnStateClient;
  meta: TokenMetaMap | null;
  onClose: () => void;
}

const said = (p: PendingPayout) => [p.user, p.kind, p.asset, p.tokenId, p.amount, p.recipient].join(':').toLowerCase();

export function SignPayoutStep({ id, action, payout: p, chain, own, meta, onClose }: Props) {
  const copy = useCopy();
  const { text, format } = copy;
  const config = useConfig();
  const diamond = chain.diamondAddress;
  const [signed, setSigned] = useState<SignedPayoutStep | null>(null);
  const [refused, setRefused] = useState<string | null>(null);
  const [signing, setSigning] = useState(false);
  const [copied, setCopied] = useState(false);
  // What the reader agrees to is what the panel opened with.
  const [shown] = useState(p);

  const sign = async () => {
    setSigning(true);
    setRefused(null);
    try {
      const { queue, row, now } = await own
        .read(async (c: PublicClient) => {
          const block = await c.getBlock({ blockTag: 'latest' });
          const [queue, row] = await Promise.all([readAccountQueue(c, diamond, shown.user, block.number), readQueueRow(c, diamond, id, block.number)]);
          return { queue, row, now: Number(block.timestamp) };
        })
        .then((x) => x.value);
      const verdict = queueVerdict(action, queue, row, own.account, queueClock(queue, Date.now()), copy);
      if (verdict.state !== 'open') return setRefused(verdict.refusals[0]?.reason ?? text('queue.unread'));
      if (row.payout === null || said(row.payout) !== said(shown)) return setRefused(text('payoutStep.moved'));
      const step = payoutStep(action, id, row.payout, own.account, { chainId: chain.chainId, diamond, now, nonce: randomNonce() });
      const signature = await signTypedDataFor(config, chain.chainId, { account: own.account, ...safetyStepTypedData(step) } as never);
      setSigned({ ...step, signature });
    } catch (e) {
      setRefused(format('prove.refused', { reason: refusalFromError(e).reason }));
    } finally {
      setSigning(false);
    }
  };

  const link = signed === null ? null : payoutStepLink(signed);
  return (
    <div className="repay-loan" data-testid={`payout-step-sign-${id.toString()}`} data-action={action}>
      <p className="row-head">{text(action === 'cosign' ? 'payoutStep.signCosign' : 'payoutStep.signCancel')}</p>
      {link !== null && signed !== null ? (
        <>
          <p className="tier-a">{format('payoutStep.linkLead', { at: formatUtc(Number(signed.message.deadline)) })}</p>
          <textarea readOnly value={link} rows={4} aria-label={text('payoutStep.linkLabel')} data-testid="payout-step-link" onFocus={(e) => e.currentTarget.select()} />
          <p className="actions">
            <button type="button" className="btn" onClick={() => void copyText(link).then(setCopied)}>
              {text(copied ? 'book.copied' : 'book.copyLink')}
            </button>
          </p>
        </>
      ) : (
        <>
          <dl className="facts">
            <dt className="tier-a">{text('queue.rowPayout')}</dt>
            <dd>{payoutWords(shown, meta, format)(shown.amount, true)}</dd>
            <dt className="tier-a">{text('queue.rowDestination')}</dt>
            <dd>{shown.recipient}</dd>
            <dt className="tier-a">{text('queue.rowAccount')}</dt>
            <dd>{shown.user}</dd>
          </dl>
          <p className="tier-a">{text('payoutStep.signWhat')}</p>
          {refused !== null && (
            <Notice tone="danger" tier="A">
              {refused}
            </Notice>
          )}
          <p className="actions">
            <button type="button" className="btn btn-primary" disabled={signing} onClick={() => void sign()} data-testid="payout-step-sign">
              {signing ? text('prove.signing') : text('payoutStep.sign')}
            </button>
          </p>
        </>
      )}
      <p className="actions">
        <button type="button" className="btn" disabled={signing} onClick={onClose}>
          {text('payoutStep.close')}
        </button>
      </p>
    </div>
  );
}
