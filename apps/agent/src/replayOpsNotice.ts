/**
 * Tells operations when the indexer replays a network's rows.
 *
 * A new Diamond, or a chain reorganisation that replaced an indexed block,
 * makes the indexer clear the network's rows and read the chain again from
 * the start. Until that ends, the lists the apps show are partial and the
 * vault outflow alerts wait. Both ends are bounded and nothing is lost, but
 * an operator has to know: this pass says when a replay began, once more when
 * it has run for over an hour, and when it ended.
 *
 * What was already told is kept on the network's deployment record
 * (`replay_notice`, migration 0182), so each is told once per replay. A
 * message Telegram did not take is tried again on the next run. The messages
 * go to the operator chat through the operations bot, never the bot users
 * know, and name no user.
 */
import { REPLAY_REBUILD } from '@vaipakam/lib/indexReplay';
import { OUTFLOW_MAX_AGE_AFTER_REPLAY_SECONDS, OUTFLOW_MAX_AGE_SECONDS } from './vaultOutflowAlerts';
import { take, type AlertBudget } from './ownerAlertBudget';

/** A replay running longer than this is told a second time (one hour). */
export const REPLAY_LONG_SECONDS = 60 * 60;
/** What the pass charges its invocation's budget: the one read, and a send
 *  with its mark for each network told. */
export const REPLAY_NOTICE_OPEN_COST = 1;
export const REPLAY_NOTICE_TELL_COST = 2;

/** `replay_notice`: what operations were told of the latest replay. */
export const NOTICE = { none: 0, began: 1, long: 2, ended: 3 } as const;

interface ReplayRow {
  chain_id: number;
  reason: string | null;
  started_at: number;
  /** Since when the vault alerts wait: earlier than `started_at` when an
   *  earlier replay ended shortly before. */
  waits_since: number;
  ended_at: number | null;
  notice: number;
}

export interface ReplayNoticeDeps {
  db: D1Database;
  now: number;
  /** Send to the operator chat; true once it was accepted. */
  tell: (text: string) => Promise<boolean>;
  networkName: (chainId: number) => string;
  budget: AlertBudget;
}

/** The notice this replay is due now, or null when it was told already. */
function dueNotice(r: ReplayRow, now: number): number | null {
  const due = r.ended_at !== null ? NOTICE.ended : now - r.started_at > REPLAY_LONG_SECONDS ? NOTICE.long : NOTICE.began;
  return due > r.notice ? due : null;
}

const utc = (at: number) => `${new Date(at * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

function textOf(r: ReplayRow, notice: number, network: string): string {
  if (notice === NOTICE.ended) {
    // A wait longer than the alerts' ceiling allows for: say what is not told.
    const cut = r.ended_at! - r.waits_since > OUTFLOW_MAX_AGE_AFTER_REPLAY_SECONDS - OUTFLOW_MAX_AGE_SECONDS;
    const untold = cut ? ` Movements before ${utc(r.ended_at! - OUTFLOW_MAX_AGE_AFTER_REPLAY_SECONDS)} are not told.` : '';
    return `The index of ${network} is complete again. It was read again from the start between ${utc(r.started_at)} and ${utc(r.ended_at!)}. Vault alerts that waited go out now.${untold}`;
  }
  const why = r.reason === REPLAY_REBUILD ? 'the chain replaced a block that was already indexed' : 'a new deployment was adopted';
  const head =
    notice === NOTICE.long
      ? `The index of ${network} has been read again from the start for more than an hour, since ${utc(r.started_at)}`
      : `The index of ${network} is being read again from the start since ${utc(r.started_at)}`;
  return `${head}, because ${why}. Until it ends, lists in the apps are partial and vault alerts wait.`;
}

/** One run over every network. Returns how many notices went out. */
export async function tellOpsOfReplays(d: ReplayNoticeDeps): Promise<number> {
  if (!take(d.budget, REPLAY_NOTICE_OPEN_COST)) return 0;
  const { results } = await d.db
    .prepare(
      `SELECT chain_id, replay_reason AS reason, replay_started_at AS started_at,
              COALESCE(replay_waits_since, replay_started_at) AS waits_since, replay_ended_at AS ended_at, replay_notice AS notice
         FROM indexer_deployment
        WHERE replay_started_at IS NOT NULL AND replay_notice < ?
        ORDER BY chain_id`,
    )
    .bind(NOTICE.ended)
    .all<ReplayRow>();
  let told = 0;
  for (const r of results) {
    const notice = dueNotice(r, d.now);
    if (notice === null) continue;
    if (!take(d.budget, REPLAY_NOTICE_TELL_COST)) break;
    if (!(await d.tell(textOf(r, notice, d.networkName(r.chain_id))))) continue;
    told++;
    // Only for the replay it was read from: a later one starts untold.
    await d.db
      .prepare(`UPDATE indexer_deployment SET replay_notice = ? WHERE chain_id = ? AND replay_started_at = ? AND replay_notice < ?`)
      .bind(notice, r.chain_id, r.started_at, notice)
      .run();
  }
  return told;
}
