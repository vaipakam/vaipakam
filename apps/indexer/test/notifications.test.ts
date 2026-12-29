/**
 * In-app notification center (#1213 / E-11) — the materialization
 * contract, pinned. `planNotifications` is the pure recipient/dedup
 * resolver; `materializeNotifications` runs it over the REAL migrated
 * schema (via the sqlite D1 shim) and INSERT-OR-IGNOREs the rows.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  planNotifications,
  planOwnerNotifications,
  materializeNotifications,
  EVENT_NOTIF_MAP,
  EVENT_OWNER_NOTIF_MAP,
  type NotifSourceLog,
} from '../src/notifications';
import { createSqliteD1, type SqliteD1 } from './helpers/sqliteD1';
import { loanOpenedTermsData, planTermsAlertNotifications } from '@vaipakam/lib/termsAlertNotifications';
import { getDeployment } from '@vaipakam/contracts/deployments';
import { notifiedFloor, notifiedFrontier, planNotifiedWatermark, replayNotificationsFromArchive, reviveArchiveArgs } from '../src/notifications';

const MIGRATIONS_DIR = new URL('../migrations/', import.meta.url);
const ALL_MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(new URL(f, MIGRATIONS_DIR), 'utf8'));

const LENDER = '0x00000000000000000000000000000000000000aa';
const BORROWER = '0x00000000000000000000000000000000000000bb';
const BUYER = '0x00000000000000000000000000000000000000cc';
const ZERO = '0x0000000000000000000000000000000000000000';

const log = (
  eventName: string,
  loanId: number | bigint,
  blockNumber = 100n,
  logIndex = 0,
): NotifSourceLog => ({
  eventName,
  args: { loanId: typeof loanId === 'bigint' ? loanId : BigInt(loanId) },
  blockNumber,
  logIndex,
});

const parties = (
  lender: string | null,
  borrower: string | null,
  lenderCur = lender,
  borrowerCur = borrower,
  // Default to a TERMINAL projected status so the terminal-kind gate
  // (Codex #1292 r7) passes for the repaid/defaulted/internal-match cases;
  // loan_matched cases ignore status. `isSaleVehicle` defaults off.
  status: string | null = 'repaid',
  isSaleVehicle = false,
) => ({
  lender,
  borrower,
  lenderCurrentOwner: lenderCur,
  borrowerCurrentOwner: borrowerCur,
  status,
  isSaleVehicle,
});

describe('planNotifications', () => {
  // #4537 C3b — one event, two forms, told apart by `kind`.
  it('maps BasketRepaySettled by kind: full to both as loan_repaid, partial to the lender as partial_repay', () => {
    const withKind = (kind: number): NotifSourceLog => ({ ...log('BasketRepaySettled', 7), args: { loanId: 7n, kind } });
    const full = planNotifications(84532, [withKind(4)], new Map([[7, parties(LENDER, BORROWER)]]), new Map(), 1);
    expect(full.map((r) => [r.recipient, r.kind])).toEqual([
      [LENDER, 'loan_repaid'],
      [BORROWER, 'loan_repaid'],
    ]);
    const partial = planNotifications(84532, [withKind(5)], new Map([[7, parties(LENDER, BORROWER, LENDER, BORROWER, 'active')]]), new Map(), 1);
    expect(partial.map((r) => [r.recipient, r.kind])).toEqual([[LENDER, 'partial_repay']]);
    // The full form's terminal row waits for the projected close.
    expect(planNotifications(84532, [withKind(4)], new Map([[7, parties(LENDER, BORROWER, LENDER, BORROWER, 'active')]]), new Map(), 1)).toEqual([]);
    // #4537 C3c — the exit run's close (6) and reduce (7) read the same way.
    expect(planNotifications(84532, [withKind(6)], new Map([[7, parties(LENDER, BORROWER)]]), new Map(), 1).map((r) => [r.recipient, r.kind])).toEqual([
      [LENDER, 'loan_repaid'],
      [BORROWER, 'loan_repaid'],
    ]);
    expect(planNotifications(84532, [withKind(7)], new Map([[7, parties(LENDER, BORROWER, LENDER, BORROWER, 'active')]]), new Map(), 1).map((r) => [r.recipient, r.kind])).toEqual([[LENDER, 'partial_repay']]);
    expect(planNotifications(84532, [withKind(9)], new Map([[7, parties(LENDER, BORROWER)]]), new Map(), 1)).toEqual([]);
  });

  it('materializes both parties for a both-sided event', () => {
    const rows = planNotifications(
      84532,
      [log('LoanInitiated', 7)],
      new Map([[7, parties(LENDER, BORROWER)]]),
      new Map([[100n, 1000]]),
      9999,
    );
    expect(rows.map((r) => r.recipient).sort()).toEqual([LENDER, BORROWER].sort());
    expect(rows.every((r) => r.kind === 'loan_matched')).toBe(true);
    expect(rows.every((r) => r.createdAt === 1000)).toBe(true); // block time
  });

  it('tells the side holders an opening names, and the record parties as such when they differ (#3744)', () => {
    const HOLDER_L = '0x00000000000000000000000000000000000000ee';
    const opening: NotifSourceLog = {
      eventName: 'LoanInitiated',
      args: { loanId: 7n, lender: LENDER, borrower: BORROWER, lenderHolder: HOLDER_L, borrowerHolder: BUYER },
      blockNumber: 100n,
      logIndex: 0,
    };
    // The indexer seeded the current holders from the opening.
    const rows = planNotifications(84532, [opening], new Map([[7, parties(LENDER, BORROWER, HOLDER_L, BUYER)]]), new Map(), 1);
    const told = rows.map((r) => [r.recipient, r.dataJson === null ? null : JSON.parse(r.dataJson).recordParty ?? null]);
    expect(told).toEqual([
      [HOLDER_L, null],
      [BUYER, null],
      [LENDER, 'lender'],
      [BORROWER, 'borrower'],
    ]);
    expect(new Set(rows.map((r) => r.dedupKey)).size).toBe(4);
    // A token that never moved: one row per wallet, none as a record party.
    const plain: NotifSourceLog = { ...opening, args: { ...opening.args, lenderHolder: LENDER, borrowerHolder: BORROWER } };
    const same = planNotifications(84532, [plain], new Map([[7, parties(LENDER, BORROWER)]]), new Map(), 1);
    expect(same.map((r) => r.recipient)).toEqual([LENDER, BORROWER]);
    expect(same.every((r) => r.dataJson === null || JSON.parse(r.dataJson).recordParty === undefined)).toBe(true);
  });

  it('materializes only the lender for partial_repay', () => {
    const rows = planNotifications(
      84532,
      [log('PartialRepaid', 7)],
      new Map([[7, parties(LENDER, BORROWER)]]),
      new Map(),
      9999,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].recipient).toBe(LENDER);
    expect(rows[0].kind).toBe('partial_repay');
    expect(rows[0].createdAt).toBe(9999); // nowSec fallback (no block ts)
  });

  it('resolves the CURRENT position-NFT holder, not the origination party (Codex #1292 r3)', () => {
    // The lender side was sold to BUYER (current owner) — the design's
    // ownership discipline routes the row to the current holder (who owns
    // the claim), not the exited origination lender.
    const rows = planNotifications(
      84532,
      [log('LoanRepaid', 7)],
      new Map([[7, parties(LENDER, BORROWER, BUYER, BORROWER)]]),
      new Map(),
      1,
    );
    expect(rows.map((r) => r.recipient).sort()).toEqual([BUYER, BORROWER].sort());
    expect(rows.some((r) => r.recipient === LENDER)).toBe(false);
  });

  it('skips a burned side (0x0 current owner)', () => {
    // A side whose position token is already burned
    // (lender_current_owner → 0x0) is not notified; only the live
    // borrower is.
    const rows = planNotifications(
      84532,
      [log('HFLiquidationTriggered', 7)],
      new Map([[7, parties(LENDER, BORROWER, ZERO, BORROWER)]]),
      new Map(),
      1,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].recipient).toBe(BORROWER);
    expect(rows[0].kind).toBe('loan_defaulted');
  });

  it('tells both holders their claim is ready when a fallback loan is finished in kind (#3865)', () => {
    // FallbackFinishedInKind terminalizes FallbackPending -> Defaulted with
    // no LoanDefaulted companion; both position tokens stay live (each side
    // collects with its ordinary claim), so both current holders get a row.
    // The caller who ran the step is not a party and gets none.
    const rows = planNotifications(
      84532,
      [{ eventName: 'FallbackFinishedInKind', args: { loanId: 7n, caller: BUYER }, blockNumber: 100n, logIndex: 0 }],
      new Map([[7, parties(LENDER, BORROWER)]]),
      new Map([[100n, 1000]]),
      1,
    );
    expect(rows.map((r) => r.recipient).sort()).toEqual([LENDER, BORROWER].sort());
    expect(rows.every((r) => r.kind === 'loan_defaulted')).toBe(true);
    expect(EVENT_NOTIF_MAP.FallbackFinishedInKind).toEqual({ kind: 'loan_defaulted', recipients: 'both' });
  });

  it('self-dedups a wallet on both sides of its own loan', () => {
    const rows = planNotifications(
      84532,
      [log('LoanRepaid', 7)],
      new Map([[7, parties(LENDER, LENDER)]]),
      new Map(),
      1,
    );
    expect(rows).toHaveLength(1);
  });

  it('reads the alt loan-id arg for offset / refinance close-outs (Codex #1292 r6)', () => {
    // OffsetCompleted(originalLoanId, …) and LoanRefinanced(oldLoanId, …)
    // name the closed loan differently than `loanId`.
    const offset = planNotifications(
      84532,
      [{ eventName: 'OffsetCompleted', args: { originalLoanId: 7n }, blockNumber: 1n, logIndex: 0 }],
      new Map([[7, parties(LENDER, BORROWER)]]),
      new Map(),
      1,
    );
    expect(offset.map((r) => r.loanId)).toEqual([7, 7]);
    expect(offset.every((r) => r.kind === 'loan_repaid')).toBe(true);

    const refi = planNotifications(
      84532,
      [{ eventName: 'LoanRefinanced', args: { oldLoanId: 9n, newLoanId: 10n }, blockNumber: 1n, logIndex: 0 }],
      new Map([[9, parties(LENDER, BORROWER)]]),
      new Map(),
      1,
    );
    // The OLD (closed) loan gets the row; the new loan gets its own
    // LoanInitiated → loan_matched.
    expect(refi.map((r) => r.loanId)).toEqual([9, 9]);
  });

  it('fans an internal-match close out to every leg (multi-loan event)', () => {
    // InternalMatchExecuted carries loanIdA/B/C; a two-way match sets C=0.
    const rows = planNotifications(
      84532,
      [
        {
          eventName: 'InternalMatchExecuted',
          args: { loanIdA: 4n, loanIdB: 5n, loanIdC: 0n },
          blockNumber: 100n,
          logIndex: 0,
        },
      ],
      new Map([
        [4, parties(LENDER, BORROWER)],
        [5, parties(BUYER, BORROWER)],
      ]),
      new Map(),
      1,
    );
    // Loan 4 → LENDER + BORROWER; loan 5 → BUYER + BORROWER; loan 0 skipped.
    expect(rows.map((r) => r.loanId).sort()).toEqual([4, 4, 5, 5]);
    expect(rows.every((r) => r.kind === 'internal_matched')).toBe(true);
    // A shared party across legs still gets one row PER leg (distinct loanId).
    expect(rows.filter((r) => r.recipient === BORROWER).map((r) => r.loanId).sort()).toEqual([4, 5]);
  });

  it('suppresses a PARTIAL internal-match leg (loan still active) but keeps a closed leg (Codex #1292 r7)', () => {
    // Loan 4 fully closed (status 'internal_matched'); loan 5 only
    // partial-matched (still 'active', principal reduced). Only the closed
    // leg gets a "closed — check the Claim Center" row.
    const rows = planNotifications(
      84532,
      [
        {
          eventName: 'InternalMatchExecuted',
          args: { loanIdA: 4n, loanIdB: 5n, loanIdC: 0n },
          blockNumber: 100n,
          logIndex: 0,
        },
      ],
      new Map([
        [4, parties(LENDER, BORROWER, LENDER, BORROWER, 'internal_matched')],
        [5, parties(BUYER, BORROWER, BUYER, BORROWER, 'active')],
      ]),
      new Map(),
      1,
    );
    expect(rows.map((r) => r.loanId).sort()).toEqual([4, 4]); // only leg 4
    expect(rows.every((r) => r.kind === 'internal_matched')).toBe(true);
  });

  it('defers an HF-liquidation terminal row while the loan is still active in D1 (Codex #1292 r7 / #1293)', () => {
    // The indexer does not yet project HFLiquidationTriggered /
    // LiquidationDiscounted to 'defaulted' (issue #1293), so the loan stays
    // 'active'; the terminal-status gate suppresses the loan_defaulted row
    // until that projection lands (it then auto-activates).
    for (const ev of ['HFLiquidationTriggered', 'LiquidationDiscounted']) {
      const rows = planNotifications(
        84532,
        [log(ev, 7)],
        new Map([[7, parties(LENDER, BORROWER, LENDER, BORROWER, 'active')]]),
        new Map(),
        1,
      );
      expect(rows).toHaveLength(0);
    }
    // Once the indexer projects the loan to 'defaulted', the SAME event maps
    // through to both holders.
    const flowed = planNotifications(
      84532,
      [log('HFLiquidationTriggered', 7)],
      new Map([[7, parties(LENDER, BORROWER, LENDER, BORROWER, 'defaulted')]]),
      new Map(),
      1,
    );
    expect(flowed.map((r) => r.recipient).sort()).toEqual([LENDER, BORROWER].sort());
    expect(flowed.every((r) => r.kind === 'loan_defaulted')).toBe(true);
  });

  it('skips a loan_matched row for a lender-sale VEHICLE bookkeeping loan (Codex #1292 r7)', () => {
    const rows = planNotifications(
      84532,
      [log('LoanInitiated', 7)],
      new Map([
        [7, parties(LENDER, BORROWER, LENDER, BORROWER, 'active', /* isSaleVehicle */ true)],
      ]),
      new Map(),
      1,
    );
    expect(rows).toHaveLength(0);
  });

  it('ignores unmapped events and unknown loans', () => {
    expect(
      planNotifications(84532, [log('OfferCreated', 1)], new Map(), new Map(), 1),
    ).toHaveLength(0);
    expect(
      planNotifications(84532, [log('LoanRepaid', 7)], new Map(), new Map(), 1),
    ).toHaveLength(0); // no parties row → no recipient
  });

  it('every mapped event kind resolves to a known notification kind', () => {
    for (const m of Object.values(EVENT_NOTIF_MAP)) {
      expect(typeof m.kind).toBe('string');
      expect(['both', 'lender', 'borrower']).toContain(m.recipients);
    }
  });

  it('maps the swap-to-repay and liquidation paths that have no LoanRepaid/Defaulted companion (Codex #1292 r1)', () => {
    // These emit only their own event on-chain, so without a direct
    // mapping the affected wallets would get no inbox row.
    expect(EVENT_NOTIF_MAP.SwapToRepayExecuted).toEqual({
      kind: 'loan_repaid',
      recipients: 'both',
    });
    expect(EVENT_NOTIF_MAP.SwapToRepayPartialExecuted).toEqual({
      kind: 'partial_repay',
      recipients: 'lender',
    });
    // Terminal HF liquidations emit only HFLiquidationTriggered /
    // LiquidationDiscounted (no LoanDefaulted companion) — mapped so a
    // real HF liquidation still produces a terminal row (Codex #1292 r4).
    expect(EVENT_NOTIF_MAP.HFLiquidationTriggered).toEqual({
      kind: 'loan_defaulted',
      recipients: 'both',
    });
    expect(EVENT_NOTIF_MAP.LiquidationDiscounted).toEqual({
      kind: 'loan_defaulted',
      recipients: 'both',
    });

    const rows = planNotifications(
      84532,
      [log('SwapToRepayExecuted', 7)],
      new Map([[7, parties(LENDER, BORROWER)]]),
      new Map(),
      1,
    );
    expect(rows.map((r) => r.recipient).sort()).toEqual([LENDER, BORROWER].sort());
    expect(rows.every((r) => r.kind === 'loan_repaid')).toBe(true);
  });

  it('chunks the party lookup so a >99-loan scan does not overflow D1 binds', async () => {
    // 120 distinct notification-worthy loans in one scan: the single-IN
    // query would exceed D1's 100-bind cap and (fail-open) skip the whole
    // scan; chunking keeps every row.
    const h = createSqliteD1(ALL_MIGRATIONS);
    const logs: NotifSourceLog[] = [];
    for (let id = 1; id <= 120; id++) {
      seedLoan(h, id, LENDER, BORROWER);
      logs.push(log('LoanRepaid', id, BigInt(100 + id), 0));
    }
    await materializeNotifications(h.d1 as never, 84532, logs, new Map(), 999);
    const n = (
      h.db.prepare('SELECT COUNT(*) AS n FROM notifications').get() as { n: number }
    ).n;
    expect(n).toBe(240); // 120 loans × both parties
  });
});

function seedLoan(
  h: SqliteD1,
  loanId: number,
  lender: string,
  borrower: string,
  lenderCur = lender,
  borrowerCur = borrower,
  status = 'repaid',
  isSaleVehicle = 0,
) {
  h.db
    .prepare(
      `INSERT INTO loans (chain_id, loan_id, offer_id, status, lender, borrower,
         principal, collateral_amount, asset_type, collateral_asset_type,
         lending_asset, collateral_asset, duration_days, token_id,
         collateral_token_id, lender_token_id, borrower_token_id,
         lender_current_owner, borrower_current_owner, interest_rate_bps,
         start_time, start_block, start_at, updated_at, is_sale_vehicle)
       VALUES (84532, ?, 1, ?, ?, ?, '100', '200', 0, 0, '0xlend', '0xcoll',
         30, '0', '0', '1', '2', ?, ?, 500, 0, 0, 0, 0, ?)`,
    )
    .run(loanId, status, lender, borrower, lenderCur, borrowerCur, isSaleVehicle);
}

describe('materializeNotifications (over the migrated schema)', () => {
  const setup = () => createSqliteD1(ALL_MIGRATIONS);
  const countRows = (h: SqliteD1) =>
    (h.db.prepare('SELECT COUNT(*) AS n FROM notifications').get() as { n: number }).n;

  it('inserts one row per recipient and is idempotent on re-run', async () => {
    const h = setup();
    seedLoan(h, 7, LENDER, BORROWER);
    const logs = [log('LoanInitiated', 7)];
    await materializeNotifications(h.d1 as never, 84532, logs, new Map([[100n, 500]]), 999);
    expect(countRows(h)).toBe(2);
    const rows = h.db
      .prepare('SELECT recipient, kind, loan_id FROM notifications ORDER BY recipient')
      .all() as Array<{ recipient: string; kind: string; loan_id: number }>;
    expect(rows.map((r) => r.recipient)).toEqual([LENDER, BORROWER].sort());
    expect(rows.every((r) => r.kind === 'loan_matched' && r.loan_id === 7)).toBe(true);

    // Re-scan the same event → INSERT OR IGNORE, no duplicates.
    await materializeNotifications(h.d1 as never, 84532, logs, new Map([[100n, 500]]), 999);
    expect(countRows(h)).toBe(2);
  });

  it('skips a sale-vehicle bookkeeping loan over the real schema (reads is_sale_vehicle) (Codex #1292 r7)', async () => {
    const h = setup();
    // A normal matched loan → 2 rows; a sale-vehicle temp loan → 0 rows.
    seedLoan(h, 7, LENDER, BORROWER, LENDER, BORROWER, 'active', 0);
    seedLoan(h, 8, LENDER, BORROWER, LENDER, BORROWER, 'active', 1);
    await materializeNotifications(
      h.d1 as never,
      84532,
      [log('LoanInitiated', 7), log('LoanInitiated', 8)],
      new Map(),
      999,
    );
    const rows = h.db
      .prepare('SELECT loan_id FROM notifications ORDER BY loan_id')
      .all() as Array<{ loan_id: number }>;
    expect(rows.map((r) => r.loan_id)).toEqual([7, 7]); // loan 8 suppressed
  });

  it('defers an HF terminal over the real schema while the loan is active (Codex #1292 r7)', async () => {
    const h = setup();
    seedLoan(h, 7, LENDER, BORROWER, LENDER, BORROWER, 'active', 0);
    await materializeNotifications(
      h.d1 as never,
      84532,
      [log('HFLiquidationTriggered', 7)],
      new Map(),
      999,
    );
    expect(countRows(h)).toBe(0);
  });

  it('does nothing when the scan has no notification-worthy events', async () => {
    const h = setup();
    seedLoan(h, 7, LENDER, BORROWER);
    await materializeNotifications(
      h.d1 as never,
      84532,
      [log('OfferCreated', 7), log('AutoDailyDeducted', 7)],
      new Map(),
      999,
    );
    expect(countRows(h)).toBe(0);
  });
});

// ─── RL-3 (#1956) — the free pre-expiry notice, addressed to the entry owner ───

const OWNER = '0x00000000000000000000000000000000000000Dd';
const rewardLog = (
  eventName: string,
  entryId: bigint,
  user: string = OWNER,
  blockNumber = 200n,
  logIndex = 0,
  extra: Record<string, unknown> = {},
): NotifSourceLog => ({ eventName, args: { entryId, user, ...extra }, blockNumber, logIndex });

describe('planOwnerNotifications (RL-3)', () => {
  it('maps the last-call and the removal point to the OWNER the event names, with the entry in data', () => {
    const rows = planOwnerNotifications(
      84532,
      [
        rewardLog('RewardEntryExpiryArmed', 9n, OWNER, 200n, 0, { finalNoticeFrom: 1_800_000_000n }),
        rewardLog('RewardEntryExpiryBegun', 9n, OWNER, 201n, 3),
        rewardLog('RewardEntryHorizonStamped', 9n), // the schedule signal: no inbox row
      ],
      new Map([[200n, 1_700_000_000]]),
      42,
    );
    expect(rows.map((r) => r.kind)).toEqual(['reward_final_notice', 'reward_expired']);
    expect(rows.every((r) => r.recipient === OWNER.toLowerCase() && r.loanId === null)).toBe(true);
    expect(JSON.parse(rows[0].dataJson!)).toEqual({ entryId: '9', finalNoticeFrom: 1_800_000_000 });
    expect(JSON.parse(rows[1].dataJson!)).toEqual({ entryId: '9' });
    expect(rows[0].createdAt, 'block time when known').toBe(1_700_000_000);
    expect(rows[1].createdAt, 'now otherwise').toBe(42);
  });

  it('a re-armed entry (horizon reconfiguration) notifies AGAIN — the key carries the event, not just the entry', () => {
    const rows = planOwnerNotifications(
      84532,
      [rewardLog('RewardEntryExpiryArmed', 9n, OWNER, 200n, 0), rewardLog('RewardEntryExpiryArmed', 9n, OWNER, 900n, 1)],
      new Map(),
      0,
    );
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.dedupKey)).size).toBe(2);
  });

  it('writes nothing for a missing or zero owner, or a malformed entry id', () => {
    expect(
      planOwnerNotifications(
        84532,
        [
          rewardLog('RewardEntryExpiryArmed', 9n, ZERO),
          { eventName: 'RewardEntryExpiryArmed', args: { entryId: 9n }, blockNumber: 1n, logIndex: 0 },
          { eventName: 'RewardEntryExpiryArmed', args: { entryId: 'x', user: OWNER }, blockNumber: 1n, logIndex: 0 },
        ],
        new Map(),
        0,
      ),
    ).toEqual([]);
  });

  it('owner and loan maps never overlap (a reward event is not a loan event)', () => {
    for (const k of Object.keys(EVENT_OWNER_NOTIF_MAP)) expect(k in EVENT_NOTIF_MAP).toBe(false);
  });
});

describe('materializeNotifications — RL-3 owner rows (over the migrated schema)', () => {
  it('writes the owner row with its data, idempotently, with no loan anywhere in the scan', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    const logs = [rewardLog('RewardEntryExpiryArmed', 9n, OWNER, 200n, 0, { finalNoticeFrom: 1_800_000_000n })];
    await materializeNotifications(h.d1 as never, 84532, logs, new Map(), 999);
    await materializeNotifications(h.d1 as never, 84532, logs, new Map(), 999);
    const rows = h.db
      .prepare('SELECT recipient, kind, loan_id, data_json FROM notifications')
      .all() as Array<{ recipient: string; kind: string; loan_id: number | null; data_json: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ recipient: OWNER.toLowerCase(), kind: 'reward_final_notice', loan_id: null });
    expect(JSON.parse(rows[0].data_json)).toEqual({ entryId: '9', finalNoticeFrom: 1_800_000_000 });
  });

  it('a failed loan-party lookup writes the owner row, then FAILS the scan so the watermark holds (Codex #2489 r8)', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    h.db.exec('DROP TABLE loans'); // the party lookup now throws → null → the loan rows cannot be planned
    // Mutation: resolve anyway → the caller stamps the watermark past a scan
    // whose one-shot loan rows (a match, a close-out) were never written.
    await expect(
      materializeNotifications(
        h.d1 as never,
        84532,
        [log('LoanInitiated', 7), rewardLog('RewardEntryExpiryBegun', 9n)],
        new Map(),
        999,
      ),
    ).rejects.toThrow(/loan-party lookup failed/);
    const kinds = (h.db.prepare('SELECT kind FROM notifications').all() as Array<{ kind: string }>).map((r) => r.kind);
    expect(kinds, 'the owner row still landed before the failure').toEqual(['reward_expired']);
  });

  it('a scan with no loan events never fails on the loan path', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    h.db.exec('DROP TABLE loans');
    await expect(
      materializeNotifications(h.d1 as never, 84532, [rewardLog('RewardEntryExpiryBegun', 9n)], new Map(), 999),
    ).resolves.toBe(1);
  });
});


// ─── #2489 r3 — the `notified` watermark means what it says ─────────────────

describe('a failed notification insert is never silent (Codex #2489 r3)', () => {
  it('materializeNotifications lets the insert failure propagate, so the watermark cannot advance over it', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    h.db.exec('DROP TABLE notifications');
    await expect(
      materializeNotifications(h.d1 as never, 84532, [rewardLog('RewardEntryExpiryArmed', 9n)], new Map(), 999),
    ).rejects.toThrow();
  });
});

describe('replayNotificationsFromArchive — the rows re-derived from activity_events', () => {
  const seedEvent = (h: SqliteD1, block: number, logIndex: number, kind: string, args: Record<string, unknown>) =>
    h.db
      .prepare(
        `INSERT INTO activity_events (chain_id, block_number, log_index, tx_hash, kind, args_json, block_at)
         VALUES (84532, ?, ?, ?, ?, ?, ?)`,
      )
      .run(block, logIndex, `0x${block.toString(16).padStart(64, '0')}`, kind, JSON.stringify(args), 1_000 + block);
  const kinds = (h: SqliteD1) =>
    (h.db.prepare('SELECT kind, block_number FROM notifications ORDER BY block_number, recipient').all() as Array<{
      kind: string;
      block_number: number;
    }>).map((r) => `${r.kind}@${r.block_number}`);

  it('revives the archive ids (decimal strings) to bigints — or every loan row would be dropped while reporting success', () => {
    const args = reviveArchiveArgs('{"loanId":"7","user":"0x00000000000000000000000000000000000000Dd","ok":true,"n":3,"s":"abc"}');
    expect(args).toEqual({ loanId: 7n, user: '0x00000000000000000000000000000000000000Dd', ok: true, n: 3, s: 'abc' });
  });

  it('re-derives owner AND loan rows in the window, idempotently; a row outside the window waits for its own replay', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    seedLoan(h, 7, LENDER, BORROWER);
    // The archive as the indexer writes it: bigints as decimal strings.
    seedEvent(h, 150, 0, 'LoanInitiated', { loanId: '7' });
    seedEvent(h, 200, 0, 'RewardEntryExpiryArmed', { entryId: '9', user: OWNER, finalNoticeFrom: '1800000000' });
    seedEvent(h, 300, 0, 'LoanInitiated', { loanId: '7' }); // past the window
    seedEvent(h, 210, 0, 'OfferCreated', { offerId: '1' }); // not notification-worthy
    expect(await replayNotificationsFromArchive(h.d1 as never, 84532, 100n, 250n, 999)).toBe(3);
    expect(kinds(h)).toEqual(['loan_matched@150', 'loan_matched@150', 'reward_final_notice@200']);
    const data = (h.db.prepare("SELECT data_json FROM notifications WHERE kind = 'reward_final_notice'").get() as { data_json: string }).data_json;
    expect(JSON.parse(data)).toEqual({ entryId: '9', finalNoticeFrom: 1_800_000_000 });
    expect(await replayNotificationsFromArchive(h.d1 as never, 84532, 100n, 250n, 999), 'idempotent').toBe(0);
    expect(await replayNotificationsFromArchive(h.d1 as never, 84532, 250n, 300n, 999), 'the next window').toBe(2);
    expect(await replayNotificationsFromArchive(h.d1 as never, 1, 0n, 999n, 999), 'another chain').toBe(0);
  });

  it('throws when its own insert fails, so the caller leaves the watermark where it was', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    seedEvent(h, 200, 0, 'RewardEntryExpiryArmed', { entryId: '9', user: OWNER });
    h.db.exec('DROP TABLE notifications');
    await expect(replayNotificationsFromArchive(h.d1 as never, 84532, 100n, 250n, 999)).rejects.toThrow();
  });
});

describe('notifiedFrontier — the proven-written frontier the planner starts from (security review of #2489)', () => {
  it('is the higher of the keeper stamp and the written cursor; null only when neither exists', () => {
    expect(notifiedFrontier(null, null)).toBeNull();
    expect(notifiedFrontier(null, 500n), 'a catch-up proved rows before any head stamp').toBe(500n);
    expect(notifiedFrontier(700n, null)).toBe(700n);
    expect(notifiedFrontier(700n, 500n)).toBe(700n);
    expect(notifiedFrontier(500n, 900n), 'written ahead of the stamp: no routine replay of 501..900').toBe(900n);
  });
});

describe('notifiedFloor — where a failed insert pins the watermark (one rule for head and catch-up passes)', () => {
  it('a failed insert pins a never-stamped chain just below its scan; a stamped one only when the scan is below the stamp', () => {
    expect(notifiedFloor(null, 400n, false)).toBe(399n);
    expect(notifiedFloor(1000n, 900n, false), 're-scan below the watermark').toBe(899n);
    expect(notifiedFloor(300n, 400n, false), 'the watermark already sits below the scan').toBeNull();
    expect(notifiedFloor(399n, 400n, false), 'exactly at the floor: nothing to write').toBeNull();
  });
  it('proves nothing on a successful or quiet tick', () => {
    expect(notifiedFloor(null, 400n, true)).toBeNull();
    expect(notifiedFloor(null, null, false)).toBeNull();
    expect(notifiedFloor(1000n, 900n, true)).toBeNull();
  });
});

describe('the scan tail remembers a failed insert on a catch-up pass short of the head (Codex #2489 r6)', () => {
  // Source-shape pin, as the healer tests pin their order: there is no tick
  // harness, and this wiring is exactly what the finding showed missing.
  const src = readFileSync(new URL('../src/chainIndexer.ts', import.meta.url), 'utf8');
  it('stamps at the head, and otherwise holds the watermark below a failed scan', () => {
    const gate = src.indexOf('if (scanTo === head) {\n    await stampNotifiedWatermark(env, chainId, scanTo, scanFrom, notifiedOk);');
    expect(gate).toBeGreaterThan(-1);
    const tail = src.slice(gate, gate + 700);
    // #1349 M5 — the loop-closure time stamp is written in the CAUGHT-UP
    // branch only (a pass short of the head records no "ingested before").
    expect(tail).toContain('await _stampIngestedBeforeTime(env, chainId, settledHead.timestamp);\n  } else if (!notifiedOk) {');
    expect(tail).toContain('} else if (!notifiedOk) {\n    await holdNotifiedWatermark(env, chainId, scanFrom);');
    // A catch-up pass whose insert landed advances the WRITTEN frontier (never
    // the keeper stamp), so the head pass does not replay it.
    expect(tail).toContain('} else {\n    await advanceNotifiedWritten(env, chainId, scanTo);');
  });
  it('the planner starts from the proven-written frontier, and every hold lowers both cursors', () => {
    const read = src.slice(src.indexOf('async function readNotifiedWatermark('), src.indexOf('\n}\n', src.indexOf('async function readNotifiedWatermark(')));
    expect(read).toContain('notifiedFrontier(stamp, written)');
    const stamp = src.slice(src.indexOf('async function stampNotifiedWatermark('), src.indexOf('async function advanceNotifiedWritten('));
    expect(stamp).toContain("await _writeNotifiedCursor(env, chainId, NOTIFIED_WRITTEN_CURSOR_KIND, plan.holdAt);");
    expect(stamp).toContain("await _writeNotifiedCursor(env, chainId, NOTIFIED_WRITTEN_CURSOR_KIND, stampTo);");
    const hold = src.slice(src.indexOf('async function holdNotifiedWatermark('), src.indexOf('\n}\n', src.indexOf('async function holdNotifiedWatermark(')));
    expect(hold).toContain("await _writeNotifiedCursor(env, chainId, NOTIFIED_WRITTEN_CURSOR_KIND, hold);");
  });
  it('the hold and the head stamp share one floor rule, and a failed replay writes the hold', () => {
    const hold = src.slice(src.indexOf('async function holdNotifiedWatermark('), src.indexOf('\n}\n', src.indexOf('async function holdNotifiedWatermark(')));
    expect(hold).toContain('notifiedFloor(await readNotifiedWatermark(env, chainId), scanFrom, false)');
    const stamp = src.slice(src.indexOf('async function stampNotifiedWatermark('), src.indexOf('async function holdNotifiedWatermark('));
    expect(stamp).toContain('if (plan.holdAt !== undefined) {\n      await _writeNotifiedWatermark(env, chainId, plan.holdAt);');
  });
});

describe('planNotifiedWatermark — what one tick replays and where it stamps (straddles)', () => {
  it('a never-stamped chain stamps without replaying history — unless its OWN first scan failed (Codex #2489 r4)', () => {
    expect(planNotifiedWatermark(null, 500n, 400n, true)).toEqual({ stampTo: 500n });
    expect(planNotifiedWatermark(null, 500n, null, false), 'quiet tick, nothing to write').toEqual({ stampTo: 500n });
    // The first scan's insert failed: the watermark is held just below the
    // scan and the scan is replayed from the archive from there; if that
    // replay fails too, `holdAt` is written — so the next tick replays
    // exactly the failed scan, nothing older, nothing skipped (r6: the
    // previous shape stamped 399 and deferred; a lost hold left no record).
    expect(planNotifiedWatermark(null, 500n, 400n, false)).toEqual({
      replayAfter: 399n,
      replayThrough: 500n,
      stampTo: 500n,
      holdAt: 399n,
    });
    expect(planNotifiedWatermark(399n, 600n, 501n, true), 'the next tick replays the failed scan').toEqual({
      replayAfter: 399n,
      replayThrough: 500n,
      stampTo: 600n,
    });
  });

  it('a failed re-scan BELOW the stored watermark lowers it to the scan (Codex #2489 r6)', () => {
    // Mutation: replay from the stored watermark → blocks 900..1000 of the
    // failed scan are never replayed, and the stamp certifies them.
    expect(planNotifiedWatermark(1000n, 1100n, 900n, false)).toEqual({
      replayAfter: 899n,
      replayThrough: 1100n,
      stampTo: 1100n,
      holdAt: 899n,
    });
    // A failed scan above the watermark holds nothing extra: the gap replay
    // already starts below it.
    expect(planNotifiedWatermark(399n, 500n, 400n, false)).toEqual({ replayAfter: 399n, replayThrough: 500n, stampTo: 500n });
  });

  it('a healthy scanning tick (the watermark meets the fresh rows) stamps, no replay', () => {
    expect(planNotifiedWatermark(399n, 500n, 400n, true)).toEqual({ stampTo: 500n });
    expect(planNotifiedWatermark(398n, 500n, 400n, true), 'one block short: replay exactly it').toEqual({
      replayAfter: 398n,
      replayThrough: 399n,
      stampTo: 500n,
    });
  });

  it('a tick whose insert failed replays through its own end and stamps only after that', () => {
    expect(planNotifiedWatermark(399n, 500n, 400n, false)).toEqual({ replayAfter: 399n, replayThrough: 500n, stampTo: 500n });
  });

  it('a quiet tick with nothing missing just refreshes the stamp', () => {
    expect(planNotifiedWatermark(500n, 500n, null, false)).toEqual({ stampTo: 500n });
  });

  it('a long gap drains one window at a time, stamping only what was replayed', () => {
    expect(planNotifiedWatermark(0n, 50_000n, null, false, 20_000n)).toEqual({
      replayAfter: 0n,
      replayThrough: 20_000n,
      stampTo: 20_000n,
    });
    expect(planNotifiedWatermark(0n, 20_000n, null, false, 20_000n), 'the window reaches the end: stamp the end').toEqual({
      replayAfter: 0n,
      replayThrough: 20_000n,
      stampTo: 20_000n,
    });
    expect(planNotifiedWatermark(0n, 30_000n, 20_001n, true, 20_000n), 'gap ends where fresh rows begin').toEqual({
      replayAfter: 0n,
      replayThrough: 20_000n,
      stampTo: 30_000n,
    });
  });
});

// ─── #3719 — the platform's own terms and protection rows ───────────────────

describe('#3719 — terms and protection rows', () => {
  const CHAIN = 84532;
  const USDC = '0x0000000000000000000000000000000000000Ab1';
  const WETH = '0x0000000000000000000000000000000000000Ab2';
  const SITE = '0x0000000000000000000000000000000000000Ab3';
  const KEEPER = '0x0000000000000000000000000000000000000Ab4';
  const DIAMOND = getDeployment(CHAIN)!.diamond;
  const ev = (eventName: string, args: Record<string, unknown>, blockNumber = 400n, logIndex = 0): NotifSourceLog => ({
    eventName,
    args,
    blockNumber,
    logIndex,
  });
  const plan = (logs: NotifSourceLog[]) =>
    planTermsAlertNotifications(CHAIN, logs, { platform: new Set([DIAMOND.toLowerCase()]) }, new Map([[400n, 1_700]]), 9);

  it('a loan opening carries its true terms on both parties\' loan_matched rows', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    seedLoan(h, 7, LENDER, BORROWER, LENDER, BORROWER, 'active');
    const logs = [
      ev('LoanInitiated', { loanId: 7n, offerId: 3n, lender: LENDER, borrower: BORROWER, principal: 1_000_000n, collateralAmount: 5n * 10n ** 17n }, 100n, 0),
      ev('LoanInitiatedDetails', {
        loanId: 7n,
        lender: LENDER,
        borrower: BORROWER,
        details: {
          principalAsset: USDC,
          interestRateBps: 1_250n,
          durationDays: 30n,
          dueTimestamp: 1_800_000_000n,
          assetType: 0,
          collateralAssetType: 0,
          collateralAsset: WETH,
          collateralAmount: 5n * 10n ** 17n,
          integrator: SITE,
          warnings: 2,
          rateFromLink: false,
        },
      }, 100n, 1),
    ];
    await materializeNotifications(h.d1 as never, CHAIN, logs, new Map([[100n, 500]]), 999);
    const rows = h.db.prepare('SELECT recipient, kind, data_json FROM notifications ORDER BY recipient').all() as Array<{
      recipient: string;
      kind: string;
      data_json: string;
    }>;
    expect(rows.map((r) => r.kind)).toEqual(['loan_matched', 'loan_matched']);
    for (const r of rows) {
      expect(JSON.parse(r.data_json)).toEqual({
        principal: '1000000',
        collateralAmount: '500000000000000000',
        principalAsset: USDC.toLowerCase(),
        collateralAsset: WETH.toLowerCase(),
        assetType: 0,
        collateralAssetType: 0,
        rateBps: 1_250,
        durationDays: 30,
        dueAt: 1_800_000_000,
        rateFromLink: false,
        integrator: SITE.toLowerCase(),
        warnings: 2,
      });
    }
  });

  it('an NFT rental keeps the rented NFT, its quantity and the payment token of its daily fee', () => {
    const NFT = '0x0000000000000000000000000000000000000Ab4';
    const bag = loanOpenedTermsData(
      { principal: 1_000_000n, collateralAmount: 0n },
      {
        details: {
          principalAsset: NFT,
          assetType: 2,
          tokenId: 42n,
          quantity: 3n,
          prepayAsset: USDC,
          collateralAssetType: 1,
          collateralAsset: WETH,
          collateralTokenId: 9n,
          collateralQuantity: 1n,
          interestRateBps: 0n,
          durationDays: 7n,
        },
      },
    );
    expect(bag).toMatchObject({
      principal: '1000000',
      principalAsset: NFT.toLowerCase(),
      assetType: 2,
      tokenId: '42',
      quantity: '3',
      prepayAsset: USDC.toLowerCase(),
      collateralTokenId: '9',
      collateralQuantity: '1',
    });
    // An ERC-20 leg's zero token id, quantity and prepay token say nothing.
    const erc20 = loanOpenedTermsData(
      { principal: 5n },
      { details: { principalAsset: USDC, assetType: 0, tokenId: 0n, quantity: 0n, prepayAsset: ZERO, collateralAssetType: 0, collateralTokenId: 0n, collateralQuantity: 0n } },
    );
    expect(erc20).toEqual({ principal: '5', principalAsset: USDC.toLowerCase(), assetType: 0, collateralAssetType: 0 });
  });

  it('an NFT rental offer keeps the rented NFT\'s id; an ERC-20 offer carries none', () => {
    const NFT = '0x0000000000000000000000000000000000000Ab4';
    const fields = (assetType: number) => ({ offerType: 0, assetType, collateralAssetType: 0, amount: 1_000_000n, tokenId: assetType === 0 ? 0n : 42n, durationDays: 7n });
    const rows = plan([
      ev('OfferCreatedDetails', { offerId: 12n, creator: LENDER, lendingAsset: NFT, fields: fields(1) }, 400n, 0),
      ev('OfferCreatedDetails', { offerId: 13n, creator: LENDER, lendingAsset: USDC, fields: fields(0) }, 400n, 1),
    ]);
    expect(JSON.parse(rows[0].dataJson)).toMatchObject({ assetType: 1, tokenId: '42', amount: '1000000' });
    expect(JSON.parse(rows[1].dataJson).tokenId).toBeUndefined();
  });

  it('a loan opening with no details companion still gets its row, stating the amounts only', () => {
    const rows = planNotifications(
      CHAIN,
      [ev('LoanInitiated', { loanId: 7n, principal: 10n, collateralAmount: 20n }, 100n, 0)],
      new Map([[7, parties(LENDER, BORROWER, LENDER, BORROWER, 'active')]]),
      new Map(),
      9,
    );
    expect(rows).toHaveLength(2);
    expect(JSON.parse(rows[0].dataJson!)).toEqual({ principal: '10', collateralAmount: '20' });
  });

  it('an offer created and an offer edited each give the creator a terms row; an edit states only what its event carries', () => {
    const rows = plan([
      ev('OfferCreatedDetails', {
        offerId: 11n,
        creator: BORROWER,
        lendingAsset: USDC,
        fields: {
          offerType: 1,
          assetType: 0,
          collateralAssetType: 0,
          amount: 100n,
          amountMax: 200n,
          collateralAsset: WETH,
          collateralAmount: 3n,
          collateralAmountMax: 3n,
          interestRateBps: 500n,
          interestRateBpsMax: 900n,
          durationDays: 60n,
          integrator: ZERO,
          linkKind: 0,
          linkMarginBps: 0,
          warnings: 0,
        },
      }, 400n, 0),
      ev('OfferModified', {
        offerId: 11n,
        creator: BORROWER,
        amount: 150n,
        amountMax: 150n,
        interestRateBps: 700n,
        interestRateBpsMax: 700n,
        collateralAmount: 3n,
        collateralAmountMax: 3n,
        integrator: SITE,
        linkKind: 1,
        linkMarginBps: -25,
        warnings: 4,
        subject: { lendingAsset: USDC, collateralAsset: WETH, durationDays: 60n },
      }, 400n, 1),
    ]);
    expect(rows.map((r) => [r.kind, r.recipient, r.loanId, r.createdAt])).toEqual([
      ['offer_terms', BORROWER, null, 1_700],
      ['offer_terms', BORROWER, null, 1_700],
    ]);
    const created = JSON.parse(rows[0].dataJson);
    expect(created).toMatchObject({ step: 'created', offerId: '11', lendingAsset: USDC.toLowerCase(), durationDays: 60, rateBps: 500, rateBpsMax: 900, warnings: 0 });
    expect(created.integrator, 'no integrator named: the key is absent, not the zero address').toBeUndefined();
    const edited = JSON.parse(rows[1].dataJson);
    expect(edited).toEqual({
      step: 'edited',
      offerId: '11',
      amount: '150',
      amountMax: '150',
      rateBps: 700,
      rateBpsMax: 700,
      collateralAmount: '3',
      collateralAmountMax: '3',
      integrator: SITE.toLowerCase(),
      linkKind: 1,
      linkMarginBps: -25,
      warnings: 4,
      lendingAsset: USDC.toLowerCase(),
      collateralAsset: WETH.toLowerCase(),
      durationDays: 60,
    });
    // An edit event from a build that did not name its subject: nothing is rebuilt.
    const [older] = plan([ev('OfferModified', { offerId: 12n, creator: BORROWER, amount: 1n, amountMax: 1n }, 401n, 0)]);
    const olderBag = JSON.parse(older.dataJson);
    expect(olderBag.lendingAsset, 'no asset named, so none is rebuilt').toBeUndefined();
    expect(olderBag.durationDays).toBeUndefined();
  });

  // ── #4537 — a basket's assets ride on the row its events belong to ──
  const LEGS = [
    { asset: WETH.toLowerCase(), amount: '5', capBps: 7000 },
    { asset: SITE.toLowerCase(), amount: '9', capBps: 6000 },
  ];
  const openedBasket = (withLegs: boolean): NotifSourceLog[] => [
    ev('LoanInitiated', { loanId: 7n, offerId: 11n, lender: LENDER, borrower: BORROWER, principal: 1_000n, collateralAmount: 0n }, 400n, 1),
    ev('LoanInitiatedDetails', { loanId: 7n, details: { principalAsset: USDC, collateralAsset: ZERO, assetType: 0, collateralAssetType: 0, interestRateBps: 500n, durationDays: 30n, warnings: 0 } }, 400n, 2),
    ...(withLegs
      ? [ev('BasketLegsOpened', { loanId: 7n, assets: [WETH, SITE], amounts: [5n, 9n], openingCapsBps: [7000, 6000], lenderCapsBps: [0, 6000] }, 400n, 3)]
      : []),
  ];
  const seedBasketLoan = (h: ReturnType<typeof createSqliteD1>) =>
    h.db
      .prepare(
        `INSERT INTO loans (chain_id, loan_id, offer_id, status, lender, borrower, principal, collateral_amount, asset_type, lending_asset, start_block, start_at, updated_at)
         VALUES (?, 7, 11, 'active', ?, ?, '1000', '0', 0, ?, 400, 1700, 1700)`,
      )
      .run(CHAIN, LENDER.toLowerCase(), BORROWER.toLowerCase(), USDC.toLowerCase());
  const matched = (h: ReturnType<typeof createSqliteD1>) =>
    (h.db.prepare("SELECT data_json FROM notifications WHERE kind = 'loan_matched' ORDER BY recipient").all() as { data_json: string }[]).map((r) =>
      JSON.parse(r.data_json),
    );

  it('a basket loan opening names every asset to both parties, live and from the archive (#4537)', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    seedBasketLoan(h);
    await materializeNotifications(h.d1 as never, CHAIN, openedBasket(true), new Map([[400n, 1_700]]), 999);
    const live = matched(h);
    expect(live).toHaveLength(2);
    for (const bag of live) {
      expect(bag).toMatchObject({ principal: '1000', collateralLegs: LEGS });
      expect(bag.collateralAmount, "the event's single amount is not the basket's").toBeUndefined();
      expect(bag.collateralNotStated).toBeUndefined();
    }

    const r = createSqliteD1(ALL_MIGRATIONS);
    seedBasketLoan(r);
    const text = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x));
    for (const l of openedBasket(true)) {
      r.db
        .prepare(
          `INSERT INTO activity_events (chain_id, block_number, log_index, tx_hash, kind, args_json, block_at)
           VALUES (?, 400, ?, ?, ?, ?, 1700)`,
        )
        .run(CHAIN, l.logIndex, '0x' + '0'.repeat(64), l.eventName, text(l.args));
    }
    await replayNotificationsFromArchive(r.d1 as never, CHAIN, 0n, 500n, 999);
    expect(matched(r)).toEqual(live);
  });

  it('says a basket is not stated when the event naming its assets is not at hand (#4537)', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    seedBasketLoan(h);
    await materializeNotifications(h.d1 as never, CHAIN, openedBasket(false), new Map([[400n, 1_700]]), 999);
    for (const bag of matched(h)) {
      expect(bag.collateralNotStated).toBe(true);
      expect(bag.collateralLegs).toBeUndefined();
      expect(bag.collateralAmount).toBeUndefined();
    }
  });

  it("a basket offer's row names its assets with their amounts, caps and lines (#4537)", () => {
    const created = (offerType: number) =>
      ev('OfferCreatedDetails', { offerId: 11n, creator: BORROWER, lendingAsset: USDC, fields: { offerType, collateralAsset: ZERO, assetType: 0, collateralAssetType: 0, amount: 1n, amountMax: 1n, collateralAmount: 0n, collateralAmountMax: 0n } }, 400n, 0);
    // The assets come after the offer's own event in the transaction.
    const legs = (args: Record<string, unknown>) => ev('BasketLegsOffered', { offerId: 11n, assets: [WETH, SITE], ...args }, 400n, 4);
    const bag = (logs: NotifSourceLog[]) => {
      const rows = plan(logs);
      expect(rows).toHaveLength(1);
      return JSON.parse(rows[0].dataJson);
    };
    const borrow = bag([created(1), legs({ amounts: [5n, 9n], lenderCapsBps: [0, 0], minLinesBps: [8000, 0] })]);
    expect(borrow.collateralLegs).toEqual([
      { asset: WETH.toLowerCase(), amount: '5', minLineBps: 8000 },
      { asset: SITE.toLowerCase(), amount: '9' },
    ]);
    expect(borrow.collateralAmount).toBeUndefined();
    const lend = bag([created(0), legs({ amounts: [0n, 0n], lenderCapsBps: [7000, 5000], minLinesBps: [0, 0] })]);
    expect(lend.collateralLegs).toEqual([
      { asset: WETH.toLowerCase(), lenderCapBps: 7000 },
      { asset: SITE.toLowerCase(), lenderCapBps: 5000 },
    ]);
    expect(bag([created(1)]).collateralNotStated).toBe(true);
    // A list with an asset that cannot be read is not shown one short.
    expect(bag([created(1), ev('BasketLegsOffered', { offerId: 11n, assets: [WETH, ZERO], amounts: [5n, 9n] }, 400n, 4)]).collateralNotStated).toBe(true);
  });

  it("a basket slot's row carries its own lowest rate, term and accepted assets (#4537)", () => {
    const [row] = plan([
      ev('BasketSlotSet', { owner: LENDER, lendingAsset: USDC, slot: 1, terms: { minRateBps: 450n, maxDurationDays: 90 }, linkKind: 0, linkMarginBps: 0, warnings: 0, assets: [WETH, SITE], lenderCapsBps: [7000, 5000] }),
    ]);
    expect(row).toMatchObject({ kind: 'slot_terms', recipient: LENDER });
    expect(JSON.parse(row.dataJson)).toEqual({
      step: 'basket_slot',
      slot: 1,
      lendingAsset: USDC.toLowerCase(),
      minRateBps: 450,
      maxDurationDays: 90,
      linkKind: 0,
      linkMarginBps: 0,
      warnings: 0,
      collateralLegs: [
        { asset: WETH.toLowerCase(), lenderCapBps: 7000 },
        { asset: SITE.toLowerCase(), lenderCapBps: 5000 },
      ],
    });
  });

  it('a lending slot\'s terms go to the slot owner', () => {
    const [row] = plan([
      ev('LenderIntentRateTermsSet', { owner: LENDER, lendingAsset: USDC, collateralAsset: WETH, slot: 2, linkKind: 1, linkMarginBps: 50, warnings: 0, maxDurationDays: 90 }),
    ]);
    expect(row).toMatchObject({ kind: 'slot_terms', recipient: LENDER });
    expect(JSON.parse(row.dataJson)).toEqual({ slot: 2, lendingAsset: USDC.toLowerCase(), collateralAsset: WETH.toLowerCase(), maxDurationDays: 90, linkKind: 1, linkMarginBps: 50, warnings: 0 });
  });

  it('each step that LOWERS protection is a row; the same event raising it is not', () => {
    const steps = (logs: NotifSourceLog[]) => plan(logs).map((r) => `${r.recipient}:${JSON.parse(r.dataJson).step}`);
    expect(
      steps([
        ev('IlliquidPairConsentSet', { vault: LENDER, pairKey: '0x' + '1'.repeat(64), consent: true, lendAsset: USDC, collAsset: WETH, usableFrom: 99n }, 400n, 0),
        ev('IlliquidPairConsentSet', { vault: LENDER, pairKey: '0x' + '1'.repeat(64), consent: false, lendAsset: USDC, collAsset: WETH, usableFrom: 0n }, 400n, 1),
        ev('VaultRiskTierSet', { vault: LENDER, level: 2, previousLevel: 1, usableFrom: 99n }, 400n, 2),
        ev('VaultRiskTierSet', { vault: LENDER, level: 0, previousLevel: 2, usableFrom: 0n }, 400n, 3),
        ev('ProtectNftsSet', { account: BORROWER, on: false }, 400n, 4),
        ev('ProtectNftsSet', { account: BORROWER, on: true }, 400n, 5),
        ev('ProtectionApplied', { account: BORROWER, enabled: false, locked: false, retired: false, delaySeconds: 0 }, 400n, 6),
        ev('ProtectionApplied', { account: BORROWER, enabled: true, locked: false, retired: false, delaySeconds: 86_400 }, 400n, 7),
        ev('KeeperAccessUpdated', { user: LENDER, enabled: true }, 400n, 8),
        ev('KeeperAccessUpdated', { user: LENDER, enabled: false }, 400n, 9),
        ev('KeeperActionsUpdated', { user: LENDER, keeper: KEEPER, actions: 3, previousActions: 1 }, 400n, 10),
        ev('KeeperActionsUpdated', { user: LENDER, keeper: KEEPER, actions: 1, previousActions: 3 }, 400n, 11),
        ev('LoanKeeperEnabled', { loanId: 7n, keeper: KEEPER, enabled: true, owner: BORROWER }, 400n, 12),
        ev('OfferKeeperEnabled', { offerId: 11n, keeper: KEEPER, enabled: true, owner: BORROWER }, 400n, 13),
        ev('OfferKeeperEnabled', { offerId: 11n, keeper: KEEPER, enabled: false, owner: BORROWER }, 400n, 14),
        ev('Approval', { owner: LENDER, approved: BUYER, tokenId: 5n }, 400n, 15),
        ev('Approval', { owner: LENDER, approved: ZERO, tokenId: 5n }, 400n, 16),
        ev('Approval', { owner: LENDER, approved: DIAMOND, tokenId: 5n }, 400n, 17),
        ev('ApprovalForAll', { owner: LENDER, operator: BUYER, approved: true }, 400n, 18),
        ev('ApprovalForAll', { owner: LENDER, operator: BUYER, approved: false }, 400n, 19),
      ]),
    ).toEqual([
      `${LENDER}:illiquid_pair_consent`,
      // The withdrawal is not a lowering, but it is still a step on the
      // account: a protection_step row, never silence (#4898 r1).
      `${LENDER}:pairConsentOff`,
      `${LENDER}:asset_access_raised`,
      `${BORROWER}:nft_protection_off`,
      `${BORROWER}:protected_mode_off`,
      `${LENDER}:keeper_access_on`,
      `${LENDER}:keeper_actions_added`,
      `${BORROWER}:loan_keeper_on`,
      `${BORROWER}:offer_keeper_on`,
      `${LENDER}:position_approval`,
      `${LENDER}:position_approval_all`,
    ]);
  });

  it('a keeper enabled on one loan deep-links the row to that loan', () => {
    const [row] = plan([ev('LoanKeeperEnabled', { loanId: 7n, keeper: KEEPER, enabled: true, owner: BORROWER })]);
    expect(row.loanId).toBe(7);
  });

  it('materializes idempotently, and the archive replay re-derives the same rows', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    const logs = [ev('ProtectNftsSet', { account: BORROWER, on: false }, 400n, 0)];
    await materializeNotifications(h.d1 as never, CHAIN, logs, new Map([[400n, 1_700]]), 999);
    await materializeNotifications(h.d1 as never, CHAIN, logs, new Map([[400n, 1_700]]), 999);
    expect((h.db.prepare('SELECT COUNT(*) AS n FROM notifications').get() as { n: number }).n).toBe(1);

    const r = createSqliteD1(ALL_MIGRATIONS);
    r.db
      .prepare(
        `INSERT INTO activity_events (chain_id, block_number, log_index, tx_hash, kind, args_json, block_at)
         VALUES (?, 400, 0, ?, 'ProtectNftsSet', ?, 1700)`,
      )
      .run(CHAIN, '0x' + '0'.repeat(64), JSON.stringify({ account: BORROWER, on: false }));
    expect(await replayNotificationsFromArchive(r.d1 as never, CHAIN, 0n, 500n, 999)).toBe(1);
    const row = r.db.prepare('SELECT kind, data_json FROM notifications').get() as { kind: string; data_json: string };
    expect(row.kind).toBe('protection_lowered');
    expect(JSON.parse(row.data_json)).toEqual({ step: 'nft_protection_off' });
  });

  it("a protected account's role change is a protection_changed row to that account, naming the role and both addresses", () => {
    const rows = plan([
      ev('ProtectionRoleChanged', { account: LENDER, role: 1, oldAddr: '0x0000000000000000000000000000000000000000', newAddr: KEEPER }, 400n, 1),
      ev('ProtectionRoleChanged', { account: LENDER, role: 3, oldAddr: SITE, newAddr: KEEPER }, 400n, 2),
      ev('ProtectionRoleChanged', { account: '0x0000000000000000000000000000000000000000', role: 0, oldAddr: SITE, newAddr: KEEPER }, 400n, 3),
    ]);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.kind === 'protection_changed' && r.recipient === LENDER.toLowerCase())).toBe(true);
    // An added role leaves the zero old address out rather than stating it.
    expect(JSON.parse(rows[0].dataJson)).toEqual({ step: 'protection_role', role: 1, newAddr: KEEPER.toLowerCase() });
    expect(JSON.parse(rows[1].dataJson)).toEqual({
      step: 'protection_role',
      role: 3,
      oldAddr: SITE.toLowerCase(),
      newAddr: KEEPER.toLowerCase(),
    });
    expect(rows[0].createdAt).toBe(1_700);
  });

  // ── #4890 — every protection step, from the one classifier ──
  const TX = '0x' + 'ab'.repeat(32);
  const withTx = (log: NotifSourceLog, tx: string | null = TX): NotifSourceLog => ({ ...log, transactionHash: tx });

  it('#4890: a vault step is a protection_step row naming its kind, phase and the time it applies no earlier than', () => {
    const rows = plan([
      withTx(ev('SignerAddRequested', { account: LENDER, signer: KEEPER, readyAt: 2_000n, by: LENDER }, 400n, 1)),
      withTx(ev('SignerChangeCancelled', { account: LENDER, signer: KEEPER, by: LENDER }, 400n, 2)),
      withTx(ev('ProtectionDisabled', { account: LENDER }, 400n, 3)),
    ]);
    expect(rows.map((r) => r.kind)).toEqual(['protection_step', 'protection_step', 'protection_step']);
    expect(rows.every((r) => r.recipient === LENDER.toLowerCase())).toBe(true);
    expect(JSON.parse(rows[0].dataJson)).toEqual({
      step: 'signerAdd',
      phase: 'requested',
      subject: KEEPER.toLowerCase(),
      effectiveAt: 2_000,
      by: LENDER.toLowerCase(),
      tx: TX,
    });
    // A cancel and a completion state no time: neither is waiting.
    expect(JSON.parse(rows[1].dataJson)).toMatchObject({ step: 'signerChange', phase: 'cancelled' });
    expect(JSON.parse(rows[1].dataJson).effectiveAt).toBeUndefined();
    expect(JSON.parse(rows[2].dataJson)).toEqual({ step: 'protectionOff', phase: 'completed', tx: TX });
  });

  it('#4890: a role change beside a specific step of the same account in one transaction is not a second row', () => {
    const specific = withTx(ev('RecoveryAddressSet', { account: LENDER, previous: SITE, recovery: KEEPER }, 400n, 1));
    const role = withTx(ev('ProtectionRoleChanged', { account: LENDER, role: 3, oldAddr: SITE, newAddr: KEEPER }, 400n, 2));
    const rows = plan([specific, role]);
    expect(rows.map((r) => `${r.kind}:${JSON.parse(r.dataJson).step}`)).toEqual(['protection_step:recoveryAddress']);
    // In another transaction, or with no transaction to compare, it stands.
    expect(plan([specific, withTx(role, '0x' + 'cd'.repeat(32))]).map((r) => r.kind)).toEqual([
      'protection_step',
      'protection_changed',
    ]);
    expect(plan([specific, withTx(role, null)]).map((r) => r.kind)).toEqual(['protection_step', 'protection_changed']);
  });

  it('#4890: the asset access level and a pair consent stay protection_lowered rows, never also a step', () => {
    const rows = plan([
      ev('VaultRiskTierSet', { vault: LENDER, level: 2, previousLevel: 1, usableFrom: 2_000n }, 400n, 1),
      ev('IlliquidPairConsentSet', { vault: LENDER, lendAsset: SITE, collAsset: KEEPER, consent: true, usableFrom: 2_000n }, 400n, 2),
    ]);
    expect(rows.map((r) => r.kind)).toEqual(['protection_lowered', 'protection_lowered']);
  });

  it('#4890: withdrawing a pair consent is a pairConsentOff step row to the wallet, the grant still one protection_lowered row', () => {
    const rows = plan([
      ev('IlliquidPairConsentSet', { vault: LENDER, lendAsset: SITE, collAsset: KEEPER, consent: true, usableFrom: 2_000n }, 400n, 1),
      ev('IlliquidPairConsentSet', { vault: LENDER, lendAsset: SITE, collAsset: KEEPER, consent: false, usableFrom: 0n }, 401n, 1),
    ]);
    expect(rows.map((r) => r.kind)).toEqual(['protection_lowered', 'protection_step']);
    expect(rows[1].recipient).toBe(LENDER);
    expect(JSON.parse(rows[1].dataJson)).toMatchObject({
      step: 'pairConsentOff',
      phase: 'completed',
      subject: SITE.toLowerCase(),
      other: KEEPER.toLowerCase(),
    });
  });

  it('#4890: a payout row states what it moves, the recorded and the delivered amounts apart; a cancel names none', () => {
    const rows = plan([
      withTx(ev('PayoutQueued', { account: LENDER, id: 3n, asset: SITE, kind: 0, tokenId: 0n, amount: 10n, recipient: KEEPER, releaseAt: 2_000n }, 400n, 1)),
      withTx(ev('PayoutPartlyReleased', { account: LENDER, id: 3n, asset: SITE, amount: 4n, delivered: 3n, remaining: 6n, recipient: KEEPER }, 401n, 1)),
      withTx(ev('PayoutCancelled', { account: LENDER, id: 3n, by: LENDER }, 402n, 1)),
    ]);
    expect(rows.map((r) => r.kind)).toEqual(['protection_step', 'protection_step', 'protection_step']);
    expect(JSON.parse(rows[0].dataJson).payout).toEqual({ asset: SITE.toLowerCase(), assetKind: 0, tokenId: '0', amount: '10' });
    expect(JSON.parse(rows[1].dataJson)).toMatchObject({
      step: 'payoutPart',
      phase: 'completed',
      payout: { asset: SITE.toLowerCase(), amount: '4', delivered: '3', remaining: '6' },
    });
    expect(JSON.parse(rows[2].dataJson).payout).toBeUndefined();
  });

  it("#4890: an exit loosening row carries the instruction's settings; a cancel carries none", () => {
    const settings = { form: 2, actInFastMarket: false, toleranceBps: 150, levelHf: 1_100_000_000_000_000_000n, targetHf: 1_350_000_000_000_000_000n };
    const rows = plan([
      withTx(ev('ExitInstructionChangeQueued', { owner: LENDER, borrowingId: 3n, settings, effectiveAt: 2_000n, setBy: LENDER }, 400n, 1)),
      withTx(ev('ExitInstructionChangeApplied', { owner: LENDER, borrowingId: 3n, settings }, 401n, 1)),
      withTx(ev('ExitInstructionChangeCancelled', { owner: LENDER, borrowingId: 3n, by: LENDER }, 402n, 1)),
    ]);
    expect(rows.map((r) => r.kind)).toEqual(['protection_step', 'protection_step', 'protection_step']);
    const exit = { form: 2, actInFastMarket: false, toleranceBps: 150, levelHf: '1100000000000000000', targetHf: '1350000000000000000' };
    expect(JSON.parse(rows[0].dataJson)).toMatchObject({ step: 'exitLoosen', phase: 'requested', value: '3', exit });
    expect(JSON.parse(rows[1].dataJson)).toMatchObject({ step: 'exitLoosen', phase: 'completed', exit });
    expect(JSON.parse(rows[2].dataJson).exit).toBeUndefined();
  });

  it("#4890: switching protected mode off is one row, not the vault's and the Diamond's record of it twice", () => {
    const off = withTx(ev('ProtectionDisabled', { account: LENDER }, 400n, 1));
    const applied = withTx(ev('ProtectionApplied', { account: LENDER, enabled: false, locked: false, retired: false, delaySeconds: 0n }, 400n, 2));
    expect(plan([off, applied]).map((r) => r.kind)).toEqual(['protection_step']);
    // In another transaction the Diamond's record stands as before.
    expect(plan([off, withTx(applied, '0x' + 'cd'.repeat(32))]).length).toBe(plan([applied]).length + 1);
  });

  it('#4890: a matured top-up folded into Ready is the top-up completed; the other moves are not steps', () => {
    const rows = plan([
      withTx(ev('ReadyMoved', { account: LENDER, asset: SITE, direction: 1, amount: 5n, at: 2_000n }, 400n, 1)),
      withTx(ev('ReadyMoved', { account: LENDER, asset: SITE, direction: 3, amount: 5n, at: 2_000n }, 401n, 1)),
    ]);
    expect(rows.map((r) => r.kind)).toEqual(['protection_step']);
    expect(JSON.parse(rows[0].dataJson)).toMatchObject({ step: 'readyTopUp', phase: 'completed', subject: SITE.toLowerCase(), value: '5' });
  });

  it("#4890: a recovery claim row carries when it lapses; a replacement row when its cool-down ends", () => {
    const rows = plan([
      withTx(ev('RecoveryClaimRequested', { account: LENDER, recovery: KEEPER, requestedAt: 1_000n, runnableAt: 2_000n, lapsesAt: 3_000n }, 400n, 1)),
      withTx(ev('PrimaryReplaced', { account: LENDER, previousOwner: SITE, newOwner: KEEPER, cooldownUntil: 4_000n }, 401n, 1)),
    ]);
    expect(JSON.parse(rows[0].dataJson)).toMatchObject({ step: 'recoveryClaim', until: { label: 'claimLapses', at: 3_000 } });
    expect(JSON.parse(rows[1].dataJson)).toMatchObject({ step: 'replacement', until: { label: 'cooldownEnds', at: 4_000 } });
  });

  it('#4890: the archive replay reads the transaction, so a replayed role change is not doubled either', async () => {
    const r = createSqliteD1(ALL_MIGRATIONS);
    const ins = r.db.prepare(
      `INSERT INTO activity_events (chain_id, block_number, log_index, tx_hash, kind, args_json, block_at)
       VALUES (?, 400, ?, ?, ?, ?, 1700)`,
    );
    ins.run(CHAIN, 1, TX, 'RecoveryAddressSet', JSON.stringify({ account: LENDER, previous: SITE, recovery: KEEPER }));
    ins.run(CHAIN, 2, TX, 'ProtectionRoleChanged', JSON.stringify({ account: LENDER, role: 3, oldAddr: SITE, newAddr: KEEPER }));
    expect(await replayNotificationsFromArchive(r.d1 as never, CHAIN, 0n, 500n, 999)).toBe(1);
    const row = r.db.prepare('SELECT kind, data_json FROM notifications').get() as { kind: string; data_json: string };
    expect(row.kind).toBe('protection_step');
    expect(JSON.parse(row.data_json)).toMatchObject({ step: 'recoveryAddress', phase: 'completed', tx: TX });
  });
});

// ─── #3808 — a queued gather's row, updated in place ─────────────────────────

describe('#3808 — the queued gather row', () => {
  const setup = () => createSqliteD1(ALL_MIGRATIONS);
  const OTHER = '0x00000000000000000000000000000000000000ee';
  const gatherLog = (
    eventName: string,
    args: Record<string, unknown>,
    blockNumber: bigint,
    logIndex = 0,
  ): NotifSourceLog => ({ eventName, args: { loanId: 7n, borrowingId: 3n, ...args }, blockNumber, logIndex });
  const queued = (blockNumber: bigint, borrowingId = 3n) =>
    gatherLog('BorrowingGatherQueued', { borrowingId, setBy: OTHER, effectiveAt: 9_000n }, blockNumber);
  const rowsOf = (h: SqliteD1) =>
    (
      h.db
        .prepare("SELECT recipient, block_number, data_json FROM notifications WHERE kind = 'borrowing_gather' ORDER BY block_number")
        .all() as Array<{ recipient: string; block_number: number; data_json: string }>
    ).map((r) => ({ recipient: r.recipient, block: r.block_number, data: JSON.parse(r.data_json) }));

  it('writes a pending row to the borrower-position holder, naming the borrowing, the time it takes effect and who queued it', async () => {
    const h = setup();
    seedLoan(h, 7, LENDER, BORROWER, LENDER, BORROWER, 'active', 0);
    await materializeNotifications(h.d1 as never, 84532, [queued(100n)], new Map([[100n, 500]]), 999);
    expect(rowsOf(h)).toEqual([
      { recipient: BORROWER, block: 100, data: { state: 'pending', borrowingId: '3', effectiveAt: 9000, setBy: OTHER } },
    ]);
  });

  it('closes the row as joined when the waiting gather completes', async () => {
    const h = setup();
    seedLoan(h, 7, LENDER, BORROWER, LENDER, BORROWER, 'active', 0);
    await materializeNotifications(h.d1 as never, 84532, [queued(100n)], new Map([[100n, 500]]), 999);
    await materializeNotifications(h.d1 as never, 84532, [gatherLog('BorrowingLoanAdded', {}, 120n)], new Map([[120n, 700]]), 999);
    expect(rowsOf(h)[0].data).toMatchObject({ state: 'joined', closedAt: 700 });
  });

  it('marks a row waiting for B replaced when the loan is gathered at once into C (#4096 r7), live and on replay', async () => {
    const h = setup();
    seedLoan(h, 7, LENDER, BORROWER, LENDER, BORROWER, 'active', 0);
    await materializeNotifications(h.d1 as never, 84532, [queued(100n)], new Map([[100n, 500]]), 999);
    await materializeNotifications(h.d1 as never, 84532, [gatherLog('BorrowingLoanAdded', { borrowingId: 4n }, 110n)], new Map([[110n, 650]]), 999);
    expect(rowsOf(h)[0].data).toMatchObject({ state: 'replaced', closedAt: 650, borrowingId: '3' });
    // A later add into B itself does not relabel the closed row.
    await materializeNotifications(h.d1 as never, 84532, [gatherLog('BorrowingLoanAdded', {}, 120n)], new Map(), 999);
    expect(rowsOf(h)[0].data.state).toBe('replaced');

    // The archive replay of the same two events gives the same row.
    const r = setup();
    seedLoan(r, 7, LENDER, BORROWER, LENDER, BORROWER, 'active', 0);
    const archive = r.db.prepare(
      `INSERT INTO activity_events (chain_id, block_number, log_index, tx_hash, kind, loan_id, args_json, block_at)
       VALUES (84532, ?, 0, ?, ?, 7, ?, ?)`,
    );
    archive.run(100, '0x' + '1'.repeat(64), 'BorrowingGatherQueued', JSON.stringify({ loanId: '7', borrowingId: '3', setBy: OTHER, effectiveAt: '9000' }), 500);
    archive.run(110, '0x' + '2'.repeat(64), 'BorrowingLoanAdded', JSON.stringify({ loanId: '7', borrowingId: '4' }), 650);
    await replayNotificationsFromArchive(r.d1 as never, 84532, 0n, 200n, 999);
    expect(rowsOf(r)).toEqual(rowsOf(h));
  });

  it('closes the row on cancel, naming who cancelled, and a replay changes nothing twice', async () => {
    const h = setup();
    seedLoan(h, 7, LENDER, BORROWER, LENDER, BORROWER, 'active', 0);
    const logs = [queued(100n), gatherLog('BorrowingGatherCancelled', { by: BORROWER }, 101n)];
    await materializeNotifications(h.d1 as never, 84532, logs, new Map([[101n, 600]]), 999);
    expect(rowsOf(h)).toHaveLength(1);
    expect(rowsOf(h)[0].data).toMatchObject({ state: 'cancelled', closedAt: 600, closedBy: BORROWER });
    // A later join of the same pair does not reopen or relabel it.
    await materializeNotifications(h.d1 as never, 84532, [...logs, gatherLog('BorrowingLoanAdded', {}, 130n)], new Map(), 999);
    expect(rowsOf(h)).toHaveLength(1);
    expect(rowsOf(h)[0].data.state).toBe('cancelled');
  });

  it('marks an earlier waiting row replaced when the loan is queued again', async () => {
    const h = setup();
    seedLoan(h, 7, LENDER, BORROWER, LENDER, BORROWER, 'active', 0);
    await materializeNotifications(h.d1 as never, 84532, [queued(100n), queued(140n, 5n)], new Map(), 999);
    expect(rowsOf(h).map((r) => [r.block, r.data.state, r.data.borrowingId])).toEqual([
      [100, 'replaced', '3'],
      [140, 'pending', '5'],
    ]);
  });
});

describe('#4534 step 3b — the reserve refill rows', () => {
  const ASSET = '0x00000000000000000000000000000000000000dd';
  const refilled = { borrowingId: 7n, owner: BORROWER, asset: ASSET, amount: 5n, reserved: 9n, binding: 1, caller: LENDER };
  const skipped = { borrowingId: 7n, owner: BORROWER, reason: 9, nextAt: 0n, gap: 11n, inner: '0x00000000', caller: LENDER };
  const at = (eventName: string, args: Record<string, unknown>, blockNumber: bigint): NotifSourceLog => ({ eventName, args, blockNumber, logIndex: 0 });
  const stored = (h: SqliteD1) =>
    (h.db.prepare('SELECT recipient, kind, loan_id, block_number FROM notifications ORDER BY block_number').all() as Record<string, unknown>[]).map((r) => ({
      ...r,
    }));

  it('reaches the owner, once per refill and once a day per reason, across scans', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    const times = new Map([
      [100n, 1_000],
      [101n, 1_010],
      [102n, 1_020],
    ]);
    await materializeNotifications(h.d1 as never, 84532, [at('ReserveRefillRun', refilled, 100n), at('ReserveRefillSkipped', skipped, 101n)], times, 999);
    await materializeNotifications(h.d1 as never, 84532, [at('ReserveRefillSkipped', skipped, 102n)], times, 999);
    expect(stored(h)).toEqual([
      { recipient: BORROWER, kind: 'reserve_refilled', loan_id: null, block_number: 100 },
      { recipient: BORROWER, kind: 'refill_skipped', loan_id: null, block_number: 101 },
    ]);
  });

  it('tells the owner of every rule the platform ended, with its reason, on the same day', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    const ended = (reason: number, commitment: string) => ({ borrowingId: 7n, owner: BORROWER, commitment, reason });
    const logs = [
      at('RefillRuleEndedByPlatform', ended(1, '0x' + 'a'.repeat(64)), 100n),
      at('RefillRuleEndedByPlatform', ended(1, '0x' + 'b'.repeat(64)), 101n),
    ];
    const times = new Map([[100n, 1_000], [101n, 1_010]]);
    await materializeNotifications(h.d1 as never, 84532, logs, times, 999);
    await materializeNotifications(h.d1 as never, 84532, logs, times, 999);
    expect(stored(h).map((r) => [r.recipient, r.kind, r.block_number])).toEqual([
      [BORROWER, 'refill_rule_ended', 100],
      [BORROWER, 'refill_rule_ended', 101],
    ]);
    const row = h.db.prepare('SELECT data_json FROM notifications WHERE block_number = 100').get() as { data_json: string };
    expect(JSON.parse(row.data_json)).toMatchObject({ borrowingId: '7', reason: 1, commitment: '0x' + 'a'.repeat(64) });
  });

  it('is re-derived from the archive after a failed insert', async () => {
    const h = createSqliteD1(ALL_MIGRATIONS);
    const text = (v: Record<string, unknown>) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x));
    h.db
      .prepare(
        `INSERT INTO activity_events (chain_id, block_number, log_index, tx_hash, kind, args_json, block_at)
         VALUES (84532, 100, 0, '0x01', 'ReserveRefillRun', ?, 1000)`,
      )
      .run(text(refilled));
    expect(await replayNotificationsFromArchive(h.d1 as never, 84532, 0n, 200n, 999)).toBe(1);
    expect(stored(h)).toEqual([{ recipient: BORROWER, kind: 'reserve_refilled', loan_id: null, block_number: 100 }]);
  });
});
