// apps/keeper/src/readyChanges.ts
//
// #5092 — tells an account's owner, once, that a protection change they asked
// for can be applied now, and until when. The keeper applies none of them: a
// change that loosens protection is applied by a further step of the owner
// (`vault.protect(applyChange(...))`, the Diamond's `finalizeSettingChanges`
// for the co-sign switch-off), and a replacement of the owner's wallet by the
// new wallet (`completeReplacement`). It lapses one delay after it could
// first be applied, so an owner who does not hear of it may lose it.
//
// The indexer's event ledger nominates the requests (`ledgerRotation.ts`: a
// page a run, above a floor every row before which is finished). A row only
// nominates. Whether its change still waits, and from when until when it may
// be applied, is the vault's own record, because both dates follow the delay
// in force now and not the one the request's event was announced under. What
// identifies a change is when it was asked (`changeAskedAt`, the time of the
// request's own block): a cancelled change and the one asked after it differ
// there and nowhere else.
//
// "Can be applied now" is the chain's answer too: the owner's own call is
// simulated, so a pause, a cooldown, an open payout row or a signer who has
// not accepted yet holds the notice back without this file knowing the rule.
// It sends no transaction and needs no key.

import type { Abi, Address, Hex, PublicClient } from 'viem';
import { directAuth, protectionCall, replacementCall, type DiamondProtection, type VaultProtectionState } from '@vaipakam/lib/protectedAccountView';
import type { ChangeReadyStep } from '@vaipakam/lib/telegramAlerts/message';
import { delivered, worthRetrying } from './alertDelivery';
import { PastRunDeadline } from './batchRead';
import { classify, shortErr } from './callErrors';
import { finishWork, getWorkItems, putWork, type WorkKind } from './db';
import type { Env } from './env';
import type { LedgerRow } from './eventLedger';
import { attemptOrder, readLedgerRotation } from './ledgerRotation';
import { boundedCall, type ReadCall } from './passReader';
import { lockWouldWork, lower, managerOf, sendOne, uint, type TelegramStepDeps } from './protectedTelegram';
import { noVault, protectionRead } from './protectedVault';

/** Ledger rows read per chain per run, rotating above the step's floor. */
export const CHANGE_PAGE = 200;
export const CHANGE_FLOOR_ITEM = 'change-floor';
export const CHANGE_NEXT_ITEM = 'change-next';
/** The last late range the change floor was put back for. */
export const CHANGE_LATE_ITEM = 'change-late';

/** The requests that name a change somebody applies once its wait is over. A
 *  recovery address is not among them: it comes into force by its wait. */
export const CHANGE_EVENTS = [
  'SettingChangeRequested',
  'ProtectionSettingRequested',
  'ReplacementDelayRequested',
  'RecoveryClaimSettingRequested',
  'AllowlistAddRequested',
  'SignerAddRequested',
  'SignerRemoveRequested',
  'ReplacementScheduled',
] as const;

/** `VaultProtection.applyChange`'s kinds, by the step the notice names. */
const VAULT_KIND = {
  delayLower: 2,
  protectionOff: 3,
  unlock: 4,
  replacementDelay: 5,
  allowlistAdd: 6,
  signerAdd: 7,
  signerRemove: 8,
  claimSetting: 9,
} as const satisfies Partial<Record<ChangeReadyStep, number>>;
type VaultStep = keyof typeof VAULT_KIND;
/** The settings `ProtectionSettingRequested` announces, by its `action`,
 *  which is the vault's change kind. Its position unlock (10) is not
 *  announced yet: the shared step list has no name for it. */
const SETTING_STEP: Readonly<Record<number, VaultStep>> = { 2: 'delayLower', 3: 'protectionOff', 4: 'unlock' };
/** `ProtectedAccountFacet.CHANGE_COSIGN_OFF`, the one setting the Diamond holds. */
const CHANGE_COSIGN_OFF = 4;
const ZERO: Address = '0x0000000000000000000000000000000000000000';

/** One requested change, as its row names it. */
export type Change =
  | { t: 'vault'; step: VaultStep; account: Address; who: Address; askedAt: bigint }
  /** `wait` is the change's own wait, fixed when it was asked. */
  | { t: 'cosign'; account: Address; askedAt: bigint; wait: bigint }
  | { t: 'replace'; account: Address; nominee: Address };

/** The change a row requests; null when it names none this step announces. */
export function changeOf(row: LedgerRow): Change | null {
  const account = lower(row.args.account);
  if (account === null) return null;
  const askedAt = BigInt(row.blockAt);
  const vault = (step: VaultStep, who: Address | null): Change | null => (who === null ? null : { t: 'vault', step, account, who, askedAt });
  switch (row.kind) {
    case 'SettingChangeRequested': {
      const at = uint(row.args.effectiveAt);
      if (Number(row.args.kind) !== CHANGE_COSIGN_OFF || at === null || at < askedAt) return null;
      return { t: 'cosign', account, askedAt, wait: at - askedAt };
    }
    case 'ProtectionSettingRequested': {
      const step = SETTING_STEP[Number(row.args.action)];
      return step === undefined ? null : vault(step, ZERO);
    }
    case 'ReplacementDelayRequested':
      return vault('replacementDelay', ZERO);
    case 'RecoveryClaimSettingRequested':
      return vault('claimSetting', ZERO);
    case 'AllowlistAddRequested':
      return vault('allowlistAdd', lower(row.args.destination));
    case 'SignerAddRequested':
      return vault('signerAdd', lower(row.args.signer));
    case 'SignerRemoveRequested':
      return vault('signerRemove', lower(row.args.signer));
    case 'ReplacementScheduled': {
      const nominee = lower(row.args.nominee);
      return nominee === null ? null : { t: 'replace', account, nominee };
    }
    default:
      return null;
  }
}

/** A change's identity, and the item its "told" mark is kept under. */
export function changeId(c: Change): string {
  switch (c.t) {
    case 'vault':
      return `${c.step}:${c.account}:${c.who}:${c.askedAt}`;
    case 'cosign':
      return `cosignOff:${c.account}:${ZERO}:${c.askedAt}`;
    case 'replace':
      // The proposal's round is not in its event: the mark's tag carries it.
      return `replacement:${c.account}:${c.nominee}`;
  }
}

/** Which changes the owner has been told of, by {@link changeId}. The tag is
 *  what they were told, so a change whose dates moved since is told again. A
 *  failed read throws: it never reads as "not told". */
export interface NoticeMarks {
  told(ids: readonly string[]): Promise<ReadonlyMap<string, string>>;
  put(id: string, tag: string): Promise<void>;
  drop(ids: readonly string[]): Promise<void>;
}

/** The marks in the keeper's private open-work table, under `change_notice`,
 *  or another notice's own kind (`shortPayouts.ts`). */
export function d1NoticeMarks(db: Env['KEEPER_DB'], chainId: number, diamond: string, kind: WorkKind = 'change_notice'): NoticeMarks {
  return {
    async told(ids) {
      const rows = await getWorkItems<string>(db, chainId, diamond, kind, ids);
      return new Map([...rows].map(([id, w]) => [id, w.payload]));
    },
    put: (id, tag) => putWork(db, chainId, diamond, kind, { item: id, block: 0, payload: tag }),
    drop: (ids) => finishWork(db, chainId, diamond, kind, ids),
  };
}

/** What the step did this run. */
export interface ReadyReport {
  sent: number;
  retrying: number;
  undelivered: number;
  unsubscribed: number;
}

/** Where a change stands on chain. `over`: it is not this row's any more
 *  (applied, cancelled, ended by a lock, or lapsed). */
type Standing = 'over' | { readyAt: bigint; lapsesAt: bigint; tag: string };

/**
 * Tell the owners of this run's page of changes about those that can be
 * applied now. `waiting` counts, by reason, those that cannot be yet.
 */
export async function announceReadyChanges(d: TelegramStepDeps, marks: NoticeMarks, abi: Abi, visit: number, waiting: (why: string) => void): Promise<ReadyReport> {
  const report: ReadyReport = { sent: 0, retrying: 0, undelivered: 0, unsubscribed: 0 };
  try {
    await announce(d, marks, abi, visit, waiting, report);
  } catch (err) {
    if (!(err instanceof PastRunDeadline)) throw err;
    d.sender.noteUnread('change', `the rest of the pending changes, past the step's cutoff (${shortErr(err)}); looked at next run`);
  }
  return report;
}

async function announce(d: TelegramStepDeps, marks: NoticeMarks, abi: Abi, visit: number, waiting: (why: string) => void, report: ReadyReport): Promise<void> {
  const page = await readLedgerRotation<Change>({
    ledger: d.ledger,
    cursors: d.cursors,
    chainId: d.chainId,
    kinds: CHANGE_EVENTS,
    floorItem: CHANGE_FLOOR_ITEM,
    nextItem: CHANGE_NEXT_ITEM,
    late: { ledger: d.ledger, item: CHANGE_LATE_ITEM },
    limit: CHANGE_PAGE,
    cutoff: d.r.cutoff,
    nominee: changeOf,
    id: changeId,
  });
  if (page === null) {
    d.sender.noteUnread('change', 'the event ledger of pending changes');
    return;
  }
  const changes = page.nominees;
  const over = new Set<string>();
  if (changes.length > 0) {
    const [at, block] = await Promise.all([standings(d, changes), d.r.call("the chain's clock", (c) => c.getBlock()).catch(rethrowDeadline)]);
    if (block === null) d.sender.noteUnread('change', "the chain's clock");
    const due: { c: Change; s: Exclude<Standing, 'over'> }[] = [];
    changes.forEach((c, i) => {
      const s = at[i];
      if (s === undefined) d.sender.noteUnread(`change:${changeId(c)}`, 'its pending change');
      else if (s === 'over') over.add(changeId(c));
      else if (block === null) return;
      else if (s.readyAt > block.timestamp) waiting('change-not-due');
      else due.push({ c, s });
    });
    if (due.length > 0) await tellAll(d, marks, abi, visit, waiting, report, due);
  }
  // A row is finished once its change is over at the finalized block as at the
  // head. A change that lapsed is over even though raising the delay later can
  // bring it back for a while (its dates follow the delay in force): the
  // owner was told of it when it could first be applied, and the app shows it.
  await page.liftFloor(d.r.finalized, (c) => over.has(changeId(c)), async (cs, block) => {
    const final = await standings(d, cs, block.number);
    const done = new Set(cs.filter((_, i) => final[i] === 'over').map(changeId));
    if (done.size > 0) {
      // Best effort: a mark left behind names a change that can never be due again.
      await boundedCall(d.r.cutoff, 'the notice marks', () => marks.drop([...done])).catch(() => undefined);
    }
    return (c) => done.has(changeId(c));
  });
}

const rethrowDeadline = (err: unknown): null => {
  if (err instanceof PastRunDeadline) throw err;
  return null;
};

async function tellAll(
  d: TelegramStepDeps,
  marks: NoticeMarks,
  abi: Abi,
  visit: number,
  waiting: (why: string) => void,
  report: ReadyReport,
  due: readonly { c: Change; s: Exclude<Standing, 'over'> }[],
): Promise<void> {
  let told: ReadonlyMap<string, string>;
  try {
    told = await boundedCall(d.r.cutoff, 'the notice marks', () => marks.told(due.map(({ c }) => changeId(c))));
  } catch (err) {
    if (err instanceof PastRunDeadline) throw err;
    d.sender.noteUnread('change', `which changes the owners were told of (${shortErr(err)}); nothing is told this run`);
    return;
  }
  const open = due.filter(({ c, s }) => told.get(changeId(c)) !== s.tag);
  const managers = new Map<Address, Address | null>();
  // One at a time, from a different one each run: a page of slow answers at
  // its top cannot keep a change below them untold.
  for (const i of attemptOrder(open.length, visit)) {
    const { c, s } = open[i];
    const id = changeId(c);
    // eslint-disable-next-line no-await-in-loop
    if (!managers.has(c.account)) managers.set(c.account, await managerOf(d, d.r.cutoff, c.account));
    const manager = managers.get(c.account) ?? null;
    if (manager === null) {
      d.sender.noteUnread(`change:${id}`, "its account's owner");
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const answer = await applicable(d, abi, c, manager);
    if (answer !== null) {
      if ('refused' in answer) waiting(`change-${answer.refused}`);
      else d.sender.noteUnread(`change:${id}`, `whether it can be applied now (${answer.unread})`);
      continue;
    }
    let sub;
    try {
      // eslint-disable-next-line no-await-in-loop
      sub = await boundedCall(d.r.cutoff, 'the subscription', () => d.store.subscriber(d.chainId, manager));
    } catch (err) {
      if (err instanceof PastRunDeadline) throw err;
      d.sender.noteUnread(`change:${id}`, `the owner's subscription (${shortErr(err)})`);
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const outcome = await sendOne(d, c.account, manager, sub, {
      kind: 'changeReady',
      step: c.t === 'vault' ? c.step : c.t === 'cosign' ? 'cosignOff' : 'replacement',
      subject: c.t === 'replace' ? c.nominee : c.t === 'vault' && c.who !== ZERO ? c.who : null,
      lapsesAt: Number(s.lapsesAt),
      // eslint-disable-next-line no-await-in-loop
      lockHint: await lockWouldWork(d, c.account, manager),
    }, null);
    if (outcome.telegram === 'off' && outcome.push === 'off') report.unsubscribed += 1;
    else if (delivered(outcome)) report.sent += 1;
    else if (worthRetrying(outcome)) {
      report.retrying += 1;
      continue;
    } else report.undelivered += 1;
    try {
      // Not bounded by the step's cutoff: the notice is out, and an unwritten
      // mark repeats it.
      // eslint-disable-next-line no-await-in-loop
      await marks.put(id, s.tag);
    } catch (err) {
      // Stop: with no mark written, every notice of this run is told again.
      d.sender.noteUnread('change', `the record that a change was told could not be written (${shortErr(err)}); it may be told twice`);
      return;
    }
  }
}

/** Whether the call that applies `c` would be taken now, asked of the chain
 *  as the wallet that would make it; null when it would. */
async function applicable(d: TelegramStepDeps, abi: Abi, c: Change, manager: Address): Promise<{ refused: string } | { unread: string } | null> {
  try {
    if (c.t === 'cosign') {
      await simulate(d, abi, d.diamond, 'finalizeSettingChanges', [c.account], manager);
      return null;
    }
    const vault = (await d.r.one<DiamondProtection>('getProtection', [c.account]))[0];
    const by = c.t === 'replace' ? c.nominee : manager;
    const data: Hex = c.t === 'replace' ? replacementCall('completeReplacement', [directAuth(by)]) : protectionCall('applyChange', [VAULT_KIND[c.step], c.who, directAuth(by)]);
    await simulate(d, abi, vault, 'protect', [data], by);
    return null;
  } catch (err) {
    if (err instanceof PastRunDeadline) throw err;
    return classify(err);
  }
}

const simulate = (d: TelegramStepDeps, abi: Abi, address: Address, functionName: string, args: readonly unknown[], account: Address) =>
  d.r.call('whether a change can be applied', (client: PublicClient) => client.simulateContract({ address, abi, functionName, args, account } as never));

/** Each change's standing, by position, at the head or at `block`; undefined
 *  where it did not come back. */
async function standings(d: TelegramStepDeps, cs: readonly Change[], block?: bigint): Promise<(Standing | undefined)[]> {
  const label = block === undefined ? 'changes' : 'changes-final';
  const accounts = [...new Set(cs.map((c) => c.account))];
  const got = await d.r.many(accounts.map(protectionRead), `${label}-accounts`, block);
  const protection = new Map(accounts.map((a, i) => [a, got[i] as DiamondProtection | undefined]));
  const calls = cs.map((c): ReadCall[] => {
    const p = protection.get(c.account);
    if (p === undefined || noVault({ vault: p[0] })) return [];
    const address = p[0];
    switch (c.t) {
      case 'vault':
        return [
          { functionName: 'changeAskedAt', args: [VAULT_KIND[c.step], c.who], address },
          { functionName: 'changeDates', args: [VAULT_KIND[c.step], c.who], address },
        ];
      case 'cosign':
        return [{ functionName: 'protectionState', args: [], address }];
      case 'replace':
        return [{ functionName: 'replacementProposal', args: [], address }];
    }
  });
  const asked = calls.flatMap((g, i) => (g.length > 0 ? [i] : []));
  const answers = await d.r.groups(asked.map((i) => calls[i]), label, block);
  const by = new Map(asked.map((i, j) => [i, answers[j]]));
  return cs.map((c, i) => {
    const p = protection.get(c.account);
    if (p === undefined) return undefined;
    // An account with no vault has nothing waiting.
    if (!by.has(i)) return 'over';
    const a = by.get(i)!;
    return a.some((x) => x === undefined) ? undefined : standing(c, p, a);
  });
}

/** A change's standing from its answers ({@link standings}). */
function standing(c: Change, p: DiamondProtection, a: readonly unknown[]): Standing {
  switch (c.t) {
    case 'vault': {
      // 0 when none is alive; another time when it was asked again since.
      if (BigInt(a[0] as bigint) !== c.askedAt) return 'over';
      const [readyAt, lapsesAt] = (a[1] as readonly bigint[]).map(BigInt);
      // Read apart from the first answer, so one block may lie between them.
      return readyAt === 0n ? 'over' : { readyAt, lapsesAt, tag: `0:${lapsesAt}` };
    }
    case 'cosign': {
      // The Diamond gives only when the switch-off may be applied, not when it
      // was asked. That time is `askedAt + max(wait, delay)` by the vault's
      // rule (`LibVaultWaiting.readyAt`), so the row's own change is the one
      // whose request time gives it; it lapses one delay later.
      const delay = BigInt((a[0] as VaultProtectionState)[2]);
      const readyAt = BigInt(p[2]);
      if (readyAt === 0n || readyAt !== c.askedAt + (c.wait > delay ? c.wait : delay)) return 'over';
      const lapsesAt = readyAt + delay;
      return { readyAt, lapsesAt, tag: `0:${lapsesAt}` };
    }
    case 'replace': {
      const [nominee, , readyAt, round, lapsesAt] = a[0] as readonly [Address, Address, bigint, number, bigint];
      if (lower(nominee) !== c.nominee || BigInt(readyAt) === 0n) return 'over';
      return { readyAt: BigInt(readyAt), lapsesAt: BigInt(lapsesAt), tag: `${round}:${lapsesAt}` };
    }
  }
}
