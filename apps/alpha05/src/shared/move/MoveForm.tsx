import { useEffect, useState, type FormEvent } from 'react';
import type { SupportedChain } from '../../chain/chains';
import type { OwnStateClient } from '../../chain/ownRail';
import { WITHDRAW } from '../collateral/takeBackReview';
import { useCopy, type CopyKey } from '../copy/useCopy';
import { checkTakeBack } from '../eligibility/takeBack';
import type { LiveLoanRow } from '../positions/model';
import { parseAmount } from '../post/postModel';
import { tokenAmount, type TokenMetaMap } from '../reads/tokens';
import { useStoredValue } from '../tx/txStore';
import { reviewIdentity } from '../ui/ActionFlow';
import { FormField } from '../ui/FormField';
import { Notice } from '../ui/Notice';
import { formatBps, shortAddress } from '../ui/format';
import { useWizard } from '../wizard/useWizard';
import { WizardButtons, WizardProgress, WizardStep, type WizardStepDef } from '../wizard/WizardParts';
import { firstOpenProblem } from '../wizard/wizardModel';
import { canGive, canTake } from './movable';
import { moveKind, parseBelow } from './movePlan';
import { readSaleCap, type MoveDraft } from './moveReview';

type Hex = `0x${string}`;

/** What the owner typed. Nothing is filled in for them. */
export interface MoveInput {
  from: string | null;
  to: string | null;
  amount: string;
  below: string;
}

const EMPTY: MoveInput = { from: null, to: null, amount: '', below: '' };

const STEPS: readonly WizardStepDef[] = [
  { id: 'from', name: 'move.stepFrom' },
  { id: 'to', name: 'move.stepTo' },
  { id: 'amount', name: 'move.stepAmount' },
];

interface MoveFormProps {
  flowKey: string;
  own: OwnStateClient;
  chain: SupportedChain;
  rows: readonly LiveLoanRow[];
  meta: TokenMetaMap | null;
  onReview: (d: MoveDraft) => void;
}

export function MoveForm({ flowKey, own, chain, rows, meta, onReview }: MoveFormProps) {
  const { text, format } = useCopy();
  const [stored, setStored] = useStoredValue<MoveInput>(`${flowKey}:input`);
  const input = stored ?? EMPTY;
  const set = (p: Partial<MoveInput>) => setStored({ ...input, ...p });
  const wizard = useWizard({ flowKey, identity: reviewIdentity(own), count: STEPS.length, fresh: stored === null, onCleared: () => setStored(null) });
  const [asked, setAsked] = useState<ReadonlySet<number>>(new Set());

  const givers = rows.filter(canGive);
  const from = givers.find((r) => r.loan.id.toString() === input.from)?.loan ?? null;
  const takers = rows.filter((r) => canTake(r) && r.loan.id.toString() !== input.from);
  const to = takers.find((r) => r.loan.id.toString() === input.to)?.loan ?? null;
  const kind = from && to ? moveKind(from, to) : null;

  const limitKey = from ? `${chain.chainId}:${from.id}` : null;
  const [limit, setLimit] = useState<{ key: string; max: bigint | null } | null>(null);
  const [cap, setCap] = useState<number | null | undefined>(undefined);
  useEffect(() => {
    if (limitKey === null || input.from === null) return;
    let live = true;
    own
      .read((c) => c.readContract({ address: chain.diamondAddress, abi: WITHDRAW, functionName: 'calculateMaxWithdrawable', args: [BigInt(input.from!)] }) as Promise<bigint>)
      .then(
        (x) => live && setLimit({ key: limitKey, max: x.value }),
        () => live && setLimit({ key: limitKey, max: null }),
      );
    return () => {
      live = false;
    };
  }, [own, chain.diamondAddress, limitKey, input.from]);
  useEffect(() => {
    let live = true;
    own.read((c) => readSaleCap(c, chain.diamondAddress)).then(
      (x) => live && setCap(x.value),
      () => live && setCap(null),
    );
    return () => {
      live = false;
    };
  }, [own, chain.diamondAddress]);
  const max = limit !== null && limit.key === limitKey ? limit.max : undefined;

  const m = from ? meta?.[from.collateralAsset.toLowerCase()] : undefined;
  const decimals = m?.decimals ?? null;
  const symbol = from ? (m?.symbol ?? shortAddress(from.collateralAsset)) : '';
  const amountOf = (asset: Hex, v: bigint) => tokenAmount(v, asset, meta, format);

  const parsed = decimals === null ? null : parseAmount(input.amount, decimals);
  const amountError = (() => {
    if (decimals === null) return text('takeBack.decimalsUnread');
    if (!parsed?.ok) {
      if (parsed?.error === 'invalid') return text('request.errInvalid');
      if (parsed?.error === 'empty' || parsed?.error === 'zero') return text('move.amountZero');
      return format('request.errDecimals', { symbol, decimals: String(decimals) });
    }
    const check = checkTakeBack(parsed.value, max ?? null);
    return check.ok ? null : check.why === 'zero' ? text('move.amountZero') : format('takeBack.overLimit', { max: amountOf(from!.collateralAsset, max ?? 0n) });
  })();
  const below = parseBelow(input.below, cap ?? null);
  const belowError = below.ok ? null : below.error === 'empty' ? text('move.belowEmpty') : below.error === 'over' ? format('move.belowOver', { cap: formatBps(BigInt(cap ?? 0)) }) : text('request.errInvalid');

  const stepOk = [from !== null, to !== null && kind !== 'lending', amountError === null && (kind !== 'repay' || below.ok)];
  const shows = (step: number) => asked.has(step);
  const review = () => {
    setAsked(new Set([0, 1, 2]));
    const open = firstOpenProblem(stepOk);
    if (open !== null) {
      if (!wizard.onePage) wizard.goTo(open);
      return;
    }
    if (!from || !to || !parsed?.ok) return;
    wizard.markReviewed();
    onReview({ from: from.id, to: to.id, amount: parsed.value, belowBps: kind === 'repay' && below.ok ? below.bps : null });
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (wizard.last) return review();
    setAsked((s) => new Set([...s, wizard.step]));
    if (stepOk[wizard.step]) wizard.next();
  };

  const pick = (name: 'from' | 'to', legend: CopyKey, list: readonly LiveLoanRow[], missing: boolean) => (
    <fieldset className="choice-group" data-testid={`move-${name}`}>
      <legend>{text(legend)}</legend>
      {list.map(({ loan }) => (
        <label key={loan.id.toString()} className="choice">
          <input
            type="radio"
            name={`move-${name}`}
            value={loan.id.toString()}
            checked={input[name] === loan.id.toString()}
            onChange={() => set(name === 'from' ? { from: loan.id.toString(), ...(input.to === loan.id.toString() ? { to: null } : {}) } : { to: loan.id.toString() })}
          />
          <span>
            {format('move.option', { id: loan.id.toString(), collateral: amountOf(loan.collateralAsset, loan.collateralAmount), principal: amountOf(loan.principalAsset, loan.principal) })}
          </span>
        </label>
      ))}
      {missing && (
        <p className="tier-a field-error" role="alert">
          {text('move.pickOne')}
        </p>
      )}
    </fieldset>
  );

  return (
    <form className="request-form" onSubmit={submit} noValidate data-testid="move-form">
      {wizard.cleared && (
        <Notice tone="warn" tier="A">
          <span data-testid="wizard-cleared">{text('wizard.cleared')}</span>
        </Notice>
      )}
      <WizardProgress wizard={wizard} steps={STEPS} />
      <WizardStep wizard={wizard} index={0} steps={STEPS} summaryKey="move.fromSummary" whyKey="move.why">
        {pick('from', 'move.fromLegend', givers, shows(0) && from === null)}
      </WizardStep>
      <WizardStep wizard={wizard} index={1} steps={STEPS} summaryKey="move.toSummary" whyKey="move.why">
        {pick('to', 'move.toLegend', takers, shows(1) && to === null)}
        {kind !== null && (
          <p className="tier-a" data-testid="move-kind">
            {text(kind === 'add' ? 'move.kindAdd' : kind === 'repay' ? 'move.kindRepay' : 'move.lendingToken')}
          </p>
        )}
      </WizardStep>
      <WizardStep wizard={wizard} index={2} steps={STEPS} summaryKey="move.amountSummary" whyKey="move.why">
        {from === null ? (
          <p className="tier-b">{text('move.pickOne')}</p>
        ) : (
          <FormField
            label={format('move.amountLabel', { symbol, id: from.id.toString() })}
            hint={typeof max === 'bigint' ? format('takeBack.amountHint', { max: amountOf(from.collateralAsset, max) }) : text('takeBack.amountHintUnread')}
            error={decimals === null || shows(2) || (input.amount !== '' && !(parsed && !parsed.ok && parsed.error === 'zero')) ? amountError : null}
          >
            {({ id, describedBy, invalid }) => (
              <input id={id} inputMode="decimal" autoComplete="off" aria-describedby={describedBy} aria-invalid={invalid} value={input.amount} disabled={decimals === null} onChange={(e) => set({ amount: e.target.value })} data-testid="move-amount" />
            )}
          </FormField>
        )}
        {kind === 'repay' && (
          <FormField
            label={text('move.belowLabel')}
            hint={typeof cap === 'number' ? format('move.belowHint', { cap: formatBps(BigInt(cap)) }) : text('move.belowHintUnread')}
            error={shows(2) || input.below !== '' ? belowError : null}
          >
            {({ id, describedBy, invalid }) => (
              <input id={id} inputMode="decimal" autoComplete="off" aria-describedby={describedBy} aria-invalid={invalid} value={input.below} onChange={(e) => set({ below: e.target.value })} data-testid="move-below" />
            )}
          </FormField>
        )}
      </WizardStep>
      <WizardButtons wizard={wizard} reviewLabel={text('takeBack.review')} reviewDisabled={false} onBackToReview={review} cancelLabel={text('move.clear')} onCancel={() => setStored(null)} />
    </form>
  );
}
