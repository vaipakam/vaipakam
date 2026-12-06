/**
 * #4160 — a lender's turn among the Auto-lend slots at its rate on one pair.
 *
 * THE ORDER (owner decision 2026-12-02). Price first: a lower rate is always
 * taken before a higher one. Among sources at the same rate, the money that
 * has waited longest goes first. A slot's waiting-since time is the later of
 * its owner's lending balance's time in the lending asset and the time the
 * slot's terms were set (`LibLendingBalance.fillWaitingSince`, #4163 step 1),
 * so a slot whose terms were set again waits from that change.
 *
 * SAME RATE. Two slots are at the same rate when their rate terms are the
 * same: the same rate floor, and either both fixed or both linked to the same
 * market link with the same margin. A slot whose market link the index has
 * not recorded is compared with nothing.
 *
 * WHAT IS NOT KNOWN IS SAID. A waiting-since time is unknown when the slot's
 * terms time is not recorded, or when the owner holds a lending balance whose
 * waiting-since the index has no event for. A slot with an unknown time is
 * counted apart (`unknown`), never placed ahead of or behind anyone; a slot
 * whose own time is unknown has no place.
 *
 * The answer states facts only. It names no other lender, and it does not
 * say whether a slot would fill a given request: the term, the collateral,
 * the loan-to-value limit and the room decide that at the fill.
 */

/** The rule the answer applies, stated so the app can name it. */
export const LENDER_TURNS_RULE = 'lower-rate-first-then-longest-waiting';

/** One active slot on the pair, as the index holds it. */
export interface TurnSlot {
  owner: string;
  slot: number;
  minRateBps: number;
  /** The slot's market link: 0 = a fixed rate; null = not recorded. */
  linkKind: number | null;
  linkMarginBps: number | null;
  /** Unix seconds; 0 = none. */
  lendUntil: number;
  /** The block time of the slot's terms; null = not recorded. */
  termsSetAt: number | null;
  /** The owner's balance's waiting-since time in the lending asset; null =
   *  not known. A balance never funded reads 0 (the contract's own value). */
  balanceWaitingSince: number | null;
}

/** Where one slot stands among the open slots at its rate. */
export interface TurnPlace {
  /** Slots at the rate whose money has waited longer. */
  ahead: number;
  /** Other slots at the rate whose money has waited exactly as long. */
  tied: number;
  /** Other slots at the rate whose waiting time the index does not know. */
  unknown: number;
  /** Every open slot at the rate, this one included. */
  atRate: number;
}

export interface TurnSlotAnswer {
  slot: number;
  minRateBps: number;
  /** null = the market link is not recorded. */
  linked: boolean | null;
  linkMarginBps: number | null;
  termsSetAt: number | null;
  /** The later of the balance's time and the terms time; null = not known. */
  waitingSince: number | null;
  /** False once the slot's lend-until has passed at `judgedAt`. */
  open: boolean;
  /** null when the slot is not open, its time is not known, or its rate terms are not recorded. */
  place: TurnPlace | null;
}

export interface LenderTurnsAnswer {
  chainId: number;
  lendingAsset: string;
  collateralAsset: string;
  owner: string;
  rule: typeof LENDER_TURNS_RULE;
  asOf: { block: number; chainTime: number | null };
  judgedAt: number;
  /** The owner's balance's waiting-since time; null = not known. */
  balanceWaitingSince: number | null;
  slots: TurnSlotAnswer[];
}

/** The time a fill from `s` would count as waited, or null when not known. */
export function slotWaitingSince(s: TurnSlot): number | null {
  if (s.termsSetAt === null || s.balanceWaitingSince === null) return null;
  return Math.max(s.termsSetAt, s.balanceWaitingSince);
}

/** The slot's rate terms as one comparable key; null when not recorded. */
export function rateKey(s: Pick<TurnSlot, 'minRateBps' | 'linkKind' | 'linkMarginBps'>): string | null {
  if (s.linkKind === null) return null;
  if (s.linkKind === 0) return `fixed:${s.minRateBps}`;
  if (s.linkMarginBps === null) return null;
  return `link:${s.linkKind}:${s.linkMarginBps}:${s.minRateBps}`;
}

/** Whether the slot may still lend at `at` (its lend-until not passed). */
export function slotOpenAt(s: Pick<TurnSlot, 'lendUntil'>, at: number): boolean {
  return s.lendUntil === 0 || s.lendUntil > at;
}

/** `owner`'s slots among `slots` (one pair's active slots), each with its place at `at`. */
export function turnsFor(owner: string, slots: readonly TurnSlot[], at: number): TurnSlotAnswer[] {
  const who = owner.toLowerCase();
  const open = slots.filter((s) => slotOpenAt(s, at));
  return slots
    .filter((s) => s.owner.toLowerCase() === who)
    .sort((a, b) => a.slot - b.slot)
    .map((s) => {
      const waitingSince = slotWaitingSince(s);
      const key = rateKey(s);
      const isOpen = slotOpenAt(s, at);
      let place: TurnPlace | null = null;
      if (isOpen && waitingSince !== null && key !== null) {
        place = { ahead: 0, tied: 0, unknown: 0, atRate: 1 };
        for (const o of open) {
          if (o === s || rateKey(o) !== key) continue;
          place.atRate++;
          const w = slotWaitingSince(o);
          if (w === null) place.unknown++;
          else if (w < waitingSince) place.ahead++;
          else if (w === waitingSince) place.tied++;
        }
      }
      return {
        slot: s.slot,
        minRateBps: s.minRateBps,
        linked: s.linkKind === null ? null : s.linkKind !== 0,
        linkMarginBps: s.linkKind === null || s.linkKind === 0 ? null : s.linkMarginBps,
        termsSetAt: s.termsSetAt,
        waitingSince,
        open: isOpen,
        place,
      };
    });
}

/**
 * The waiting-since time of each open lender offer on one pair, for the
 * instant-borrow chooser's turn order (owner ruling 2026-12-06, offers in the
 * order). An on-book lender offer is funded from the lender's wallet when it
 * is posted, so no platform balance waits behind it: its time is when its
 * terms were set, the posting or its last change. A signed offer's time is
 * when it entered the book. null = not known; the chooser counts such an
 * offer apart, never ahead of or behind anyone.
 */
export interface OfferTurnsAnswer {
  chainId: number;
  lendingAsset: string;
  collateralAsset: string;
  rule: typeof LENDER_TURNS_RULE;
  asOf: { block: number; chainTime: number | null };
  /** On-book lender offers, by offer id. */
  offers: { offerId: number; waitingSince: number | null }[];
  /** Signed lender offers in the book, by order hash. */
  signed: { orderHash: string; waitingSince: number | null }[];
}

/** An on-book offer's terms time: the later of its posting and its last change; null when the posting time is not recorded. */
export function offerWaitingSince(createdAt: number | null, lastModifiedAt: number | null): number | null {
  if (createdAt === null || createdAt <= 0) return null;
  return lastModifiedAt === null ? createdAt : Math.max(createdAt, lastModifiedAt);
}

// ─── Reading the answer (the app) ─────────────────────────────────────────

export class LenderTurnsAnswerError extends Error {
  readonly part: string;
  constructor(part: string) {
    super(`lender turns answer: bad ${part}`);
    this.name = 'LenderTurnsAnswerError';
    this.part = part;
  }
}

const ADDRESS = /^0x[0-9a-f]{40}$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const nat = (v: unknown, part: string): number => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0) throw new LenderTurnsAnswerError(part);
  return v;
};
const natOrNull = (v: unknown, part: string): number | null => (v === null ? null : nat(v, part));
const int = (v: unknown, part: string): number => {
  if (typeof v !== 'number' || !Number.isSafeInteger(v)) throw new LenderTurnsAnswerError(part);
  return v;
};
const addr = (v: unknown, part: string): string => {
  if (typeof v !== 'string' || !ADDRESS.test(v)) throw new LenderTurnsAnswerError(part);
  return v;
};

function parsePlace(v: unknown): TurnPlace | null {
  if (v === null) return null;
  if (!isObj(v)) throw new LenderTurnsAnswerError('place');
  const p = { ahead: nat(v.ahead, 'place.ahead'), tied: nat(v.tied, 'place.tied'), unknown: nat(v.unknown, 'place.unknown'), atRate: nat(v.atRate, 'place.atRate') };
  if (p.atRate < 1 + p.ahead + p.tied + p.unknown) throw new LenderTurnsAnswerError('place.atRate');
  return p;
}

/** Check an answer's shape before the app shows any of it; throws on anything off. */
export function parseLenderTurnsAnswer(v: unknown): LenderTurnsAnswer {
  if (!isObj(v)) throw new LenderTurnsAnswerError('answer');
  if (v.rule !== LENDER_TURNS_RULE) throw new LenderTurnsAnswerError('rule');
  if (!isObj(v.asOf)) throw new LenderTurnsAnswerError('asOf');
  if (!Array.isArray(v.slots)) throw new LenderTurnsAnswerError('slots');
  return {
    chainId: nat(v.chainId, 'chainId'),
    lendingAsset: addr(v.lendingAsset, 'lendingAsset'),
    collateralAsset: addr(v.collateralAsset, 'collateralAsset'),
    owner: addr(v.owner, 'owner'),
    rule: LENDER_TURNS_RULE,
    asOf: { block: nat(v.asOf.block, 'asOf.block'), chainTime: natOrNull(v.asOf.chainTime, 'asOf.chainTime') },
    judgedAt: nat(v.judgedAt, 'judgedAt'),
    balanceWaitingSince: natOrNull(v.balanceWaitingSince, 'balanceWaitingSince'),
    slots: v.slots.map((s, i) => {
      if (!isObj(s)) throw new LenderTurnsAnswerError(`slots[${i}]`);
      if (s.linked !== null && typeof s.linked !== 'boolean') throw new LenderTurnsAnswerError(`slots[${i}].linked`);
      if (typeof s.open !== 'boolean') throw new LenderTurnsAnswerError(`slots[${i}].open`);
      return {
        slot: nat(s.slot, `slots[${i}].slot`),
        minRateBps: nat(s.minRateBps, `slots[${i}].minRateBps`),
        linked: s.linked as boolean | null,
        linkMarginBps: s.linkMarginBps === null ? null : int(s.linkMarginBps, `slots[${i}].linkMarginBps`),
        termsSetAt: natOrNull(s.termsSetAt, `slots[${i}].termsSetAt`),
        waitingSince: natOrNull(s.waitingSince, `slots[${i}].waitingSince`),
        open: s.open,
        place: parsePlace(s.place),
      };
    }),
  };
}

const HASH = /^0x[0-9a-f]{64}$/;

/** Check an offer-turns answer's shape before the app uses any of it; throws on anything off. */
export function parseOfferTurnsAnswer(v: unknown): OfferTurnsAnswer {
  if (!isObj(v)) throw new LenderTurnsAnswerError('answer');
  if (v.rule !== LENDER_TURNS_RULE) throw new LenderTurnsAnswerError('rule');
  if (!isObj(v.asOf)) throw new LenderTurnsAnswerError('asOf');
  if (!Array.isArray(v.offers)) throw new LenderTurnsAnswerError('offers');
  if (!Array.isArray(v.signed)) throw new LenderTurnsAnswerError('signed');
  return {
    chainId: nat(v.chainId, 'chainId'),
    lendingAsset: addr(v.lendingAsset, 'lendingAsset'),
    collateralAsset: addr(v.collateralAsset, 'collateralAsset'),
    rule: LENDER_TURNS_RULE,
    asOf: { block: nat(v.asOf.block, 'asOf.block'), chainTime: natOrNull(v.asOf.chainTime, 'asOf.chainTime') },
    offers: v.offers.map((o, i) => {
      if (!isObj(o)) throw new LenderTurnsAnswerError(`offers[${i}]`);
      return { offerId: nat(o.offerId, `offers[${i}].offerId`), waitingSince: natOrNull(o.waitingSince, `offers[${i}].waitingSince`) };
    }),
    signed: v.signed.map((o, i) => {
      if (!isObj(o) || typeof o.orderHash !== 'string' || !HASH.test(o.orderHash)) throw new LenderTurnsAnswerError(`signed[${i}]`);
      return { orderHash: o.orderHash, waitingSince: natOrNull(o.waitingSince, `signed[${i}].waitingSince`) };
    }),
  };
}
