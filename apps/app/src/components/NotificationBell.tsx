/**
 * In-app notification bell (#1213 / E-11) — the connected-app inbox.
 *
 * A free, wallet-native surface for the same loan-lifecycle events the
 * paid Telegram/Push channels deliver, with no setup: a bell in the
 * topbar, an unread count, and a dropdown of the newest rows. Each row
 * deep-links to the position, which re-verifies the exact state on chain
 * (the indexer feed is a convenience hint, never the source of truth).
 *
 * Read/unread is CLIENT-side (`lib/notifSeen`): one last-seen cursor per
 * inbox (the wallet's own, and each managed account's), keyed on the feed's
 * chain-order `(block, logIndex)`. Opening the panel marks everything
 * currently loaded as read (advances those inboxes' cursors);
 * a session snapshot keeps the "new" dots visible until the panel closes.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useEraseEpoch } from '../lib/useEraseEpoch';
import { Link } from 'react-router-dom';
import {
  AlarmClock,
  AlertTriangle,
  Bell,
  CircleDot,
  CalendarClock,
  CalendarPlus,
  CheckCircle2,
  Coins,
  FileCheck,
  Gavel,
  FilePen,
  FileText,
  Gift,
  Handshake,
  Hourglass,
  Layers,
  Recycle,
  TimerOff,
  Repeat,
  ShieldAlert,
  ShieldOff,
  Siren,
  TrendingDown,
  type LucideIcon,
  Undo2,
} from 'lucide-react';
import { useActiveChain } from '../chain/useActiveChain';
import { useNotifications, type BellRow } from '../data/notifications';
import { indexerConfigured, type IndexedNotification } from '../data/indexer';
import {
  isNewer,
  isUnread,
  loadLastSeen,
  storeLastSeen,
  type SeenCursor,
} from '../lib/notifSeen';
import { copy } from '../content/copy';
import { isReconciledNotification } from '@vaipakam/lib/notificationProvenance';
import { NotificationTermsDetail } from './NotificationTermsDetail';
import { NotificationGatherDetail } from './NotificationGatherDetail';
import { NotificationRefillDetail, REFILL_ROW_KINDS } from './NotificationRefillDetail';
import { NotificationLoanChangeDetail } from './NotificationLoanChangeDetail';
import { LinkChannelPrompt } from './LinkChannelPrompt';
import { shortAddress } from '../lib/format';
import { TERMS_ROW_KINDS, recordPartyOf } from '../lib/termsNotification';

/** Cap the badge so a first-connect backlog reads "9+", not "237". */
const BADGE_CAP = 9;

const KIND_ICON: Record<string, LucideIcon> = {
  loan_matched: Handshake,
  partial_repay: Coins,
  loan_repaid: CheckCircle2,
  loan_defaulted: AlertTriangle,
  last_sale_started: Gavel,
  nft_sale_started: Gavel,
  internal_matched: Repeat,
  // #2101 — an ending a correction found, with the cause unestablished.
  // Deliberately NOT the repaid tick or the default warning: both would
  // assert the cause the kind exists to withhold.
  loan_ended: CircleDot,
  // Calendar rows (#1213 PR 2) — the indexer's time-derived reminders.
  maturity_7d: CalendarClock,
  maturity_1d: AlarmClock,
  grace_entered: Hourglass,
  // #2463 follow-up — the grace window closed (the loan became defaultable).
  grace_ended: TimerOff,
  // HF-band rows (#1213 PR 2b) — the keeper's loan-health crossings.
  hf_warn: TrendingDown,
  hf_alert: ShieldAlert,
  hf_critical: Siren,
  // RL-3 (#1956) — the reward-entry rows, addressed to the reward's owner.
  reward_final_notice: Gift,
  reward_expired: Recycle,
  // #3719 — the platform's own record of a step the user took.
  offer_terms: FileText,
  slot_terms: FileText,
  protection_lowered: ShieldOff,
  protection_changed: ShieldAlert,
  protection_step: ShieldAlert,
  // #3808 — a loan queued to join a borrowing on a protected account.
  borrowing_gather: Layers,
  // #4534 — the refill of a borrowing's collateral reserve.
  refill_rule_set: FileText,
  reserve_refilled: Coins,
  refill_skipped: AlertTriangle,
  refill_rule_ended: AlertTriangle,
  // #4192 — an open loan's terms, and one side's step on them.
  loan_extended: CalendarPlus,
  loan_terms_agreed: FileCheck,
  loan_change_proposed: FilePen,
  loan_change_withdrawn: Undo2,
};

/** RL-3 — a reward-entry row names no loan; it opens the Claim Center, where
 *  the entry's countdown and its claim live. */
const REWARD_KINDS = new Set(['reward_final_notice', 'reward_expired']);

/** The reward entry a reward-entry row is about, from its data bag. */
function rewardEntryOf(row: IndexedNotification): string | null {
  const id = row.data?.entryId;
  return typeof id === 'string' && /^[0-9]+$/.test(id) ? id : null;
}

/** The newest chain-order cursor among loaded rows (feed is newest-first,
 *  but scan defensively for the first row that actually carries a key).
 *  Carries `id` — the feed's same-log tiebreaker (Codex #1295 r1). */
function newestCursorOf(rows: IndexedNotification[]): SeenCursor | null {
  for (const r of rows) {
    if (r.blockNumber != null && r.logIndex != null) {
      return { block: r.blockNumber, logIndex: r.logIndex, id: r.id };
    }
  }
  return null;
}

/** The last-seen cursor of each inbox, by `inboxOf`. */
type SeenByInbox = Record<string, SeenCursor | null>;
const OWN_INBOX = '';
/** Whose inbox a row came from: the managed account, or the wallet itself. */
const inboxOf = (row: BellRow) => row.account?.toLowerCase() ?? OWN_INBOX;

export function NotificationBell() {
  const { readChain, address } = useActiveChain();
  const { data } = useNotifications();
  const [open, setOpen] = useState(false);

  // A session snapshot of the cursors as they were when the panel opened, so
  // the "new" dots stay visible after opening advances the real cursor.
  const seenAtOpen = useRef<SeenByInbox>({});

  // The persisted last-seen cursors, re-derived whenever the wallet/chain
  // identity changes (a switch must not leak another wallet's read-state).
  // The switch also CLOSES the panel and drops the open-time snapshot
  // (Codex #1295 r2): otherwise the mark-read effect below would treat the
  // new wallet's feed as an already-open panel and clear its badge without
  // the user ever opening that inbox.
  const [lastSeen, setLastSeen] = useState<SeenByInbox>({});
  // Pulls read-state IN from localStorage on an identity change — the
  // subscribe half of the rule's own remit, not derived render output.
  // A `key` on the parent would express the reset but would also unmount
  // the open panel and the feed query on every chain switch.
  // ...and on a data-rights erasure (#1960 review round 2 P2). The
  // cursor is held in state after its one read, so clearing
  // `app.notif.lastseen.*` left the bell showing notifications as read
  // on the strength of a record the user had just been told was erased.
  // The epoch is simply another reason to re-read, using the path that
  // already exists.
  const eraseEpoch = useEraseEpoch();
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setOpen(false);
    seenAtOpen.current = {};
  }, [readChain.chainId, address, eraseEpoch]);

  // The `?? []` fallback is what makes this need a memo (#1520): react-query
  // hands back a stable `data` between renders, but a fresh literal every
  // render would change identity anyway, recomputing `unreadCount` and
  // rebuilding `markAllRead` on every pass.
  const rows = useMemo(() => data?.notifications ?? [], [data?.notifications]);
  /** The inboxes the loaded rows came from, as one stable key. */
  const inboxes = useMemo(() => [...new Set([OWN_INBOX, ...rows.map(inboxOf)])].join(), [rows]);
  // An inbox joins when its first rows load, which can be after the panel
  // opened: its cursor then enters the open-time snapshot too, before the
  // mark-read effect below moves it on.
  useEffect(() => {
    const seen: SeenByInbox = {};
    if (address) {
      for (const inbox of inboxes.split(',')) {
        seen[inbox] = loadLastSeen(readChain.chainId, address, inbox === OWN_INBOX ? null : inbox);
      }
    }
    seenAtOpen.current = { ...seen, ...seenAtOpen.current };
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLastSeen(seen);
  }, [readChain.chainId, address, eraseEpoch, inboxes]);
  // The ask to link a channel is about the wallet's own steps.
  const ownRows = useMemo(() => rows.filter((r) => r.account === null), [rows]);

  // Unread = rows strictly newer than their own inbox's cursor.
  const unreadCount = useMemo(
    () => rows.filter((r) => isUnread(r, lastSeen[inboxOf(r)] ?? null)).length,
    [rows, lastSeen],
  );

  const markAllRead = useCallback(() => {
    if (!address) return;
    for (const inbox of inboxes.split(',')) {
      const newest = newestCursorOf(rows.filter((r) => inboxOf(r) === inbox));
      if (!newest) continue;
      storeLastSeen(readChain.chainId, address, newest, inbox === OWN_INBOX ? null : inbox);
      // Only advance (never a needless re-render / regression) — same
      // guard the store applies.
      setLastSeen((prev) => {
        const at = prev[inbox];
        return at && !isNewer(newest, at) ? prev : { ...prev, [inbox]: newest };
      });
    }
  }, [address, readChain.chainId, rows, inboxes]);

  // Opening the panel: snapshot the pre-open cursor (for the "new" dots).
  // Marking read is handled by the effect below — NOT here — so a panel
  // opened while the first page is still loading still clears the badge
  // once the rows resolve (Codex #1295 r1).
  const toggleOpen = useCallback(() => {
    if (!open) {
      seenAtOpen.current = lastSeen;
      setOpen(true);
    } else {
      setOpen(false);
    }
  }, [open, lastSeen]);

  // While the panel is open, mark everything currently loaded as read —
  // re-running when the rows resolve or a later page/refetch brings more,
  // so the badge stays cleared even if the feed arrived after the open.
  // `markAllRead` PERSISTS the cursor (`storeLastSeen` → localStorage) and
  // mirrors it into state so the badge repaints. Pushing state out to an
  // external system is the rule's first sanctioned use; the setState is the
  // mirror, not the point.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (open) markAllRead();
  }, [open, markAllRead]);

  // Escape closes the panel (matches the app's other light-dismiss menus).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  // No per-wallet inbox to show → hide the bell entirely: a disconnected
  // wallet (the ConnectButton beside it is the affordance), or a build
  // with no indexer origin (the feed query is disabled, so the panel
  // could never load — don't offer a dead bell).
  if (!address || !indexerConfigured()) return null;

  const badge =
    unreadCount > BADGE_CAP ? `${BADGE_CAP}+` : String(unreadCount);
  const hasUnread = unreadCount > 0;

  return (
    <div className="notif">
      <button
        type="button"
        className="notif-bell"
        aria-haspopup="true"
        aria-expanded={open}
        aria-label={
          hasUnread
            ? `${copy.notifications.bellLabel} — ${copy.notifications.unreadBadgeTitle(unreadCount)}`
            : copy.notifications.bellLabel
        }
        onClick={toggleOpen}
        data-testid="notif-bell"
      >
        <Bell aria-hidden />
        {hasUnread ? (
          <span
            className="notif-badge"
            title={copy.notifications.unreadBadgeTitle(unreadCount)}
            data-testid="notif-badge"
          >
            {badge}
          </span>
        ) : null}
      </button>

      {open ? (
        <>
          <div
            className="notif-backdrop"
            onClick={() => setOpen(false)}
            aria-hidden
          />
          <div className="notif-panel" role="dialog" aria-label={copy.notifications.title}>
            <div className="notif-panel-head">
              <span className="notif-panel-title">{copy.notifications.title}</span>
            </div>

            <div className="notif-list">
              {ownRows.length > 0 ? <LinkChannelPrompt rows={ownRows} onNavigate={() => setOpen(false)} /> : null}
              {data?.incomplete ? (
                <p className="notif-empty" data-testid="notif-managed-unread">{copy.notifications.managedUnread}</p>
              ) : null}
              {data === undefined ? (
                <p className="notif-empty">{copy.notifications.loading}</p>
              ) : data === null ? (
                <p className="notif-empty">{copy.notifications.unavailable}</p>
              ) : rows.length === 0 ? data.incomplete ? null : (
                <p className="notif-empty">{copy.notifications.empty}</p>
              ) : (
                /* eslint-disable-next-line react-hooks/refs -- the
                   open-time cursor snapshot exists precisely so the dots
                   survive the real cursor advancing. Both writes (the
                   identity-reset effect, and toggleOpen) set state in the
                   same pass, so a re-render always follows; state here
                   would instead re-render the panel mid-open and clear
                   the dots the snapshot is for. */
                rows.map((row) => (
                  <NotificationRow
                    key={row.id}
                    row={row}
                    unread={isUnread(row, seenAtOpen.current[inboxOf(row)] ?? null)}
                    onNavigate={() => setOpen(false)}
                  />
                ))
              )}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}

function NotificationRow({
  row,
  unread,
  onNavigate,
}: {
  row: BellRow;
  unread: boolean;
  onNavigate: () => void;
}) {
  const Icon = KIND_ICON[row.kind] ?? Bell;
  // #3744 — the loan record's party told of an opening whose side another
  // wallet holds reads what its own vault did, never "your loan".
  const recordParty = recordPartyOf(row);
  const title =
    recordParty === 'lender'
      ? copy.notifications.openedRecordLender
      : recordParty === 'borrower'
        ? copy.notifications.openedRecordBorrower
        : (copy.notifications.line[row.kind] ?? copy.notifications.line.generic);
  // Only a loan-linked row is tappable, so only IT gets the "tap to view"
  // secondary line; a static (no-loanId) row shows no sub rather than a
  // misleading tap prompt with nothing to open (Codex #1295 r2).
  const isReward = REWARD_KINDS.has(row.kind);
  const entryId = isReward ? rewardEntryOf(row) : null;
  const sub =
    row.loanId != null
      ? copy.notifications.loanRef(row.loanId)
      : isReward && entryId !== null
        ? row.account === null
          ? copy.notifications.rewardRef(entryId)
          : copy.notifications.managedReward(entryId)
        : null;
  // #2101 — a row the indexer DERIVED by checking its records against the
  // chain, not one it built from an announcement. The headline stays the
  // outcome, which is right; this says how it was learned and admits the
  // one thing the check cannot establish. Storing the provenance and not
  // rendering it would have left a months-old default reading exactly like
  // news of the moment (#2190 r5). It is ADDITIVE to the loan reference,
  // not a replacement for it — the headlines are generic, so a correction
  // that dropped the reference made two corrections indistinguishable
  // (#2190 r7 `4008016663`).
  const correction = isReconciledNotification(row.eventKind);
  // #3719 — a row carrying the platform's own record of the terms.
  const hasTerms = row.data != null && (TERMS_ROW_KINDS.has(row.kind) || row.kind === 'loan_matched');

  // #3808 — a queued gather carries its own Cancel button, so the row
  // cannot itself be a link; the loan reference becomes the link instead.
  const isGather = row.kind === 'borrowing_gather';

  const body = (
    <>
      <span className="notif-row-icon" aria-hidden>
        <Icon />
      </span>
      <span className="notif-row-text">
        <span className="notif-row-title">{title}</span>
        {row.account !== null ? (
          <span className="notif-row-sub" data-testid="notif-row-account">
            {copy.notifications.managedAccount(shortAddress(row.account))}
          </span>
        ) : null}
        {sub && isGather && row.loanId != null ? (
          <Link to={`/positions/${row.loanId}`} className="notif-row-sub" onClick={onNavigate}>
            {sub}
          </Link>
        ) : sub ? (
          <span className="notif-row-sub">{sub}</span>
        ) : null}
        {isGather ? <NotificationGatherDetail row={row} /> : null}
        {REFILL_ROW_KINDS.has(row.kind) ? <NotificationRefillDetail row={row} onNavigate={onNavigate} /> : null}
        <NotificationLoanChangeDetail row={row} />
        {hasTerms ? <NotificationTermsDetail row={row} /> : null}
        {correction ? (
          <span className="notif-row-sub">{copy.notifications.correctionNote}</span>
        ) : null}
      </span>
      {unread ? <span className="notif-row-dot" aria-hidden /> : null}
    </>
  );

  // A row with a loan id deep-links to its position (which re-verifies on
  // chain); a row without one (a future cron row) is a non-interactive
  // line rather than a dead link.
  // The Claims page lists the connected wallet's own rewards, so a managed
  // account's reward row is stated without a link there.
  if (isReward && row.account === null) {
    return (
      <Link
        to="/claims"
        className={`notif-row ${unread ? 'notif-row-unread' : ''}`}
        onClick={onNavigate}
        data-testid="notif-row"
      >
        {body}
      </Link>
    );
  }
  if (row.loanId != null && !isGather) {
    return (
      <Link
        to={`/positions/${row.loanId}`}
        className={`notif-row ${unread ? 'notif-row-unread' : ''}`}
        onClick={onNavigate}
        data-testid="notif-row"
      >
        {body}
      </Link>
    );
  }
  return (
    <div
      className={`notif-row notif-row-static ${unread ? 'notif-row-unread' : ''}`}
      data-testid="notif-row"
    >
      {body}
    </div>
  );
}
