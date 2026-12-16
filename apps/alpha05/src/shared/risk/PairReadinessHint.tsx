import { useEffect, useRef } from 'react';
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../copy/useCopy';
import { WhyLink } from '../help/WhyLink';
import type { TokenMetaMap } from '../reads/tokenMeta';
import { useOwnRead } from '../reads/useOwnRead';
import { useStoredValue, useTxStore } from '../tx/txStore';
import { reviewIdentity } from '../ui/ActionFlow';
import { formatUtc, shortAddress } from '../ui/format';
import { erc20Pair, pairName, readRiskStatus, RISK_ACCESS_ABI } from './riskAccess';
import { RiskStepFlow } from './RiskAccessStep';

type Hex = `0x${string}`;

/** Shows known setup or waiting time while assets are still being chosen. The
 * offer or request review continues to check the actual terms before signing. */
export function PairReadinessHint({ chain, own, lending, collateral, meta }: {
  chain: SupportedChain;
  own: OwnStateClient;
  lending: Hex;
  collateral: Hex;
  meta: TokenMetaMap | null;
}) {
  const { text, format } = useCopy();
  const diamond = chain.diamondAddress;
  const pair = erc20Pair(lending, collateral);
  const pairKey = pairName(pair);
  const flowKey = `pair-agreement:${reviewIdentity(own)}:${diamond.toLowerCase()}:${pairKey}`;
  const [agreementOpen, setAgreementOpen] = useStoredValue<true>(`${flowKey}:open`);
  const store = useTxStore();
  const dialog = useRef<HTMLDialogElement>(null);
  const notice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = dialog.current;
    if (agreementOpen && el && !el.open) el.showModal();
  }, [agreementOpen, flowKey]);
  const read = useOwnRead(['pair-readiness', diamond, pairKey], async (client) => {
    const risk = await readRiskStatus(client, diamond, own.account, 'pair-consent', { kind: 'pair', pair });
    const agreementAt = risk.pending && risk.required === 2 && risk.effective >= risk.required
      ? await client.readContract({
          address: diamond,
          abi: RISK_ACCESS_ABI,
          functionName: 'getPairConsentUnlockAt',
          args: [own.account, pair],
          blockNumber: risk.blockNumber,
        }) as bigint
      : null;
    return { risk, agreementAt };
  });

  if (agreementOpen) {
    const symbol = (asset: Hex) => meta?.[asset.toLowerCase()]?.symbol ?? shortAddress(asset);
    const close = () => {
      dialog.current?.close();
      setAgreementOpen(null);
      read.refetch();
      requestAnimationFrame(() => notice.current?.focus());
    };
    return (
      <dialog
        key={flowKey}
        ref={dialog}
        className="terms-prompt pair-agreement-dialog"
        aria-label={text('risk.reviewPairAgreement')}
        onCancel={(event) => {
          event.preventDefault();
          const { kind } = store.get(`${flowKey}.risk`).phase;
          if (kind !== 'signing' && kind !== 'submitted' && kind !== 'mined') close();
        }}
      >
        <RiskStepFlow
          chain={chain}
          own={own}
          need="pair-consent"
          source={{ kind: 'pair', pair }}
          pairLabel={format('risk.pairName', { lend: symbol(lending), coll: symbol(collateral) })}
          flowKey={flowKey}
          earlyAgreement
          onBack={close}
        />
      </dialog>
    );
  }

  if (read.error !== null) {
    return (
      <div className="pair-readiness tier-a" role="status" data-testid="pair-readiness">
        {text('risk.earlyUnavailable')}{' '}
        <button type="button" className="link" disabled={read.refreshing} onClick={read.refetch}>
          {text('consent.retry')}
        </button>
      </div>
    );
  }
  if (read.state !== 'ready' || read.data === null) return null;
  const { risk, agreementAt } = read.data;
  if (!risk.gateOn) return null;

  if (risk.effective < risk.required) {
    const waiting = !risk.stale && risk.held >= risk.required && risk.unlockAt > risk.chainNow;
    return (
      <div className="pair-readiness" data-testid="pair-readiness">
        {waiting
          ? <WhyLink summaryKey="risk.earlyLevelWait" detailKey="risk.why" vars={{ when: formatUtc(risk.unlockAt) }} />
          : <WhyLink summaryKey="risk.earlyLevel" detailKey="risk.why" />}
      </div>
    );
  }

  if (risk.required !== 2 || risk.inEffect) return null;
  if (risk.pending) {
    return (
      <div className="pair-readiness" data-testid="pair-readiness" ref={notice} tabIndex={-1}>
        {agreementAt === null
          ? <WhyLink summaryKey="risk.waitPairUnknown" detailKey="risk.why" />
          : <WhyLink summaryKey="risk.earlyPairWait" detailKey="risk.why" vars={{ when: formatUtc(agreementAt) }} />}
      </div>
    );
  }
  return (
    <div className="pair-readiness" data-testid="pair-readiness" ref={notice} tabIndex={-1}>
      <WhyLink summaryKey="risk.earlyPair" detailKey="risk.why" />
      <button type="button" className="link pair-agreement-open" aria-haspopup="dialog" onClick={() => setAgreementOpen(true)}>
        {text('risk.reviewPairAgreement')}
      </button>
    </div>
  );
}
