/**
 * #4534 step 3b — the reserve refill on a loan's page: the owner's signed rule
 * that lets free balance of the reserve's asset, in their own vault, join the
 * borrowing's collateral reserve when a top-up is due and the reserve falls
 * short. No token moves; the amount stops being free and becomes reserve.
 *
 * It states the rule as the owner's VAULT holds it (its limits, what is left
 * of the 24-hour most, when it can next run or why it cannot), the network's
 * switch when it is off, and what a run now would set aside. The borrowing's
 * owner signs a new rule after a review; everything the contract would refuse
 * is said first, and the call is dry-run before it is sent. The vault's owner
 * can end the rule at any time, whatever the switch, on the vault itself. The
 * two may be different wallets after an owner replacement.
 */
import { useState } from 'react';
import { usePublicClient, useWalletClient } from 'wagmi';
import { useQueryClient } from '@tanstack/react-query';
import type { Abi, Address, Log } from 'viem';
import { DIAMOND_ABI_VIEM } from '@vaipakam/contracts/abis';
import {
  effectiveLevels,
  endRefillCall,
  refillLive,
  refillOfferRefusals,
  refillRuleEnded,
  refillRuleRefusals,
  refillRuleSet,
  refillStatus,
  type RefillFacts,
} from '@vaipakam/lib/reserveRefillView';
import { reserveRefillArgs, type RefillRule } from '@vaipakam/lib/vaultFundingCommitment';
import { copy } from '../content/copy';
import { useActiveChain } from '../chain/useActiveChain';
import { beginFlow } from '../chainOnly/walletReads';
import { useDiamondWrite, useTermsBlockNonExitWrites } from '../contracts/diamond';
import { useTokenMeta } from '../contracts/erc20';
import { readTxValidUntil } from '../contracts/txDeadline';
import { signRefillProof } from '../contracts/vaultFundingProof';
import {
  EMPTY_REFILL_FORM,
  dueText,
  parseRefillForm,
  refusalText,
  statusText,
  useReserveRefill,
  type RefillForm,
} from '../data/reserveRefill';
import { captureTxError } from '../lib/errors';
import { formatDateTime, shortAddress } from '../lib/format';
import { AmountPrecisionHint } from './AmountPrecisionHint';
import { exactAmountText } from './AutoExtendCard';
import { ConfirmReceipt } from './ConfirmReceipt';
import { hfText } from './RefinanceCarryCard';

const same = (a: string | null | undefined, b: string | null | undefined) =>
  Boolean(a && b && a.toLowerCase() === b.toLowerCase());

export function ReserveRefillCard({
  loanId,
  holdsBorrower,
  active,
  erc20Pair,
  busy,
  setBusy,
}: {
  loanId: number;
  holdsBorrower: boolean;
  active: boolean;
  erc20Pair: boolean;
  busy: boolean;
  setBusy: (b: boolean) => void;
}) {
  const c = copy.reserveRefill;
  const { address } = useActiveChain();
  const q = useReserveRefill(loanId, active && erc20Pair && Boolean(address));
  if (!active || !erc20Pair || !address) return null;
  const state = q.data;
  if (state?.kind === 'ready') {
    // The rule is the owner's own setting: other viewers are shown nothing.
    if (!holdsBorrower && !same(address, state.owner) && !same(address, state.ender)) return null;
    return <ReserveRefillBody facts={state} busy={busy} setBusy={setBusy} />;
  }
  if (!holdsBorrower || (state === undefined && !q.isError)) return null;
  return (
    <section className="card" data-testid="reserve-refill" data-refill-state={state?.kind ?? 'unread'}>
      <h3>{c.title}</h3>
      <p className="muted">{state === undefined ? c.unreadable : state.kind === 'unsupported' ? c.unsupported : c.noBorrowing}</p>
      {state?.kind === 'noBorrowing' && !state.enabled ? <p className="muted">{c.switchOff}</p> : null}
    </section>
  );
}

function ReserveRefillBody({ facts, busy, setBusy }: { facts: RefillFacts; busy: boolean; setBusy: (b: boolean) => void }) {
  const c = copy.reserveRefill;
  const { address, readChain, walletChain, onSupportedChain } = useActiveChain();
  const sameChain = onSupportedChain && walletChain?.chainId === readChain.chainId;
  const publicClient = usePublicClient({ chainId: walletChain?.chainId });
  const { data: walletClient } = useWalletClient();
  const { write } = useDiamondWrite();
  const termsVerdict = useTermsBlockNonExitWrites();
  const queryClient = useQueryClient();
  const rule = facts.room.rule;
  const assetMeta = useTokenMeta(facts.asset ?? undefined).data;
  const ruleMeta = useTokenMeta(rule?.asset).data;
  const [editing, setEditing] = useState(false);
  const [review, setReview] = useState<{ asset: Address; rule: RefillRule } | null>(null);
  const [form, setForm] = useState<RefillForm>(EMPTY_REFILL_FORM);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  // A review holds only for the asset it was made in: naming another reserve
  // asset meanwhile would restate its amounts in the wrong token.
  const reviewed = review !== null && same(review.asset, facts.asset) ? review : null;

  const status = refillStatus(facts);
  const live = refillLive(status);
  const refusals = refillOfferRefusals(facts, address ?? '');
  const typed = assetMeta ? parseRefillForm(form, assetMeta.decimals) : null;
  const ruleRefusals = typed ? refillRuleRefusals(typed, facts) : [];
  const actionsOff = busy || !sameChain;
  const inAsset = (v: bigint) => exactAmountText(v, assetMeta);
  const inRule = (v: bigint) => exactAmountText(v, ruleMeta);
  const due = dueText(facts, inAsset);

  async function run(step: (ctx: { owner: Address; diamond: Address }) => Promise<string>) {
    if (!address || !walletChain) return;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      setDone(await step({ owner: address as Address, diamond: walletChain.diamondAddress as Address }));
    } catch (err) {
      setError(captureTxError(err));
    } finally {
      setBusy(false);
      void queryClient.invalidateQueries({ queryKey: ['reserveRefill'] });
    }
  }

  function sign() {
    const flow = beginFlow();
    if (!publicClient || !walletClient || !walletChain || reviewed === null) return;
    const set = { borrowingId: facts.borrowingId, ...reviewed };
    void run(async ({ owner, diamond }) => {
      const terms = await termsVerdict();
      if (terms !== 'ok') throw new Error(terms === 'unknown' ? copy.errors.termsCheckUnavailable : copy.errors.termsNotAccepted);
      const deadline = await readTxValidUntil(publicClient);
      const proof = await signRefillProof({ flow, walletClient, owner, chainId: walletChain.chainId, vault: facts.vault, deadline }, set);
      const args = [...reserveRefillArgs(set), proof] as const;
      await publicClient.simulateContract({
        address: diamond,
        abi: DIAMOND_ABI_VIEM as Abi,
        functionName: 'setRefillRule',
        args,
        account: owner,
      });
      const { receipt } = await write(flow, 'setRefillRule', args);
      setReview(null);
      setEditing(false);
      setForm(EMPTY_REFILL_FORM);
      return refillRuleSet(receipt.logs as Log[], diamond, facts.borrowingId) !== null ? c.doneSet : c.doneUnread;
    });
  }

  function end() {
    const flow = beginFlow();
    if (!publicClient) return;
    const call = endRefillCall(facts.vault, facts.borrowingId);
    void run(async ({ owner }) => {
      await publicClient.simulateContract({ ...call, account: owner });
      const { receipt } = await write(flow, call.functionName, call.args, { target: { address: call.address, abi: call.abi } });
      return refillRuleEnded(receipt.logs as Log[], facts.vault, facts.borrowingId) ? c.doneEnded : c.doneUnread;
    });
  }

  const field = (key: Exclude<keyof RefillForm, 'end'>, label: string, amount: boolean) => (
    <label className="field">
      <span className="field-label">{label}</span>
      <input
        className="input"
        inputMode="decimal"
        data-testid={`reserve-refill-${key}`}
        value={form[key]}
        disabled={busy}
        onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
      />
      {amount ? <AmountPrecisionHint value={form[key]} decimals={assetMeta?.decimals} symbol={assetMeta?.symbol ?? ''} /> : null}
    </label>
  );
  const levels = rule ? effectiveLevels(rule, facts.topUpTriggerHf, facts.topUpTargetHf) : null;

  return (
    <section className="card" data-testid="reserve-refill" data-refill-state={status.kind}>
      <h3>{c.title}</h3>
      <p>{c.lead}</p>
      {facts.basket && facts.asset !== null ? (
        <p className="field-hint">{c.namedAsset(assetMeta?.symbol ?? shortAddress(facts.asset))}</p>
      ) : null}
      {!facts.enabled ? (
        <div className="banner banner-warn" role="note">
          <span className="banner-body" data-testid="reserve-refill-switch-off">
            {c.switchOff}
          </span>
        </div>
      ) : null}
      <p data-testid="reserve-refill-status">{statusText(status)}</p>
      <ul style={{ margin: '4px 0', paddingLeft: 18 }}>
        {rule && live && levels ? (
          <>
            {facts.topUpTriggerHf !== 0n ? <li>{c.facts.acts(hfText(levels.triggerHf), hfText(levels.targetHf))}</li> : null}
            <li>{c.facts.perRefill(inRule(rule.maxPerRefill))}</li>
            <li>{c.facts.perDay(inRule(rule.maxPerWindow))}</li>
            <li>{c.facts.dayLeft(inRule(facts.room.windowLeft))}</li>
            <li>{c.facts.floor(inRule(rule.floor))}</li>
            <li>{c.facts.ends(formatDateTime(Number(rule.endsAt)))}</li>
          </>
        ) : null}
        {facts.asset !== null ? (
          <>
            <li>{c.facts.reserve(inAsset(facts.reserved))}</li>
            <li>{facts.free === null ? c.facts.freeUnread : c.facts.free(inAsset(facts.free))}</li>
          </>
        ) : null}
      </ul>
      {due ? <p data-testid="reserve-refill-due">{due}</p> : null}
      {live || editing ? <p className="field-hint">{c.dayShared}</p> : null}
      {refusals
        .filter((r) => r.code !== 'switchOff')
        .map((r) => (
          <p key={r.code} className="field-hint" data-testid={`reserve-refill-refusal-${r.code}`}>
            {refusalText(r)}
          </p>
        ))}

      {refusals.length === 0 && editing && reviewed === null ? (
        <div className="stack" style={{ gap: 8, marginTop: 8 }}>
          {!assetMeta ? <p className="field-hint">{c.form.metaUnread}</p> : null}
          {rule && live ? <p className="field-hint">{c.form.replaceHint}</p> : null}
          {field('trigger', c.form.trigger, false)}
          {field('target', c.form.target, false)}
          <p className="field-hint">
            {c.form.levelsHint(hfText(facts.topUpTriggerHf), hfText(facts.topUpTargetHf), hfText(facts.targetMaxHf))}
          </p>
          {field('perRefill', c.form.perRefill(assetMeta?.symbol ?? ''), true)}
          {field('perDay', c.form.perDay(assetMeta?.symbol ?? ''), true)}
          {field('floor', c.form.floor(assetMeta?.symbol ?? ''), true)}
          <p className="field-hint">{c.form.floorHint}</p>
          <label className="field">
            <span className="field-label">{c.form.ends}</span>
            <input
              className="input"
              type="date"
              data-testid="reserve-refill-end-date"
              value={form.end}
              disabled={busy}
              onChange={(e) => setForm((f) => ({ ...f, end: e.target.value }))}
            />
          </label>
          {typed ? <p className="field-hint">{c.form.endsHint(formatDateTime(Number(typed.endsAt)))}</p> : null}
          {[...new Set(ruleRefusals.map(refusalText))].map((text) => (
            <p key={text} className="field-hint" role="alert">
              {text}
            </p>
          ))}
          <div className="cluster">
            <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setEditing(false)}>
              {copy.common.back}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              data-testid="reserve-refill-review"
              disabled={actionsOff || typed === null || ruleRefusals.length > 0}
              onClick={() => typed !== null && facts.asset !== null && setReview({ asset: facts.asset, rule: typed })}
            >
              {c.form.review}
            </button>
          </div>
        </div>
      ) : null}

      {refusals.length === 0 && reviewed !== null ? (
        <ConfirmReceipt
          busy={busy}
          confirmLabel={c.form.sign}
          disabled={!sameChain}
          onBack={() => setReview(null)}
          onConfirm={sign}
          data={{
            youReceive: c.receipt.receive,
            youLock: c.receipt.lock(inAsset(reviewed.rule.maxPerRefill), inAsset(reviewed.rule.maxPerWindow), inAsset(reviewed.rule.floor)),
            youMayOwe: c.receipt.owe,
            youCanLose: c.receipt.lose,
            fees: c.receipt.fees,
            whenThisEnds: c.receipt.ends(formatDateTime(Number(reviewed.rule.endsAt))),
          }}
        >
          <p>{c.facts.acts(hfText(reviewed.rule.triggerHf), hfText(reviewed.rule.targetHf))}</p>
        </ConfirmReceipt>
      ) : null}

      {!editing || refusals.length > 0 ? (
        <div className="cluster" style={{ marginTop: 12 }}>
          {refusals.length === 0 ? (
            <button
              type="button"
              className="btn btn-primary"
              data-testid="reserve-refill-set"
              disabled={actionsOff}
              onClick={() => {
                setEditing(true);
                setError(null);
                setDone(null);
              }}
            >
              {live ? c.form.replace : c.form.set}
            </button>
          ) : null}
          {live && same(address, facts.ender) ? (
            <button type="button" className="btn btn-secondary" data-testid="reserve-refill-end" disabled={actionsOff} onClick={end}>
              {busy ? c.ending : c.end}
            </button>
          ) : null}
        </div>
      ) : null}
      {live ? (
        <p className="field-hint">{same(address, facts.ender) ? c.endHint : c.onlyEnder(shortAddress(facts.ender))}</p>
      ) : null}
      {done ? (
        <p role="status" style={{ marginTop: 8 }}>
          {done}
        </p>
      ) : null}
      {error ? (
        <div className="banner banner-danger" role="alert" style={{ marginTop: 12 }}>
          <span className="banner-body">{error}</span>
        </div>
      ) : null}
    </section>
  );
}
