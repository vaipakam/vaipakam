import { useCopy } from '../../shared/copy/useCopy';
import { ReadState } from '../../shared/positions/PositionSections';
import { useOwnRead } from '../../shared/reads/useOwnRead';
import { tokenAmount, type TokenMetaMap } from '../../shared/reads/tokens';
import { INSTRUCTION_REPAY_AT_DUE, readStanding, reserveFacts, type StandingPlan } from '../../shared/runYourself/standing';
import type { SupportedChain } from '../../chain/chains';
import { Fact, Facts } from './Facts';
import { RunnerPostureLine } from './RunnerPostureLine';

type Hex = `0x${string}`;

/** Whether the borrowing carries anything this card states: an instruction
 *  set, or a reserve with something in it. */
export function hasStanding(p: StandingPlan | null): p is StandingPlan {
  return p !== null && (p.payInterest || p.repayAtDue || p.topUpSet || p.paymentReserve > 0n || p.collateralReserve > 0n);
}

/**
 * #4582 — the borrowing's standing instructions as facts: whether the
 * platform's automatic runner for them is switched on here, what each
 * reserve holds, what the protocol's plan would move from it now, and every
 * step the plan skips because a reserve is short or empty, with the
 * shortfall where the protocol states one. Every figure is the plan's own
 * (`getBorrowingReserve`, read for the borrowing's owner at one block); a
 * figure the protocol does not give is said to be not given.
 */
export function StandingReserveCard({ loanId, chain, meta }: { loanId: bigint; chain: SupportedChain; meta: TokenMetaMap | null }) {
  const diamond = chain.diamondAddress as Hex;
  // The same read the run-it-yourself card keys, so both show one block.
  const read = useOwnRead(['position', 'standing', diamond, loanId.toString()], (c) => readStanding(c, diamond, loanId), { perBlock: true });
  if (read.state !== 'failed' && !hasStanding(read.data?.plan ?? null)) return null;
  return (
    <ReadState read={read}>
      {(r) => (hasStanding(r.plan) ? <ReserveFacts plan={r.plan} meta={meta} /> : null)}
    </ReadState>
  );
}

function ReserveFacts({ plan, meta }: { plan: StandingPlan; meta: TokenMetaMap | null }) {
  const { text, format } = useCopy();
  const f = reserveFacts(plan);
  const amount = (asset: Hex, v: bigint) => tokenAmount(v, asset, meta, format);
  const unknown = text('receipt.unknown');
  const none = text('runYourself.reserveNothingNow');
  return (
    <Facts
      title={text('runYourself.reserveTitle')}
      id="position-standing-reserves"
      testId="position-standing-reserves"
      lead={
        <>
          <RunnerPostureLine pass="standingInstructions" />
          <p className="tier-b">{text('runYourself.reserveOwner')}</p>
        </>
      }
      foot={
        <>
          {f.paymentShort.map((s) => (
            <p key={`p${s.loanId}`} className="tier-a notice-warn" data-testid="standing-reserve-short" data-loan={s.loanId.toString()}>
              {s.missing !== null
                ? format('runYourself.reserveShortBy', { id: s.loanId.toString(), amount: amount(f.paymentAsset, s.missing) })
                : format(s.kind === INSTRUCTION_REPAY_AT_DUE ? 'runYourself.reserveEmptyRepayment' : 'runYourself.reserveEmptyInterest', { id: s.loanId.toString() })}
            </p>
          ))}
          {f.topUpEmpty.map((id) => (
            <p key={`t${id}`} className="tier-a notice-warn" data-testid="standing-reserve-topup-empty" data-loan={id.toString()}>
              {format('runYourself.reserveTopUpEmpty', { id: id.toString() })}
            </p>
          ))}
          {plan.payInterest && <p className="tier-b">{text('runYourself.reserveInterestPart')}</p>}
          <p className="tier-b">{text('runYourself.reserveLaterUnknown')}</p>
        </>
      }
    >
      <Fact label={text('runYourself.reservePayment')} value={amount(f.paymentAsset, f.paymentReserve)} unknown={unknown} binding />
      <Fact label={text('runYourself.reservePaymentsNow')} value={f.paymentsNow === 0n ? none : amount(f.paymentAsset, f.paymentsNow)} unknown={unknown} />
      <Fact label={text('runYourself.reserveCollateral')} value={amount(f.collateralAsset, f.collateralReserve)} unknown={unknown} binding />
      <Fact label={text('runYourself.reserveTopUpsNow')} value={f.topUpsNow === 0n ? none : amount(f.collateralAsset, f.topUpsNow)} unknown={unknown} />
    </Facts>
  );
}
