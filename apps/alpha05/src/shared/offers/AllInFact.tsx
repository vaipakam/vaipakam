/**
 * #4444 — the "All in" line on an offer's detail page, shown when the
 * connected wallet would be the borrower: the offer's own amount, rate and
 * term, and today's list fee for them (a fee discount can only lower it).
 */
import { useCopy } from '../copy/useCopy';
import { readText } from '../receipt/types';
import { exactTokenAmount, tokenAmount, type TokenMetaMap } from '../reads/tokens';
import { useOwnRead } from '../reads/useOwnRead';
import { Icon } from '../ui/Icon';
import { roleTerms, type StoredOffer } from './acceptTerms';
import { allInRow } from './allInRow';
import { lifFeeOf, readLifTerms } from './initiationFee';
import { interestAtDue } from './model';
import { offerTermNow } from '@vaipakam/lib/dueBy';

type Hex = `0x${string}`;

export function AllInFact({ offer: o, diamond, meta }: { offer: StoredOffer; diamond: Hex; meta: TokenMetaMap | null }) {
  const copy = useCopy();
  const { text, format } = copy;
  const lif = useOwnRead(['lifTerms', diamond], (c) => readLifTerms(c, diamond));
  // Nothing is shown while the first read is in flight; a failed read is
  // stated as a fee that could not be read, never as a figure.
  if (lif.state !== 'ready' && lif.state !== 'failed') return null;
  const { amount, rateBps } = roleTerms(o);
  const terms = lif.state === 'ready' ? lif.data : null;
  const row = allInRow(
    {
      amount,
      interest: interestAtDue(amount, rateBps, BigInt(offerTermNow(o))),
      fee: terms === null ? null : lifFeeOf(amount, terms, BigInt(offerTermNow(o))),
      termDays: BigInt(offerTermNow(o)),
      rateBps,
      feeBasis: 'list',
      proRata: !o.useFullTermInterest,
      partialRepay: o.allowsPartialRepay,
    },
    (v, exact) => (exact ? exactTokenAmount(v, o.lendingAsset, meta, format) : tokenAmount(v, o.lendingAsset, meta, format)),
    copy,
  );
  const unknown = row.value.kind === 'unknown';
  return (
    <>
      <dt className="tier-a">{row.label}</dt>
      <dd className={unknown ? 'value-unknown' : undefined} data-testid="offer-all-in">
        {unknown && <Icon meaning="unknown" size={16} />}
        {row.value.kind === 'unknown' ? `${text('receipt.unknown')}: ${row.value.why}` : row.value.kind === 'text' ? row.value.text : null}
        {row.note !== undefined && <span className="receipt-note tier-a">{readText(row.note, false)}</span>}
        {row.sum && (
          <details className="receipt-sum">
            <summary>{row.sum.label}</summary>
            {row.sum.body.map((b) => (
              <p key={readText(b, false)}>{readText(b, false)}</p>
            ))}
          </details>
        )}
      </dd>
    </>
  );
}
