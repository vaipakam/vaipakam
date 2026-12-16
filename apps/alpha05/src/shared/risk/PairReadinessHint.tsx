import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { useCopy } from '../copy/useCopy';
import { WhyLink } from '../help/WhyLink';
import { useOwnRead } from '../reads/useOwnRead';
import { formatUtc } from '../ui/format';
import { erc20Pair, pairName, readRiskStatus, RISK_ACCESS_ABI } from './riskAccess';

type Hex = `0x${string}`;

/** Shows known setup or waiting time while assets are still being chosen. The
 * offer or request review continues to check the actual terms before signing. */
export function PairReadinessHint({ chain, own, lending, collateral }: {
  chain: SupportedChain;
  own: OwnStateClient;
  lending: Hex;
  collateral: Hex;
}) {
  const { text } = useCopy();
  const diamond = chain.diamondAddress;
  const pair = erc20Pair(lending, collateral);
  const read = useOwnRead(['pair-readiness', diamond, pairName(pair)], async (client) => {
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
  return (
    <div className="pair-readiness" data-testid="pair-readiness">
      {agreementAt !== null && agreementAt > risk.chainNow
        ? <WhyLink summaryKey="risk.earlyPairWait" detailKey="risk.why" vars={{ when: formatUtc(agreementAt) }} />
        : <WhyLink summaryKey="risk.earlyPair" detailKey="risk.why" />}
    </div>
  );
}
