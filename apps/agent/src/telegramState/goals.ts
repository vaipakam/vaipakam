/**
 * #3771 — a wallet's goals (FeaturesOverExistingPartsDesign.md §4), kept in
 * the agent's private state object for the same reason as its Telegram links
 * (see `store.ts`): nothing but the agent's code can read or write them, and
 * the agent does so only for a request the wallet signed. A goal is a note.
 * It locks nothing and changes nothing on chain.
 *
 * A goal is saved against the deployment of the network the wallet signed
 * for, because the slot or loan ids it names name something only on that
 * Diamond. A goal kept for a retired Diamond is deleted at the wallet's next
 * goal request. Limits and scope are the shared rules in `ownerLists.ts`.
 *
 * NEWEST FIRST. A goal keeps the signed time of the save it holds, so an
 * older signed change or delete that arrives late is `superseded` and
 * changes nothing. A new goal needs no order: its request is accepted once.
 */
import type { GoalAttachment, GoalInput } from '@vaipakam/lib/goals';
import { dropRetired, heldEntries, lower, scopeOf, takeChange, type OwnerRequest } from './ownerLists';
import type { ChainDeployment, SqlLike, TxRunner } from './store';

export interface GoalLimits {
  maxPerWallet: number;
  maxChangesPerDay: number;
}

/** A stored goal, as its wallet reads it back. */
export interface Goal extends GoalInput {
  id: number;
  chainId: number;
  createdAt: number;
  updatedAt: number;
}

export type GoalSaveOutcome =
  | { kind: 'saved'; id: number }
  | { kind: 'not-found' }
  | { kind: 'superseded' }
  | { kind: 'too-many-goals' }
  | { kind: 'changes-spent' };

export type GoalDeleteOutcome = 'deleted' | 'not-found' | 'superseded' | 'changes-spent';

type GoalRowDb = {
  id: number;
  chain_id: number;
  name: string;
  asset: string;
  target_amount: string;
  target_date: number;
  attach_kind: 'slot' | 'loans';
  attach_json: string;
  created_at: number;
  updated_at: number;
};

/** The attachment as stored: the checked fields of {@link GoalAttachment}
 *  without its kind, which has its own column. */
function attachmentOf(kind: 'slot' | 'loans', json: string): GoalAttachment {
  const v = JSON.parse(json) as Record<string, unknown>;
  return kind === 'slot'
    ? { kind: 'slot', lendingAsset: String(v.lendingAsset), collateralAsset: String(v.collateralAsset), slot: Number(v.slot) }
    : { kind: 'loans', loanIds: (v.loanIds as number[]).map(Number) };
}

function attachmentJson(a: GoalAttachment): string {
  return JSON.stringify(
    a.kind === 'slot'
      ? { lendingAsset: a.lendingAsset, collateralAsset: a.collateralAsset, slot: a.slot }
      : { loanIds: a.loanIds },
  );
}

export class GoalStore {
  constructor(
    private readonly sql: SqlLike,
    private readonly tx: TxRunner,
  ) {}

  /** The wallet's own goal on this deployment: whether it is there, and the
   *  signed time of the save it holds. Another wallet's goal reads as absent. */
  private signedAt(r: OwnerRequest, id: number): number | null {
    const row = this.sql
      .exec<{ signed_at: number }>(
        `SELECT signed_at FROM goals WHERE id = ? AND wallet = ? AND chain_id = ? AND diamond = ?`,
        id,
        lower(r.wallet),
        r.dep.chainId,
        lower(r.dep.diamond),
      )
      .toArray()[0];
    return row ? Number(row.signed_at) : null;
  }

  /** Save a new goal (`id` null) or replace one of the wallet's own. */
  save(r: OwnerRequest, id: number | null, goal: GoalInput, limits: GoalLimits): GoalSaveOutcome {
    const values = [goal.name, lower(goal.asset), goal.targetAmount, goal.targetDate, goal.attachTo.kind, attachmentJson(goal.attachTo)];
    return this.tx((): GoalSaveOutcome => {
      dropRetired(this.sql, 'goals', r.wallet, r.deployments);
      if (id !== null) {
        const held = this.signedAt(r, id);
        if (held === null) return { kind: 'not-found' };
        if (r.issuedAt < held) return { kind: 'superseded' };
        if (!takeChange(this.sql, 'goals', r, limits.maxChangesPerDay)) return { kind: 'changes-spent' };
        this.sql.exec(
          `UPDATE goals SET name = ?, asset = ?, target_amount = ?, target_date = ?, attach_kind = ?, attach_json = ?,
                  signed_at = ?, updated_at = ?
            WHERE id = ?`,
          ...values,
          r.issuedAt,
          r.now,
          id,
        );
        return { kind: 'saved', id };
      }
      if (heldEntries(this.sql, 'goals', r) >= limits.maxPerWallet) return { kind: 'too-many-goals' };
      if (!takeChange(this.sql, 'goals', r, limits.maxChangesPerDay)) return { kind: 'changes-spent' };
      const inserted = this.sql.exec<{ id: number }>(
        `INSERT INTO goals (wallet, scope, chain_id, diamond, name, asset, target_amount, target_date, attach_kind, attach_json,
                            signed_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
        lower(r.wallet),
        scopeOf(r),
        r.dep.chainId,
        lower(r.dep.diamond),
        ...values,
        r.issuedAt,
        r.now,
        r.now,
      );
      return { kind: 'saved', id: Number(inserted.toArray()[0]!.id) };
    });
  }

  /** Delete one of the wallet's goals on this deployment. */
  delete(r: OwnerRequest, id: number, limits: GoalLimits): GoalDeleteOutcome {
    return this.tx((): GoalDeleteOutcome => {
      dropRetired(this.sql, 'goals', r.wallet, r.deployments);
      const held = this.signedAt(r, id);
      if (held === null) return 'not-found';
      if (r.issuedAt < held) return 'superseded';
      if (!takeChange(this.sql, 'goals', r, limits.maxChangesPerDay)) return 'changes-spent';
      this.sql.exec(`DELETE FROM goals WHERE id = ?`, id);
      return 'deleted';
    });
  }

  /** The wallet's goals on the given deployments: every served one for a
   *  key's signature, the signed network's alone for a contract's approval. */
  list(walletRaw: string, deps: readonly ChainDeployment[]): Goal[] {
    const wallet = lower(walletRaw);
    dropRetired(this.sql, 'goals', wallet, deps);
    const out: Goal[] = [];
    for (const dep of deps) {
      for (const r of this.sql
        .exec<GoalRowDb>(
          `SELECT id, chain_id, name, asset, target_amount, target_date, attach_kind, attach_json, created_at, updated_at
             FROM goals WHERE wallet = ? AND chain_id = ? AND diamond = ? ORDER BY id`,
          wallet,
          dep.chainId,
          lower(dep.diamond),
        )
        .toArray()) {
        out.push({
          id: Number(r.id),
          chainId: Number(r.chain_id),
          name: r.name,
          asset: r.asset,
          targetAmount: r.target_amount,
          targetDate: Number(r.target_date),
          attachTo: attachmentOf(r.attach_kind, r.attach_json),
          createdAt: Number(r.created_at),
          updatedAt: Number(r.updated_at),
        });
      }
    }
    return out;
  }
}
