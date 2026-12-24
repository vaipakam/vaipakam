/**
 * #4739 (#4736) — a side's collection run by someone else. The holder of a
 * loan side may allow anyone to run that side's collection once the loan is
 * repaid (`setClaimRunConsent`); anyone may then run it (`runClaim`). The run
 * is the holder's own claim: it pays exactly what the holder's claim pays,
 * into the holder's own vault, and the wallet that runs it chooses no
 * recipient, swap or route and is paid nothing (it pays its own gas).
 *
 * The holder's side of it is taken by the wallet that manages the holder's
 * account (`protection/manager.ts`): the holder's own wallet, or the one that
 * replaced it. What a run pays goes to the holder's vault either way.
 *
 * The allowance names the holder and the position token's transfer count,
 * so it lapses when the token moves; the holder may withdraw it at any time.
 * Granting and running need the network's switch on (`claimRunEnabled`, off
 * at deploy) and no pause; a run also needs the loan repaid and not in
 * fallback. The screens read the switch and say when it is off.
 *
 * Every step is offered only on the protocol's own dry run, and measured
 * from the transaction's own record.
 */
import { parseEventLogs, type Abi, type Log, type PublicClient } from 'viem';
import { ClaimFacetABI } from '@vaipakam/contracts/abis';
import type { OwnStateClient } from '../../chain/ownRail';
import type { CopyAccess } from '../copy/useCopy';
import { refusalFromError } from '../eligibility/refusal';
import { actingFor, readManagerOf } from '../protection/manager';
import { creditLots } from '../protection/payout';
import { answerOrNull } from '../reads/answer';
import type { Refusal } from '../eligibility/types';
import type { Receipt } from '../receipt/types';
import { askThrough } from '../tx/simulate';
import type { LegOutcome } from '../tx/outcome';
import { loanSettled } from './claimLog';
import { ASSET_ERC20, type ClaimSide } from './loanClaim';

type Hex = `0x${string}`;
type Copy = Pick<CopyAccess, 'text' | 'format'>;

const CLAIM = ClaimFacetABI as Abi;
const ZERO = '0x0000000000000000000000000000000000000000';

/** `LibVaipakam.LoanStatus` values this surface acts on. */
const ACTIVE = 0;
const REPAID = 1;

/** The three steps: the holder allows or withdraws, anyone runs. */
export type ClaimRunAction = 'allow' | 'withdraw' | 'run';

export const borrowerSide = (side: ClaimSide): boolean => side === 'borrower';

export function claimRunCall(loanId: bigint, side: ClaimSide, action: ClaimRunAction) {
  if (action === 'run') return { abi: CLAIM, functionName: 'runClaim' as const, args: [loanId, borrowerSide(side)] as const };
  return { abi: CLAIM, functionName: 'setClaimRunConsent' as const, args: [loanId, borrowerSide(side), action === 'allow'] as const };
}

/** The allowance for one side as the protocol reports it. */
export interface ClaimRunConsent {
  /** The holder the allowance names, or null when none is recorded. */
  holder: Hex | null;
  /** Whether it still holds (that holder still holds the token, unmoved). */
  inForce: boolean;
}

/** What one side's card stands on, read at one block. */
export interface ClaimRunFacts {
  /** The network's switch, or null when unread. */
  enabled: boolean | null;
  /** The side's allowance, or null when unread. */
  consent: ClaimRunConsent | null;
  /** The wallet that manages the side's holder now, or null when unread or
   *  when the holder is. */
  manager: Hex | null;
}

export async function readClaimRunFacts(c: PublicClient, diamond: Hex, loanId: bigint, side: ClaimSide, holderNow: Hex | null, blockNumber?: bigint): Promise<ClaimRunFacts> {
  const at = blockNumber === undefined ? {} : { blockNumber };
  // RB-RAILS: a revert is the contract's own answer (said unread); a source
  // that failed is thrown, so the own rail tries its next source.
  const [enabled, consent, manager] = await Promise.all([
    answerOrNull(c.readContract({ address: diamond, abi: CLAIM, functionName: 'claimRunEnabled', args: [], ...at })).then((v) => (v === null ? null : (v as boolean))),
    answerOrNull(c.readContract({ address: diamond, abi: CLAIM, functionName: 'getClaimRunConsent', args: [loanId, borrowerSide(side)], ...at })).then((v) => {
      if (v === null) return null;
      const [holder, inForce] = v as readonly [Hex, boolean];
      return { holder: holder.toLowerCase() === ZERO ? null : holder, inForce } satisfies ClaimRunConsent;
    }),
    holderNow === null ? null : readManagerOf(c, diamond, holderNow, blockNumber),
  ]);
  return { enabled, consent, manager };
}

/** The loan facts the card's choice uses, from the loan page's own read. */
export interface ClaimRunLoan {
  side: ClaimSide;
  status: number;
  /** The side's current holder, or null when unread. */
  holderNow: Hex | null;
  /** Whether the side still has something to collect; null when unread. */
  open: boolean | null;
}

/** What the card says and offers to the reader for one side. */
export type ClaimRunState =
  /** Nothing for this reader on this side: no card row. */
  | { kind: 'none' }
  /** Something it stands on could not be read: said, nothing offered. */
  | { kind: 'unread' }
  /** For the wallet acting for the holder, each with `managed`: the holder
   *  when it is another account that wallet manages, else null. Here the
   *  switch is off, so no allowance can be given now. */
  | { kind: 'off'; managed: Hex | null }
  /** No allowance in force: allowing is offered. */
  | { kind: 'allowable'; lapsed: boolean; managed: Hex | null }
  /** An allowance in force: withdrawing is offered. `off` says the switch
   *  is off, so nobody can run it while it is. */
  | { kind: 'allowed'; off: boolean; managed: Hex | null }
  /** Not the holder, an allowance in force on a repaid loan: running is
   *  offered, for the named holder. */
  | { kind: 'runnable'; holder: Hex };

const same = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

export function claimRunState(f: ClaimRunFacts, loan: ClaimRunLoan, reader: Hex): ClaimRunState {
  // Only a running or repaid loan: a default, a liquidation and a fallback
  // stay the holder's own claim, and the protocol refuses a run on them.
  if (loan.status !== ACTIVE && loan.status !== REPAID) return { kind: 'none' };
  if (loan.status === REPAID && loan.open === false) return { kind: 'none' };
  if (loan.holderNow === null) return { kind: 'unread' };
  const acting = actingFor(loan.holderNow, f.manager, reader);
  // Until it is read, the holder's own choice is said unread to the holder;
  // whether anyone may run the side does not depend on it.
  if (acting === 'unread' && same(loan.holderNow, reader)) return { kind: 'unread' };
  if (acting === 'self' || acting === 'manager') {
    const managed = acting === 'manager' ? loan.holderNow : null;
    if (f.consent === null || f.enabled === null || (loan.status === REPAID && loan.open === null)) return { kind: 'unread' };
    const given = f.consent.inForce && same(f.consent.holder, loan.holderNow);
    if (given) return { kind: 'allowed', off: !f.enabled, managed };
    if (!f.enabled) return { kind: 'off', managed };
    return { kind: 'allowable', lapsed: f.consent.holder !== null, managed };
  }
  // Someone else's side: offered only when a run would be taken now. A
  // confirmed disqualification hides the row; anything it stands on that
  // could not be read is said unread, never taken as no allowance.
  if (loan.status !== REPAID || f.enabled === false || loan.open === false) return { kind: 'none' };
  if (f.consent !== null && (!f.consent.inForce || f.consent.holder === null || !same(f.consent.holder, loan.holderNow))) return { kind: 'none' };
  if (f.enabled === null || f.consent === null || f.consent.holder === null || loan.open === null) return { kind: 'unread' };
  return { kind: 'runnable', holder: f.consent.holder };
}

/** The step under review: the facts at one block and the dry run of the
 *  step from the reader's own wallet. */
export interface ClaimRunReview {
  identity: string;
  loanId: bigint;
  side: ClaimSide;
  action: ClaimRunAction;
  facts: ClaimRunFacts;
  /** The holder the step concerns (the side's holder when allowing or
   *  withdrawing; the one the allowance names when running), or null when
   *  unread. */
  holder: Hex | null;
  /** The holder when the sender acts for it as its manager, else null. */
  managed: Hex | null;
  /** null when the dry run passes, its refusal when it refuses, 'unread'
   *  when it could not be run. */
  dryRun: Refusal | null | 'unread';
  /** The loan's own assets with their standards, so a payout measured
   *  from the record is named by its kind (see `claimRunKnown`). */
  known: RunAsset[];
  readAt: number;
}

/** One of the loan's assets with its standard. */
export interface RunAsset {
  asset: Hex;
  assetType: number;
  tokenId: bigint;
}

/** The assets a run on a repaid loan can pay: the loan's principal and
 *  collateral, each with its standard. Anything the record credits outside
 *  them is stated as unnamed, never guessed. */
export function claimRunKnown(loan: {
  principalAsset: Hex;
  assetType: number | bigint;
  tokenId: bigint;
  collateralAsset: Hex;
  collateralAssetType: number | bigint;
  collateralTokenId: bigint;
}): RunAsset[] {
  return [
    { asset: loan.principalAsset, assetType: Number(loan.assetType), tokenId: loan.tokenId },
    { asset: loan.collateralAsset, assetType: Number(loan.collateralAssetType), tokenId: loan.collateralTokenId },
  ];
}

export async function readClaimRunReview(
  own: OwnStateClient,
  diamond: Hex,
  loanId: bigint,
  side: ClaimSide,
  action: ClaimRunAction,
  identity: string,
  known: RunAsset[],
  holderNow: Hex | null,
): Promise<ClaimRunReview> {
  const facts = await own
    .read(async (c: PublicClient) => readClaimRunFacts(c, diamond, loanId, side, holderNow, await c.getBlockNumber({ cacheTime: 0 })))
    .then((x) => x.value);
  const dry = await askThrough(own, (c) => c.simulateContract({ address: diamond, ...claimRunCall(loanId, side, action), account: own.account }));
  const dryRun: ClaimRunReview['dryRun'] = dry.kind === 'reverted' ? refusalFromError(dry.error) : dry.kind === 'unreadable' ? 'unread' : null;
  const holder = action === 'run' ? (facts.consent?.holder ?? null) : holderNow;
  const managed = action !== 'run' && holderNow !== null && actingFor(holderNow, facts.manager, own.account) === 'manager' ? holderNow : null;
  return { identity, loanId, side, action, facts, holder, managed, dryRun, known, readAt: Date.now() };
}

/** What a re-read found changed, in words, or null. */
export function claimRunChanged(a: ClaimRunReview, b: ClaimRunReview, copy: Pick<CopyAccess, 'text'>): string | null {
  if (a.facts.enabled !== b.facts.enabled) return copy.text('claimRun.changedSwitch');
  if (!same(a.holder, b.holder) || a.managed !== b.managed || a.facts.consent?.inForce !== b.facts.consent?.inForce) return copy.text('claimRun.changedAllowance');
  if ((a.dryRun === null) !== (b.dryRun === null)) return copy.text('claimRun.changedAllowed');
  return null;
}

/** What stops the step here, in words (empty when nothing does). */
export function claimRunBlockers(r: ClaimRunReview, copy: Copy): string[] {
  if (r.dryRun === 'unread') return [copy.text('claimRun.unread')];
  if (r.dryRun !== null) return [copy.format('repay.dryRunRefused', { reason: r.dryRun.reason })];
  if (r.holder === null) return [copy.text('claimRun.unread')];
  return [];
}

const sideKey = (side: ClaimSide) => (side === 'lender' ? 'claimRun.sideLender' : 'claimRun.sideBorrower');

export function claimRunReceipt(r: ClaimRunReview, short: (a: Hex) => string, copy: Copy): Receipt {
  const { text, format } = copy;
  const sideName = text(sideKey(r.side));
  const holder = r.holder === null ? text('receipt.unknown') : short(r.holder);
  const id = r.loanId.toString();
  // The sender acts for another account: name it, and whose vault is paid.
  const forRow = r.managed === null ? [] : [{ label: text('claimRun.rowHolder'), value: { kind: 'text' as const, text: holder }, binding: false }];
  const forNote = r.managed === null ? [] : [format('claimRun.managedNote', { holder })];
  if (r.action === 'run')
    return {
      title: format('claimRun.titleRun', { id, side: sideName }),
      rows: [
        { label: text('claimRun.rowHolder'), value: { kind: 'text', text: holder }, binding: false },
        { label: text('claimRun.rowPaidTo'), value: { kind: 'text', text: text('claimRun.paidToValue') }, binding: false },
        { label: text('claimRun.rowYouGet'), value: { kind: 'text', text: text('claimRun.youGetValue') }, binding: false },
      ],
      consequences: [text('claimRun.runSameAsClaim'), text('claimRun.runNoChoice'), text('claimRun.runUsesUp'), text('claimRun.runGas')],
      prompts: 1,
      readAt: r.readAt,
    };
  if (r.action === 'allow')
    return {
      title: format('claimRun.titleAllow', { id, side: sideName }),
      rows: [
        ...forRow,
        { label: text('claimRun.rowWho'), value: { kind: 'text', text: text('claimRun.whoValue') }, binding: false },
        { label: text('claimRun.rowPaidTo'), value: { kind: 'text', text: text('claimRun.paidToValue') }, binding: false },
      ],
      consequences: [text('claimRun.allowWhen'), text('claimRun.allowSame'), text('claimRun.allowNoPay'), text('claimRun.allowLapses'), text('claimRun.allowYouStill'), ...forNote],
      prompts: 1,
      readAt: r.readAt,
    };
  return {
    title: format('claimRun.titleWithdraw', { id, side: sideName }),
    rows: [...forRow, { label: text('claimRun.rowWho'), value: { kind: 'text', text: text('claimRun.whoNoneValue') }, binding: false }],
    consequences: [text('claimRun.withdrawEffect'), text('claimRun.allowYouStill'), ...forNote],
    prompts: 1,
    readAt: r.readAt,
  };
}

type Parsed = { args: Record<string, unknown> };

function diamondEvents(logs: readonly Log[], diamond: Hex, eventName: string): Parsed[] {
  const own = logs.filter((l) => l.address.toLowerCase() === diamond.toLowerCase());
  return parseEventLogs({ abi: CLAIM, logs: own, eventName, strict: false }) as unknown as Parsed[];
}

const forSide = (e: Parsed, loanId: bigint, side: ClaimSide) => BigInt(e.args.loanId as bigint) === loanId && e.args.borrowerSide === borrowerSide(side);

/** The allowance change this transaction recorded for the side, or null. */
export function consentRecorded(logs: readonly Log[], diamond: Hex, loanId: bigint, side: ClaimSide): { holder: Hex; allowed: boolean } | null {
  const hit = diamondEvents(logs, diamond, 'ClaimRunConsentSet')
    .filter((e) => forSide(e, loanId, side))
    .at(-1);
  if (!hit) return null;
  return { holder: String(hit.args.holder) as Hex, allowed: hit.args.allowed === true };
}

/** The run this transaction recorded for the side, or null. */
export function runRecorded(logs: readonly Log[], diamond: Hex, loanId: bigint, side: ClaimSide): { holder: Hex; runner: Hex } | null {
  const hit = diamondEvents(logs, diamond, 'ClaimRunFor')
    .filter((e) => forSide(e, loanId, side))
    .at(-1);
  if (!hit) return null;
  return { holder: String(hit.args.holder) as Hex, runner: String(hit.args.runner) as Hex };
}

/** How the finish card names things: a holder, and one payout of an asset
 *  of known standard (an ERC-20 amount, or an NFT with its quantity). */
export interface RunWords {
  copy: Copy;
  short: (a: Hex) => string;
  payout: (p: RunAsset, amount: bigint) => string;
}

/** RB-CONFIDENCE — the outcome, from the Diamond's own record, never the
 *  reviewed figures. A run is the holder's own claim, which can pay more
 *  than the claim row (funds held for the lender, a borrower surplus,
 *  collateral released from its lien, an NFT), so what it paid is measured
 *  as every credit the protocol recorded into the holder's vault for this
 *  loan (`VaultOutflow`, as delivered), each named by its standard. `vault`
 *  is the holder's vault read at the transaction's block; when it could not
 *  be read, the payout is said unmeasured. */
export function measureClaimRun(r: ClaimRunReview, logs: readonly Log[], diamond: Hex, vault: Hex | null, w: RunWords): LegOutcome[] {
  const { text, format } = w.copy;
  const sideName = text(sideKey(r.side));
  const id = r.loanId.toString();
  if (r.action === 'run') {
    const run = runRecorded(logs, diamond, r.loanId, r.side);
    if (run === null) return [{ status: 'not-done', label: format('claimRun.titleRun', { id, side: sideName }), reason: text('claimRun.notDoneRun') }];
    const holder = w.short(run.holder);
    const legs: LegOutcome[] = [{ status: 'done', label: format('claimRun.legRun', { holder }) }];
    if (vault === null) {
      legs.push({ status: 'unknown', label: format('claimRun.legPaidHolder', { holder }), reason: text('claimRun.paidVaultUnread') });
      return legs;
    }
    const lots = creditLots(logs, diamond, vault, [r.loanId]);
    if (lots.length === 0) legs.push({ status: 'unknown', label: format('claimRun.legPaidHolder', { holder }), reason: text('claimRun.paidNone') });
    for (const lot of lots) {
      const same = (k: RunAsset) => k.asset.toLowerCase() === lot.asset.toLowerCase();
      const nft = r.known.find((k) => same(k) && k.assetType !== ASSET_ERC20 && k.tokenId === lot.tokenId);
      const erc20 = lot.tokenId === 0n ? r.known.find((k) => same(k) && k.assetType === ASSET_ERC20) : undefined;
      const kind = nft ?? erc20;
      legs.push(
        kind === undefined
          ? { status: 'unknown', label: format('claimRun.legPaidUnnamed', { units: lot.amount.toString(), asset: w.short(lot.asset), holder }), reason: text('claimRun.paidUnnamed') }
          : { status: 'done', label: format('claimRun.legPaid', { amount: w.payout(kind, lot.amount), holder }) },
      );
    }
    if (loanSettled(logs, diamond, r.loanId)) legs.push({ status: 'done', label: text('loanClaim.legSettled') });
    return legs;
  }
  const set = consentRecorded(logs, diamond, r.loanId, r.side);
  const title = format(r.action === 'allow' ? 'claimRun.titleAllow' : 'claimRun.titleWithdraw', { id, side: sideName });
  if (set === null || set.allowed !== (r.action === 'allow')) return [{ status: 'not-done', label: title, reason: text('claimRun.notDoneConsent') }];
  return [{ status: 'done', label: text(set.allowed ? 'claimRun.legAllowed' : 'claimRun.legWithdrawn') }];
}
