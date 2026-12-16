/**
 * #4537 A3d-2 — the matcher's basket slot fill step: which slots count as
 * baskets, the free check before a preview, and the walk's handling of a
 * preview, a stop, a simulated refusal, a fill and an uncertain send.
 */
import { describe, expect, it } from 'vitest';
import {
  BASKET_SLOT_ABI,
  BASKET_SLOT_MAX_SUBMITS_PER_RUN,
  basketSlotFill,
  basketSlotKey,
  isBasketSlot,
  refusalAccount,
  runBasketSlotWalk,
  type BasketSlotIo,
  type BasketSlotSendOutcome,
} from '../src/basketSlotFill';
import { TermsNotCurrent } from '../src/termsRefusal';
import {
  borrowerFitsIntent,
  intentFillUnits,
  sizeIntentFill,
  type LenderIntentSummary,
  type MatchPreview,
  type OfferLite,
} from '../src/matcher';

const ZERO = '0x0000000000000000000000000000000000000000' as const;
const USDC = '0x00000000000000000000000000000000000000aa' as const;
const WETH = '0x00000000000000000000000000000000000000B1' as const;
const WBTC = '0x00000000000000000000000000000000000000b2' as const;
const LINK = '0x00000000000000000000000000000000000000b3' as const;

const L1 = '0x000000000000000000000000000000000000000A' as const;
const L2 = '0x000000000000000000000000000000000000000C' as const;
const BW = '0x000000000000000000000000000000000000000B' as const;
const BW2 = '0x000000000000000000000000000000000000000D' as const;

function slot(owner: `0x${string}`, p: Partial<LenderIntentSummary> = {}): LenderIntentSummary {
  return {
    owner,
    lendingAsset: USDC,
    collateralAsset: ZERO,
    slot: 0,
    maxExposure: 10_000n,
    minRateBps: 100n,
    maxInitLtvBps: 0,
    maxDurationDays: 90,
    minFillAmount: 100n,
    requiresKeeperAuth: false,
    livePrincipal: 0n,
    couldFill: 10_000n,
    lendUntil: 0n,
    acceptsProRata: false,
    ...p,
  };
}

function borrower(id: bigint, creator: `0x${string}`, p: Partial<OfferLite> = {}): OfferLite {
  return {
    id,
    creator,
    offerType: 1,
    accepted: false,
    assetType: 0,
    collateralAssetType: 0,
    lendingAsset: USDC,
    collateralAsset: ZERO,
    durationDays: 30n,
    amount: 1_000n,
    amountMax: 1_000n,
    amountFilled: 0n,
    interestRateBpsMax: 1_000n,
    fillMode: 0,
    useFullTermInterest: true,
    allowsPartialRepay: false,
    createdAt: 0n,
    termsSetAt: 0n,
    minLiquidationLtvBps: 0,
    maxLiqDiscountBps: 10_000,
    ...p,
  };
}

const legsOf = (...assets: string[]) => new Set(assets.map((a) => a.toLowerCase()));

const ok = (amount: bigint): MatchPreview => ({
  errorCode: 0,
  matchAmount: amount,
  matchRateBps: 500n,
  reqCollateral: 0n,
  lenderRemainingPostMatch: 0n,
});
const code = (errorCode: number): MatchPreview => ({ ...ok(0n), errorCode });

type WalkIo = Omit<BasketSlotIo, 'termsSide' | 'keepersPaused'> & Partial<Pick<BasketSlotIo, 'termsSide' | 'keepersPaused'>>;

function walk(
  slots: LenderIntentSummary[],
  borrowers: OfferLite[],
  slotLegs: Map<string, Set<string>>,
  offerLegs: Map<bigint, Set<string>>,
  io: WalkIo,
  opts: {
    uncertain?: Set<string>;
    previewsLeft?: number;
    submitsLeft?: number;
    notCurrent?: TermsNotCurrent;
    draws?: [LenderIntentSummary, bigint][];
  } = {},
) {
  const lines: string[] = [];
  const draws = opts.draws ?? [];
  return runBasketSlotWalk({
    units: intentFillUnits(slots, borrowers, 0),
    slotLegs,
    offerLegs,
    fits: borrowerFitsIntent,
    size: (i, o) => sizeIntentFill(i, o),
    draw: (i, amount) => draws.push([i, amount]),
    uncertainBorrowers: opts.uncertain ?? new Set(),
    notCurrent: opts.notCurrent ?? new TermsNotCurrent(),
    passEndMs: Number.MAX_SAFE_INTEGER,
    previewsLeft: opts.previewsLeft ?? 2000,
    submitsLeft: opts.submitsLeft ?? 25,
    io: { termsSide: async () => null, keepersPaused: async () => false, ...io },
    log: (l) => lines.push(l),
  }).then((r) => ({ ...r, lines, draws }));
}

describe('basket slot keys', () => {
  it('counts a slot with a zero collateral key as a basket slot', () => {
    expect(isBasketSlot(slot(L1))).toBe(true);
    expect(isBasketSlot(slot(L1, { collateralAsset: WETH }))).toBe(false);
  });

  it('keys a slot by owner, lending asset and slot number, ignoring case', () => {
    expect(basketSlotKey(slot(L1, { slot: 3 }))).toBe(basketSlotKey({ owner: L1.toLowerCase() as `0x${string}`, lendingAsset: USDC, slot: 3 }));
    expect(basketSlotKey(slot(L1, { slot: 3 }))).not.toBe(basketSlotKey(slot(L1, { slot: 4 })));
  });

  it('carries the three entries the step reads or sends, and every error', () => {
    const fns = BASKET_SLOT_ABI.filter((x) => x.type === 'function').map((x) => (x as { name: string }).name);
    expect(fns.sort()).toEqual(['getBasketSlot', 'matchBasketSlot', 'previewBasketSlot']);
    expect(BASKET_SLOT_ABI.some((x) => x.type === 'error' && x.name === 'LenderIntentInactive')).toBe(true);
  });
});

describe('basketSlotFill (the free check)', () => {
  const S = slot(L1);
  const slotLegs = new Map([[basketSlotKey(S), legsOf(WETH, WBTC, LINK)]]);
  const size = (i: LenderIntentSummary, o: OfferLite) => sizeIntentFill(i, o);

  it('fills the whole borrower amount when every pledged asset is named', () => {
    const B = borrower(7n, BW);
    expect(basketSlotFill(S, B, slotLegs, new Map([[7n, legsOf(WETH, WBTC)]]), size)).toBe(1_000n);
  });

  it('refuses a borrower pledging an asset the slot does not name', () => {
    const B = borrower(7n, BW);
    const other = '0x00000000000000000000000000000000000000c1';
    expect(basketSlotFill(S, B, slotLegs, new Map([[7n, legsOf(WETH, other)]]), size)).toBeNull();
  });

  it('refuses a slot or an offer whose assets were not read', () => {
    const B = borrower(7n, BW);
    expect(basketSlotFill(S, B, new Map(), new Map([[7n, legsOf(WETH)]]), size)).toBeNull();
    expect(basketSlotFill(S, B, slotLegs, new Map(), size)).toBeNull();
  });

  it('refuses a borrower already part filled, or below the slot floor', () => {
    expect(basketSlotFill(S, borrower(7n, BW, { amountFilled: 1n }), slotLegs, new Map([[7n, legsOf(WETH)]]), size)).toBeNull();
    expect(basketSlotFill(S, borrower(7n, BW, { amount: 50n, amountMax: 50n }), slotLegs, new Map([[7n, legsOf(WETH)]]), size)).toBeNull();
  });

  it('refuses when the slot has no room for the whole amount', () => {
    const tight = slot(L1, { couldFill: 999n });
    const legs = new Map([[basketSlotKey(tight), legsOf(WETH)]]);
    expect(basketSlotFill(tight, borrower(7n, BW), legs, new Map([[7n, legsOf(WETH)]]), size)).toBeNull();
  });
});

describe('runBasketSlotWalk', () => {
  const S1 = slot(L1);
  const S2 = slot(L2);
  const slotLegs = new Map([
    [basketSlotKey(S1), legsOf(WETH, WBTC)],
    [basketSlotKey(S2), legsOf(WETH, WBTC)],
  ]);

  it('previews, sends the whole amount, marks the borrower filled and draws the balance', async () => {
    const B = borrower(7n, BW);
    const sent: [string, bigint, bigint][] = [];
    const r = await walk([S1], [B], slotLegs, new Map([[7n, legsOf(WETH)]]), {
      preview: async () => ok(1_000n),
      submit: async (i, o, amount): Promise<BasketSlotSendOutcome> => {
        sent.push([i.owner, o.id, amount]);
        return { kind: 'filled' };
      },
    });
    expect(sent).toEqual([[L1, 7n, 1_000n]]);
    expect(r.submits).toBe(1);
    expect(r.attempts).toBe(1);
    expect(B.amountFilled).toBe(1_000n);
    expect(r.draws).toEqual([[S1, 1_000n]]);
  });

  it('fills a borrower once even when two slots could', async () => {
    const B = borrower(7n, BW);
    let sends = 0;
    const r = await walk([S1, S2], [B], slotLegs, new Map([[7n, legsOf(WETH)]]), {
      preview: async () => ok(1_000n),
      submit: async () => {
        sends += 1;
        return { kind: 'filled' };
      },
    });
    expect(sends).toBe(1);
    expect(r.submits).toBe(1);
  });

  it('sends nothing for a pair the free check refuses, and spends no preview', async () => {
    let previews = 0;
    const other = '0x00000000000000000000000000000000000000c1';
    const r = await walk([S1], [borrower(7n, BW)], slotLegs, new Map([[7n, legsOf(other)]]), {
      preview: async () => {
        previews += 1;
        return ok(1_000n);
      },
      submit: async () => ({ kind: 'filled' }),
    });
    expect(previews).toBe(0);
    expect(r.previews).toBe(0);
  });

  it('stops the step when the keeper capacity is spent', async () => {
    const r = await walk([S1, S2], [borrower(7n, BW), borrower(8n, BW2)], slotLegs, new Map([[7n, legsOf(WETH)], [8n, legsOf(WETH)]]), {
      preview: async () => code(18),
      submit: async () => ({ kind: 'filled' }),
    });
    expect(r.capacitySpent).toBe(true);
    expect(r.previews).toBe(1);
  });

  it('stops the step at an entry gate (paused, sanctioned keeper, matcher off)', async () => {
    for (const c of [19, 20, 21]) {
      const r = await walk([S1, S2], [borrower(7n, BW), borrower(8n, BW2)], slotLegs, new Map([[7n, legsOf(WETH)], [8n, legsOf(WETH)]]), {
        preview: async () => code(c),
        submit: async () => ({ kind: 'filled' }),
      });
      expect(r.stoppedBy).toBe('gate');
      expect(r.previews).toBe(1);
    }
  });

  it('moves on from a pair-level preview refusal', async () => {
    const seen: bigint[] = [];
    const r = await walk([S1], [borrower(7n, BW), borrower(8n, BW2)], slotLegs, new Map([[7n, legsOf(WETH)], [8n, legsOf(WETH)]]), {
      preview: async (_i, o) => {
        seen.push(o.id);
        return o.id === 7n ? code(5) : ok(1_000n);
      },
      submit: async () => ({ kind: 'filled' }),
    });
    expect(seen.sort()).toEqual([7n, 8n]);
    expect(r.submits).toBe(1);
  });

  it('re-reads the keeper pause before a send and stops when it is set', async () => {
    let sends = 0;
    const r = await walk([S1], [borrower(7n, BW)], slotLegs, new Map([[7n, legsOf(WETH)]]), {
      preview: async () => ok(1_000n),
      keepersPaused: async () => true,
      submit: async () => {
        sends += 1;
        return { kind: 'filled' };
      },
    });
    expect(sends).toBe(0);
    expect(r.stoppedBy).toBe('paused');
  });

  it('passes over a slot after a refusal that holds for all its borrowers', async () => {
    const tried: bigint[] = [];
    const r = await walk([S1], [borrower(7n, BW), borrower(8n, BW2)], slotLegs, new Map([[7n, legsOf(WETH)], [8n, legsOf(WETH)]]), {
      preview: async () => ok(1_000n),
      submit: async (_i, o) => {
        tried.push(o.id);
        return { kind: 'refused', reason: 'KeeperAccessRequired' };
      },
    });
    expect(tried.length).toBe(1);
    expect(r.refused).toBe(1);
    expect(r.attempts).toBe(0);
    expect(r.lines.some((l) => l.includes('KeeperAccessRequired'))).toBe(true);
  });

  it('sets the slot aside for an account refusal naming its owner, the borrower otherwise', async () => {
    const tried: string[] = [];
    const rOwner = await walk([S1], [borrower(7n, BW), borrower(8n, BW2)], slotLegs, new Map([[7n, legsOf(WETH)], [8n, legsOf(WETH)]]), {
      preview: async () => ok(1_000n),
      submit: async (i, o) => {
        tried.push(`${i.owner}:${o.id}`);
        return { kind: 'refused', reason: 'ProtectedVaultLocked', account: L1 };
      },
    });
    expect(tried.length).toBe(1);
    expect(rOwner.refused).toBe(1);

    // The borrower's account: that borrower leaves the walk, the slot stays and
    // the next slot is not offered the same borrower.
    tried.length = 0;
    const r = await walk([S1, S2], [borrower(7n, BW), borrower(8n, BW2)], slotLegs, new Map([[7n, legsOf(WETH)], [8n, legsOf(WETH)]]), {
      preview: async () => ok(1_000n),
      submit: async (i, o) => {
        tried.push(`${i.owner}:${o.id}`);
        return o.id === 7n ? { kind: 'refused', reason: 'AccountRetired', account: BW } : { kind: 'filled' };
      },
    });
    expect(tried.filter((t) => t.endsWith(':7')).length).toBe(1);
    expect(r.submits).toBe(1);
  });

  it('reads the account an account refusal names', () => {
    const revertOf = (errorName: string, args: unknown[]) => {
      const inner = { name: 'ContractFunctionRevertedError', data: { errorName, args } };
      return Object.assign(new Error('reverted'), {
        walk: (fn: (x: unknown) => boolean) => (fn(inner) ? inner : null),
      });
    };
    expect(refusalAccount(revertOf('AccountRetired', [BW]))).toBe(BW);
    expect(refusalAccount(revertOf('IntentTermsTooFresh', [L1, 5n]))).toBe(L1);
    expect(refusalAccount(revertOf('ExposureExceeded', [BW]))).toBeUndefined();
    expect(refusalAccount(new Error('transport'))).toBeUndefined();
  });

  it('keeps a slot after a refusal that is the pair own', async () => {
    const tried: bigint[] = [];
    const r = await walk([S1], [borrower(7n, BW), borrower(8n, BW2)], slotLegs, new Map([[7n, legsOf(WETH)], [8n, legsOf(WETH)]]), {
      preview: async () => ok(1_000n),
      submit: async (_i, o) => {
        tried.push(o.id);
        return tried.length === 1 ? { kind: 'refused', reason: 'ExposureExceeded' } : { kind: 'filled' };
      },
    });
    expect(tried.length).toBe(2);
    expect(r.submits).toBe(1);
  });

  it('records a wallet the Terms rule refuses, from the preview or the simulation', async () => {
    const notCurrent = new TermsNotCurrent();
    await walk([S1], [borrower(7n, BW)], slotLegs, new Map([[7n, legsOf(WETH)]]), {
      preview: async () => code(27),
      submit: async () => ({ kind: 'filled' }),
      termsSide: async () => ({ side: 'b', block: { wallet: BW, version: 4 } }),
    }, { notCurrent });
    expect(notCurrent.has(BW)).toBe(true);

    const nc2 = new TermsNotCurrent();
    const r = await walk([S1], [borrower(7n, BW)], slotLegs, new Map([[7n, legsOf(WETH)]]), {
      preview: async () => ok(1_000n),
      submit: async () => ({ kind: 'refused', reason: 'TermsNotAccepted' }),
      termsSide: async () => ({ side: 'a', block: { wallet: L1, version: 4 } }),
    }, { notCurrent: nc2 });
    expect(nc2.has(L1)).toBe(true);
    expect(r.refused).toBe(1);
  });

  it('holds back a borrower left in flight by an uncertain send, here or earlier in the run', async () => {
    const B = borrower(7n, BW);
    const r = await walk([S1, S2], [B], slotLegs, new Map([[7n, legsOf(WETH)]]), {
      preview: async () => ok(1_000n),
      submit: async () => ({ kind: 'uncertain' }),
    });
    expect(r.attempts).toBe(1);
    expect(r.submits).toBe(0);
    expect([...r.uncertainBorrowers]).toEqual(['7']);
    expect(B.amountFilled).toBe(0n);

    let previews = 0;
    await walk([S1], [borrower(7n, BW)], slotLegs, new Map([[7n, legsOf(WETH)]]), {
      preview: async () => {
        previews += 1;
        return ok(1_000n);
      },
      submit: async () => ({ kind: 'filled' }),
    }, { uncertain: new Set(['7']) });
    expect(previews).toBe(0);
  });

  it('stops for the run when a send is deferred past the deadline', async () => {
    let sends = 0;
    const r = await walk([S1, S2], [borrower(7n, BW), borrower(8n, BW2)], slotLegs, new Map([[7n, legsOf(WETH)], [8n, legsOf(WETH)]]), {
      preview: async () => ok(1_000n),
      submit: async () => {
        sends += 1;
        return { kind: 'deferred' };
      },
    });
    expect(sends).toBe(1);
    expect(r.attempts).toBe(0);
    expect(r.draws).toEqual([]);
  });

  it('keeps within the shared limits the matcher has left', async () => {
    const r0 = await walk([S1], [borrower(7n, BW)], slotLegs, new Map([[7n, legsOf(WETH)]]), {
      preview: async () => ok(1_000n),
      submit: async () => ({ kind: 'filled' }),
    }, { previewsLeft: 0 });
    expect(r0.previews).toBe(0);

    const r1 = await walk([S1], [borrower(7n, BW)], slotLegs, new Map([[7n, legsOf(WETH)]]), {
      preview: async () => ok(1_000n),
      submit: async () => ({ kind: 'filled' }),
    }, { submitsLeft: 0 });
    expect(r1.attempts).toBe(0);
  });

  it('sends at most its own per-run cap', async () => {
    const slots = Array.from({ length: 8 }, (_, k) =>
      slot(`0x00000000000000000000000000000000000001${k.toString(16).padStart(2, '0')}` as `0x${string}`),
    );
    const legs = new Map(slots.map((s) => [basketSlotKey(s), legsOf(WETH)]));
    const borrowers = Array.from({ length: 8 }, (_, k) =>
      borrower(BigInt(100 + k), `0x00000000000000000000000000000000000002${k.toString(16).padStart(2, '0')}` as `0x${string}`),
    );
    const offerLegs = new Map(borrowers.map((b) => [b.id, legsOf(WETH)]));
    const r = await walk(slots, borrowers, legs, offerLegs, {
      preview: async () => ok(1_000n),
      submit: async () => ({ kind: 'filled' }),
    });
    expect(r.attempts).toBe(BASKET_SLOT_MAX_SUBMITS_PER_RUN);
  });
});
