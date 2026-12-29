/**
 * #4102 — "Stop new fills" on one pair of an asset's lending card: every
 * running setting of the pair switched off in one transaction. It moves no
 * money and asks no switch of the network, so it stays open while the
 * platform is paused. The review names what stays: open loans, what they
 * repay, and the lending balance.
 */
import { parseEventLogs, type Abi, type Log, type PublicClient } from 'viem';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess } from '../copy/useCopy';
import type { IntentSummary } from '../offers/intents';
import { judgeDryRun, type CreateVerdict } from '../post/postReview';
import { assetName, type TokenMetaMap } from '../reads/tokens';
import type { Receipt, ReceiptRow, ReceiptText } from '../receipt/types';
import { batchCall } from '../tx/batch';
import { missing, type LegOutcome } from '../tx/outcome';
import { askThrough } from '../tx/simulate';
import { BALANCE, INTENT, INTENT_VIEW } from './autoLend';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

export interface PairRef {
  lending: Hex;
  collateral: Hex;
}

export interface StopPairReview {
  pair: PairRef;
  identity: string;
  readAt: number;
  /** The pair's running settings, each switched off. */
  slots: readonly number[];
  /** The asset's lending balance, which this leaves as it is. */
  balance: bigint;
  /** Principal counted in loans from the settings switched off. */
  lent: bigint;
  /** Running settings of the asset on other collateral. */
  others: number;
  /** null when no setting runs, so there is nothing to ask. */
  verdict: CreateVerdict | null;
}

/** One cancel per running setting, as one call. */
export function stopPairCall(pair: PairRef, slots: readonly number[]) {
  const steps = slots.map((slot) => ({ abi: INTENT as Abi, functionName: 'cancelLenderIntent', args: [pair.lending, pair.collateral, slot] as const }));
  return steps.length === 1 ? steps[0]! : batchCall(steps);
}

async function readRunning(c: PublicClient, diamond: Hex, account: Hex, pair: PairRef) {
  const blockNumber = await c.getBlockNumber();
  const [running, balance] = await Promise.all([
    c.readContract({ address: diamond, abi: INTENT_VIEW, functionName: 'getOwnerAssetSlots', args: [account, pair.lending], blockNumber }) as Promise<readonly IntentSummary[]>,
    c.readContract({ address: diamond, abi: BALANCE, functionName: 'getLendingBalance', args: [account, pair.lending], blockNumber }) as Promise<bigint>,
  ]);
  const mine = running.filter((i) => i.collateralAsset.toLowerCase() === pair.collateral.toLowerCase());
  return {
    slots: mine.map((i) => Number(i.slot)).sort((a, b) => a - b),
    lent: mine.reduce((t, i) => t + i.livePrincipal, 0n),
    others: running.length - mine.length,
    balance,
  };
}

export async function readStopPair(own: OwnStateClient, diamond: Hex, pair: PairRef, identity: string): Promise<StopPairReview> {
  const { account } = own;
  const facts = (await own.read((c) => readRunning(c, diamond, account, pair))).value;
  const verdict =
    facts.slots.length === 0 ? null : judgeDryRun(await askThrough(own, (c) => c.simulateContract({ address: diamond, ...stopPairCall(pair, facts.slots), account })), true);
  return { pair, identity, readAt: Date.now(), ...facts, verdict };
}

/** What the receipt states and the call sends: a change asks for a new look. */
export const stopPairKey = (r: StopPairReview): string => [r.slots.join(','), r.balance, r.lent, r.others, r.verdict?.kind ?? 'none'].join('|');

export function stopPairBlocker(r: StopPairReview, copy: Copy): string | null {
  if (r.verdict === null) return copy.text('lendCard.stopNone');
  if (r.verdict.kind === 'refused') return copy.format('autoLend.blockRefused', { reason: r.verdict.reason });
  if (r.verdict.kind === 'unreadable') return copy.format('flow.unreadable', { reason: r.verdict.reason });
  return null;
}

export function stopPairReceipt(r: StopPairReview, meta: TokenMetaMap | null, { text, format }: Copy): Receipt {
  const { lending, collateral } = r.pair;
  const rows: ReceiptRow[] = [
    { label: text('autoLend.rowWhat'), value: { kind: 'text', text: format('autoLend.whatValue', { lend: assetName(lending, meta), coll: assetName(collateral, meta) }) }, binding: true },
    { label: text('lendCard.stopRow'), value: { kind: 'text', text: String(r.slots.length) }, binding: true },
    { label: text('lendCard.stopLent'), value: { kind: 'amount', asset: lending, amount: r.lent }, binding: false },
    { label: text('lendCard.stopBalance'), value: { kind: 'amount', asset: lending, amount: r.balance }, binding: false },
  ];
  const consequences: ReceiptText[] = [
    text('lendCard.stopLoans'),
    text('lendCard.stopRepaid'),
    text(r.others > 0 ? 'lendCard.stopKeepsOthers' : 'lendCard.stopKeepsNone'),
    text('lendCard.stopTerms'),
  ];
  return { title: text('lendCard.stopTitle'), rows, consequences, prompts: 1, readAt: r.readAt };
}

/** Each setting as the transaction's own logs record it. */
export function stopPairLegs(r: StopPairReview, logs: readonly Log[], diamond: Hex, account: Hex, { format }: Copy): LegOutcome[] {
  const same = (a: unknown, b: Hex) => typeof a === 'string' && a.toLowerCase() === b.toLowerCase();
  const mine = logs.filter((l) => same(l.address, diamond)) as Log[];
  const events = parseEventLogs({ abi: INTENT as Abi, logs: mine, strict: false }) as unknown as { eventName: string; args: Record<string, unknown> }[];
  const stopped = new Set(
    events
      .filter(({ eventName, args: a }) => eventName === 'LenderIntentCancelled' && same(a.owner, account) && same(a.lendingAsset, r.pair.lending) && same(a.collateralAsset, r.pair.collateral))
      .map(({ args }) => Number(args.slot)),
  );
  const got = r.slots.filter((s) => stopped.has(s)).length;
  const label = format('lendCard.stopLeg', { n: String(r.slots.length) });
  if (got === r.slots.length) return [{ status: 'done', label }];
  return [missing(label, format('lendCard.stopLegOther', { got: String(got), n: String(r.slots.length) }))];
}
