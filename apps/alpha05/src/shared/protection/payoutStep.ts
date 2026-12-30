/**
 * #4973 — a co-signature or a cancel of a waiting payout, signed by one wallet
 * and sent by another.
 *
 * A secondary signer's wallet may hold nothing to pay the network fee with, or
 * be kept away from the network on purpose. It signs a message that names the
 * one payout as it stands; any wallet may then send it, and pays the fee. The
 * message travels by a link, as a recovery address's proof does. Signing moves
 * nothing, and a message can do only what it states: the protocol refuses a
 * co-signature of a payout that differs from the one signed, or of which more
 * waits.
 *
 * The platform's relayer does not carry these two.
 */
import { getAddress, isAddress, parseEventLogs, type Abi, type Log, type PublicClient } from 'viem';
import { SafetyStepFacetABI } from '@vaipakam/contracts/abis';
import { SAFETY_STEP_PRIMARY_TYPE, SAFETY_STEP_TYPES, type SafetyCancelPayout, type SafetyCosignPayout, type SafetyPayoutStep } from '@vaipakam/lib/safetyStep';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess } from '../copy/useCopy';
import { refusalFromError } from '../eligibility/refusal';
import type { Refusal } from '../eligibility/types';
import { missing, type LegOutcome } from '../tx/outcome';
import type { StepReview } from '../tx/ReviewedStepFlow';
import type { Receipt, ReceiptRow } from '../receipt/types';
import { askThrough } from '../tx/simulate';
import { formatUtc } from '../ui/format';
import { readQueueRow, type PendingPayout, type QueueRow } from './queue';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

export const SAFETY = SafetyStepFacetABI as Abi;
/** How long a signed message can be sent: long enough to reach the other
 *  wallet, short enough that a forgotten link means nothing. */
export const PAYOUT_STEP_LIFETIME = 24 * 60 * 60;

export type PayoutStepAction = 'cosign' | 'cancel';
export type SignedPayoutStep = SafetyPayoutStep & { signature: Hex };

/** The message `signer` signs over row `id` as it was just read. */
export function payoutStep(action: PayoutStepAction, id: bigint, p: PendingPayout, signer: Hex, at: { chainId: number; diamond: Hex; now: number; nonce: bigint }): SafetyPayoutStep {
  const base = { signer, account: p.user, payoutId: id, nonce: at.nonce, deadline: BigInt(at.now + PAYOUT_STEP_LIFETIME) };
  const where = { chainId: at.chainId, diamond: at.diamond };
  return action === 'cancel'
    ? { kind: 'cancelPayout', ...where, message: base }
    : { kind: 'cosignPayout', ...where, message: { ...base, kind: p.kind as 0 | 1 | 2, asset: p.asset, tokenId: p.tokenId, maxAmount: p.amount, recipient: p.recipient } };
}

const PREFIX = 'ps_';
const DECIMAL = /^(0|[1-9][0-9]{0,77})$/;
const UINT256_MAX = (1n << 256n) - 1n;

/** Whether an address bar carries a signed payout step, readable or not. */
export const carriesPayoutStep = (q: URLSearchParams): boolean => q.has(`${PREFIX}kind`);

export function payoutStepParams(s: SignedPayoutStep): Record<string, string> {
  const out: Record<string, string> = { [`${PREFIX}kind`]: s.kind, [`${PREFIX}chain`]: String(s.chainId), [`${PREFIX}diamond`]: s.diamond.toLowerCase(), [`${PREFIX}sig`]: s.signature };
  for (const [k, v] of Object.entries(s.message)) out[`${PREFIX}m_${k}`] = String(v).toLowerCase();
  return out;
}

export function payoutStepLink(s: SignedPayoutStep): string {
  const origin = typeof window === 'undefined' ? '' : window.location.origin;
  return `${origin}/claims?${new URLSearchParams(payoutStepParams(s)).toString()}`;
}

/** The step a link carries, every field the message type names and no other;
 *  null when any is missing, repeated or malformed. */
export function parsePayoutStep(q: URLSearchParams): SignedPayoutStep | null {
  const keys = [...q.keys()].filter((k) => k.startsWith(PREFIX));
  if (new Set(keys).size !== keys.length) return null;
  const kind = q.get(`${PREFIX}kind`);
  if (kind !== 'cosignPayout' && kind !== 'cancelPayout') return null;
  const fields = SAFETY_STEP_TYPES[SAFETY_STEP_PRIMARY_TYPE[kind]];
  if (keys.length !== fields.length + 4) return null;
  const chainId = Number(q.get(`${PREFIX}chain`));
  const diamond = q.get(`${PREFIX}diamond`) ?? '';
  const signature = q.get(`${PREFIX}sig`) ?? '';
  if (!Number.isSafeInteger(chainId) || chainId <= 0 || !isAddress(diamond, { strict: false }) || !/^0x(?:[0-9a-fA-F]{2})+$/.test(signature)) return null;
  const message: Record<string, unknown> = {};
  for (const f of fields) {
    const v = q.get(`${PREFIX}m_${f.name}`);
    if (v === null) return null;
    if (f.type === 'address') {
      if (!isAddress(v, { strict: false })) return null;
      message[f.name] = getAddress(v);
    } else {
      if (!DECIMAL.test(v)) return null;
      const n = BigInt(v);
      if (f.type === 'uint8') {
        if (n > 2n) return null;
        message[f.name] = Number(n);
      } else {
        if (n > UINT256_MAX) return null;
        message[f.name] = n;
      }
    }
  }
  return { kind, chainId, diamond: getAddress(diamond), message, signature: signature as Hex } as unknown as SignedPayoutStep;
}

/** Whether a link's step is for this network and this app's own contract. */
export const stepFits = (s: SignedPayoutStep, chainId: number, diamond: Hex): boolean => s.chainId === chainId && s.diamond.toLowerCase() === diamond.toLowerCase();

export interface PayoutStepReview extends StepReview {
  step: SignedPayoutStep;
  /** The payout as it stands now; its parts are null when unread. */
  row: QueueRow;
  chainNow: number;
  dryRun: Refusal | null | 'unread';
}

export const payoutStepSubject = (s: SignedPayoutStep) => `${s.kind}:${s.message.signer.toLowerCase()}:${s.message.nonce}`;

/** The call to this app's own contract: the link's address is never used. */
export function payoutStepCall(s: SignedPayoutStep, diamond: Hex) {
  return {
    address: diamond,
    abi: SAFETY,
    functionName: s.kind === 'cosignPayout' ? 'runSafetyCosignPayout' : 'runSafetyCancelPayout',
    args: [s.message as SafetyCosignPayout | SafetyCancelPayout, s.signature] as const,
  };
}

export async function readPayoutStepReview(own: OwnStateClient, diamond: Hex, step: SignedPayoutStep, identity: string): Promise<PayoutStepReview> {
  const { row, chainNow } = await own
    .read(async (c: PublicClient) => {
      const block = await c.getBlock({ blockTag: 'latest' });
      return { row: await readQueueRow(c, diamond, step.message.payoutId, block.number), chainNow: Number(block.timestamp) };
    })
    .then((x) => x.value);
  const dry = await askThrough(own, (c) => c.simulateContract({ ...payoutStepCall(step, diamond), account: own.account }));
  return {
    identity,
    subject: payoutStepSubject(step),
    step,
    row,
    chainNow,
    dryRun: dry.kind === 'reverted' ? refusalFromError(dry.error) : dry.kind === 'unreadable' ? 'unread' : null,
    readAt: Date.now(),
  };
}

export function payoutStepBlockers(r: PayoutStepReview, copy: Copy): string[] {
  if (r.chainNow > Number(r.step.message.deadline)) return [copy.format('payoutStep.expired', { at: formatUtc(Number(r.step.message.deadline)) })];
  if (r.dryRun === 'unread') return [copy.text('reviewedStep.dryRunUnread')];
  if (r.dryRun !== null) return [copy.format('reviewedStep.dryRunRefused', { reason: r.dryRun.reason })];
  return [];
}

const rowKey = (r: PayoutStepReview) => {
  const p = r.row.payout;
  return p === null ? 'unread' : [p.state, p.amount, p.recipient.toLowerCase(), p.cosigned].join(':');
};
export function payoutStepChanged(a: PayoutStepReview, b: PayoutStepReview, copy: Pick<CopyAccess, 'text'>): string | null {
  return rowKey(a) === rowKey(b) ? null : copy.text('queue.changedRow');
}

/** `what` names an amount of the payout's asset, short or exact. */
export function payoutStepReceipt(r: PayoutStepReview, what: ((amount: bigint, exact: boolean) => string) | null, copy: Copy): Receipt {
  const { text, format } = copy;
  const m = r.step.message;
  const cosign = r.step.kind === 'cosignPayout';
  const p = r.row.payout;
  const code = r.row.code ?? format('queue.rowNumber', { id: m.payoutId.toString() });
  const row = (label: string, value: string, binding = true): ReceiptRow => ({ label, value: { kind: 'text', text: value }, binding });
  const unread = (label: string): ReceiptRow => ({ label, value: { kind: 'unknown', why: text('receipt.unknown') }, binding: true });
  const most = r.step.kind === 'cosignPayout' ? r.step.message.maxAmount : null;
  return {
    title: format(cosign ? 'queue.titleCosign' : 'queue.titleCancel', { code }),
    rows: [
      row(text('payoutStep.rowSigner'), m.signer),
      row(text('queue.rowAccount'), m.account),
      what === null || p === null ? unread(text('queue.rowPayout')) : row(text('queue.rowPayout'), what(p.amount, true)),
      ...(most === null ? [] : [what === null ? unread(text('payoutStep.rowMost')) : row(text('payoutStep.rowMost'), what(most, true))]),
      p === null ? unread(text('queue.rowDestination')) : row(text('queue.rowDestination'), p.recipient),
      row(text('payoutStep.rowUntil'), formatUtc(Number(m.deadline)), false),
    ],
    consequences: [text('payoutStep.senderPays'), text(cosign ? 'queue.cosignNote' : 'payoutStep.cancelStays')],
    prompts: 1,
    readAt: r.readAt,
  };
}

export function measurePayoutStep(r: PayoutStepReview, logs: readonly Log[], diamond: Hex, copy: Copy): LegOutcome[] {
  const { format, text } = copy;
  const m = r.step.message;
  const code = r.row.code ?? format('queue.rowNumber', { id: m.payoutId.toString() });
  const events = parseEventLogs({ abi: SAFETY, logs: logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase()), eventName: 'SafetyPayoutStepRun' }) as unknown as {
    args: { signer: Hex; payoutId: bigint; nonce: bigint };
  }[];
  const ran = events.some((e) => e.args.payoutId === m.payoutId && e.args.nonce === m.nonce && e.args.signer.toLowerCase() === m.signer.toLowerCase());
  const cosign = r.step.kind === 'cosignPayout';
  const label = format(cosign ? 'queue.legCosigned' : 'payoutStep.legCancelled', { code });
  return [ran ? { status: 'done', label } : missing(label, text(cosign ? 'queue.notCosigned' : 'queue.notCancelled'))];
}
