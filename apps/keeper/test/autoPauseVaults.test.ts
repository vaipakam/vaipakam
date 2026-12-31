/**
 * #4190 signal 4 — the auto-pause watcher's vault pass: that how much there is
 * to read never holds back the other signals, what one run and one vault may
 * take, where the next run goes on from, and which assets are read.
 */
import { isPriceView } from '../host/autoPauseChain';
import { describe, expect, it } from 'vitest';
import type { Address, Hex } from 'viem';
import { runAssetWatch, runAutoPause, type LedgerPair, type RunDeps } from '../src/autoPause';
import { ASSETS_PER_VISIT, RUN_BUDGET_MS, runVaultWatch, type VaultRunDeps } from '../src/autoPauseVaults';
import type { VaultSource } from '../src/autoPauseLedger';
import { bookAssets, d1VaultSource } from '../host/autoPauseHost';
import { adoptedHere, ASSET, DIAMOND, fakeChain, memMarks, memStore, settings, VAULT, vaultSource } from './helpers/autoPauseRun';
import { createSharedD1 } from './helpers/schemas';

const at = (i: number) => `0x${(i + 1).toString(16).padStart(40, '0')}` as Address;
const PRICED = [ASSET, ...Array.from({ length: 40 }, (_, i) => at(i)), ...Array.from({ length: 250 }, (_, i) => at(1000 + i))].join(',');
const FP = `0x${'cd'.repeat(32)}` as Hex;
const MISMATCH = { state: 'mismatch' as const, moved: ['the facet list'], fingerprint: FP };
const whole = (p: LedgerPair) => ({ holder: p.vault, asset: p.asset, liened: 5n, held: 0n, balance: 5n });
const short = (p: LedgerPair) => ({ holder: p.vault, asset: p.asset, liened: 10n, held: 0n, balance: 5n });

/** A pass's dependencies over one fake network, with a clock each read can move. */
function rig(chain: ReturnType<typeof fakeChain>, vaults: VaultSource = vaultSource(), marks = memMarks({ diamond: DIAMOND, 'code-match': '50' })) {
  const clock = { ms: 0 };
  // The guard has answered for these before (`which assets can pause` sets its own).
  if (!marks.m.has('1|pausing-assets') && marks.m.has('1|diamond')) marks.m.set('1|pausing-assets', PRICED);
  const alerts: string[] = [];
  const store = memStore();
  const deps: VaultRunDeps = {
    chains: [chain],
    store,
    marks,
    vaults,
    settings: settings(),
    armed: true,
    adopted: adoptedHere,
    holdLease: async () => true,
    alert: async (_c, _k, text) => void alerts.push(text),
    nowSec: () => Math.floor(clock.ms / 1000),
    clockMs: () => clock.ms,
    log: () => {},
  };
  return { deps, clock, alerts, store, marks };
}

describe('the vault pass holds back no other signal (#4190)', () => {
  it('a code change pauses on its second read while the vault pass is still reading', async () => {
    const chain = fakeChain({ code: MISMATCH });
    let asked = 0;
    // Many assets, and the first read never answers.
    chain.vaultLedgers = () => {
      asked += 1;
      return new Promise(() => {});
    };
    const { deps, clock } = rig(chain, vaultSource({ all: Array.from({ length: 100 }, (_, i) => at(i)), vaultAssets: async () => Array.from({ length: 80 }, (_, i) => at(1000 + i)) }));
    let done = false;
    void runVaultWatch(deps).then(() => (done = true));
    await runAutoPause(deps);
    chain.next();
    clock.ms += 60_000;
    await runAutoPause(deps);
    expect(chain.sent).toHaveLength(1);
    expect(asked).toBe(1);
    expect(done).toBe(false);
  });

  it('the asset pass too', async () => {
    const chain = fakeChain({ code: MISMATCH });
    chain.observeAssets = () => new Promise(() => {});
    const { deps } = rig(chain);
    void runAssetWatch(deps);
    await runAutoPause(deps);
    chain.next();
    await runAutoPause(deps);
    expect(chain.sent).toHaveLength(1);
  });

  it('sends one pause when two passes trip at once', async () => {
    const chain = fakeChain({ code: MISMATCH });
    chain.vaultLedgers = async (pairs) => pairs.map(short);
    let paused = false;
    const read = chain.status;
    chain.status = async () => ({ ...(await read()), paused });
    chain.autoPause = async (reason) => {
      await new Promise((r) => setTimeout(r, 5));
      chain.sent.push(reason);
      paused = true;
      return { kind: 'sent', hash: '0xabc' as Hex, status: 'success' };
    };
    const { deps, clock } = rig(chain, vaultSource({ all: [VAULT], vaultAssets: async () => [ASSET] }));
    await Promise.all([runAutoPause(deps), runVaultWatch(deps)]);
    chain.next();
    clock.ms += 5 * 60_000;
    await Promise.all([runAutoPause(deps), runVaultWatch(deps)]);
    expect(chain.sent).toHaveLength(1);
  });

  it('reads nothing until the code pass has opened the network', async () => {
    const chain = fakeChain();
    let asked = 0;
    chain.vaultLedgers = async (pairs) => {
      asked += 1;
      return pairs.map(short);
    };
    const { deps, store } = rig(chain, vaultSource({ all: [VAULT], vaultAssets: async () => [ASSET] }), memMarks());
    await runVaultWatch(deps);
    expect([asked, store.rows.size]).toEqual([0, 0]);
  });
});

describe('a step that fails skips none after it (#4190)', () => {
  it('in the code pass, when an ownership notice can be neither posted nor kept', async () => {
    const chain = fakeChain({ code: MISMATCH, owners: [{ hash: '0xfeed' as Hex, block: 101n, emitter: DIAMOND, event: 'RoleGranted', detail: 'x' }] });
    const { deps, store } = rig(chain, vaultSource(), memMarks({ diamond: DIAMOND, 'code-match': '50', 'owner-scan': '100' }));
    chain.next();
    const down: RunDeps = {
      ...deps,
      alert: async () => {
        throw new Error('database unreachable');
      },
    };
    await runAutoPause(down);
    expect(store.rows.size).toBe(1);
    chain.next();
    await runAutoPause(down);
    expect(chain.sent).toHaveLength(1);
  });

  it('in the vault pass, when the treasury record cannot be read', async () => {
    const chain = fakeChain();
    chain.treasuryAssets = async () => [ASSET];
    chain.treasuryLedgers = async () => {
      throw new Error('rpc down');
    };
    chain.vaultLedgers = async (pairs) => pairs.map(short);
    const { deps, store, alerts } = rig(chain, vaultSource({ all: [VAULT], vaultAssets: async () => [ASSET] }));
    await runVaultWatch(deps);
    expect(store.rows.has(`vault-ledger|${VAULT}:${ASSET}`)).toBe(true);
    expect(alerts.join('\n')).toMatch(/the treasury record failed: .*The other steps still run/);
  });

  it('one row that cannot be written holds back neither the others nor the pause', async () => {
    const chain = fakeChain();
    chain.vaultLedgers = async (pairs) => pairs.map(short);
    const { deps, store, clock } = rig(chain, vaultSource({ all: [VAULT], vaultAssets: async () => [at(1), at(2)] }));
    await runVaultWatch(deps);
    expect(store.rows.size).toBe(2);
    const upsert = store.upsert;
    store.upsert = async (c, s, sub, row) => {
      if (sub.endsWith(at(1))) throw new Error('database unreachable');
      return upsert(c, s, sub, row);
    };
    chain.next();
    clock.ms += 5 * 60_000;
    await runVaultWatch(deps);
    expect(chain.sent).toHaveLength(1);
  });
});

describe('what a run of the vault pass reads (#4190)', () => {
  /** A network that records the pairs it is asked for, each request taking `ms`. */
  function slow(ms: number, clock: () => { ms: number }) {
    const chain = fakeChain();
    const read: string[] = [];
    chain.vaultLedgers = async (pairs) => {
      clock().ms += ms;
      read.push(...pairs.map((p) => `${p.vault}:${p.asset}`));
      return pairs.map(whole);
    };
    return { chain, read };
  }

  it('stops when its time is spent, and later runs reach every vault and asset', async () => {
    let clock = { ms: 0 };
    const { chain, read } = slow(5_000, () => clock);
    const vaults = Array.from({ length: 30 }, (_, i) => at(i));
    const assets = Array.from({ length: 40 }, (_, i) => at(1000 + i));
    const r = rig(chain, vaultSource({ all: vaults, vaultAssets: async () => assets }));
    clock = r.clock;
    let runs = 0;
    while (new Set(read).size < 1200 && runs < 60) {
      const began = clock.ms;
      await runVaultWatch(r.deps);
      expect(clock.ms - began).toBeLessThanOrEqual(RUN_BUDGET_MS + 5_000);
      clock.ms += 60_000;
      runs += 1;
    }
    expect(new Set(read).size).toBe(1200);
    // A vault whose assets do not fit one visit gives way to the next vault.
    expect(new Set(read.slice(0, 100).map((p) => p.split(':')[0])).size).toBeGreaterThan(1);
  });

  it('gives one vault at most its share, and goes on from there at its next visit', async () => {
    let clock = { ms: 0 };
    const { chain, read } = slow(1, () => clock);
    const many = Array.from({ length: 250 }, (_, i) => at(1000 + i));
    const r = rig(chain, vaultSource({ all: [at(0), at(1)], vaultAssets: async (_c, v) => (v === at(0) ? many : [ASSET]) }));
    clock = r.clock;
    await runVaultWatch(r.deps);
    expect(read).toHaveLength(ASSETS_PER_VISIT + 1);
    expect(read[ASSETS_PER_VISIT]).toBe(`${at(1)}:${ASSET}`);
    await runVaultWatch(r.deps);
    await runVaultWatch(r.deps);
    expect(new Set(read.filter((p) => p.startsWith(at(0)))).size).toBe(250);
  });

  it('reads the holdings with an open row first, the longest unread first', async () => {
    let clock = { ms: 0 };
    const { chain, read } = slow(1, () => clock);
    const r = rig(chain, vaultSource({ all: [at(0)], vaultAssets: async () => [ASSET] }));
    clock = r.clock;
    r.store.rows.set(`vault-ledger|${at(8)}:${ASSET}`, { since: 0, lastSeen: 9, reads: 1, firstBlock: 1n });
    r.store.rows.set(`vault-ledger|${at(9)}:${ASSET}`, { since: 0, lastSeen: 3, reads: 1, firstBlock: 1n });
    await runVaultWatch(r.deps);
    expect(read).toEqual([`${at(9)}:${ASSET}`, `${at(8)}:${ASSET}`, `${at(0)}:${ASSET}`]);
    expect(r.store.rows.size).toBe(0);
  });

  it('reads the watched assets in every vault, whatever its account has rows in', async () => {
    let clock = { ms: 0 };
    const { chain, read } = slow(1, () => clock);
    chain.everyVaultAssets = [ASSET];
    const r = rig(chain, vaultSource({ all: [at(0)] }));
    clock = r.clock;
    await runVaultWatch(r.deps);
    expect(read).toEqual([`${at(0)}:${ASSET}`]);
  });

  it('walks the treasury record over its runs', async () => {
    const chain = fakeChain();
    const assets = Array.from({ length: 40 }, (_, i) => at(i));
    const read: Address[] = [];
    chain.treasuryAssets = async () => assets;
    const r = rig(chain);
    chain.treasuryLedgers = async (some) => {
      r.clock.ms += 10_000;
      read.push(...some);
      return some.map((asset) => ({ holder: DIAMOND, asset, liened: 0n, held: 0n, balance: 1n }));
    };
    await runVaultWatch(r.deps);
    expect(read).toEqual(assets.slice(0, 16));
    await runVaultWatch(r.deps);
    await runVaultWatch(r.deps);
    expect(new Set(read).size).toBe(40);
  });

  it('posts the holdings it cannot read as one notice', async () => {
    const chain = fakeChain();
    chain.vaultLedgers = async (pairs) => pairs.map((p) => ({ holder: p.vault, asset: p.asset, why: 'no answer' }));
    const r = rig(chain, vaultSource({ all: [at(0), at(1)], vaultAssets: async () => [at(5), at(6)] }));
    await runVaultWatch(r.deps);
    expect(r.alerts).toHaveLength(1);
    expect(r.alerts[0]).toMatch(/could not read 4 holdings this run/);
  });

  it('keeps its undelivered notices apart from the code pass', async () => {
    const chain = fakeChain({ code: MISMATCH });
    chain.vaultLedgers = async (pairs) => pairs.map(short);
    const r = rig(chain, vaultSource({ all: [VAULT], vaultAssets: async () => [ASSET] }));
    const down = { ...r.deps, alert: async () => false };
    await Promise.all([runAutoPause(down), runVaultWatch(down)]);
    expect(r.marks.m.get('1|outbox')).toMatch(/signal 3/);
    expect(r.marks.m.get('1|outbox')).not.toMatch(/signal 4/);
    expect(r.marks.m.get('1|outbox-vaults')).toMatch(/signal 4/);
  });
});

describe('which assets can pause (#4190)', () => {
  const REAL = at(5000);
  /** Runs `n` minutes apart, each in a later block. */
  async function runs(r: ReturnType<typeof rig>, chain: ReturnType<typeof fakeChain>, n: number, everyMs = 60_000) {
    for (let i = 0; i < n; i++) {
      await runVaultWatch(r.deps);
      chain.next();
      r.clock.ms += everyMs;
    }
  }

  it('a real shortfall pauses on its second read beside many silent holdings of unpriced assets', async () => {
    const chain = fakeChain();
    const junk = Array.from({ length: 64 }, (_, i) => at(6000 + i));
    chain.hasPriceView = async (assets) => assets.map((a) => a === REAL);
    let answers = true;
    const r = rig(chain, vaultSource({ all: [at(0), VAULT], vaultAssets: async (_c, v) => (v === VAULT ? [REAL] : junk) }));
    chain.treasuryAssets = async () => [REAL, ...junk];
    chain.vaultLedgers = async (pairs) => {
      // The junk reads short once, then takes its full timeouts and never answers.
      if (pairs.some((p) => p.asset !== REAL) && !answers) r.clock.ms += 60_000;
      return pairs.map((p) => (p.asset === REAL || answers ? short(p) : { holder: p.vault, asset: p.asset, why: 'no answer' }));
    };
    await runVaultWatch(r.deps);
    expect([...r.store.rows.keys()]).toEqual([`vault-ledger|${VAULT}:${REAL}`]);
    answers = false;
    chain.next();
    r.clock.ms += 5 * 60_000;
    await runVaultWatch(r.deps);
    expect(chain.sent).toHaveLength(1);
    expect(chain.sent[0]).toContain(VAULT);
  });

  it('a silent holding of a priced asset goes behind the open rows not tried since', async () => {
    const chain = fakeChain();
    const r = rig(chain);
    const silent = Array.from({ length: 24 }, (_, i) => at(6000 + i));
    for (const a of silent) r.store.rows.set(`vault-ledger|${at(0)}:${a}`, { since: 0, lastSeen: 0, reads: 1, firstBlock: 1n });
    r.store.rows.set(`vault-ledger|${VAULT}:${REAL}`, { since: 0, lastSeen: 1, reads: 1, firstBlock: 1n });
    r.marks.m.set('1|pausing-assets', [...silent, REAL].join(','));
    r.clock.ms = 5 * 60_000;
    const tried: string[] = [];
    chain.vaultLedgers = async (pairs) => {
      tried.push(...pairs.map((p) => p.asset));
      if (pairs.some((p) => p.asset !== REAL)) r.clock.ms += 30_000;
      return pairs.map((p) => (p.asset === REAL ? short(p) : { holder: p.vault, asset: p.asset, why: 'no answer' }));
    };
    // 16 fit a run; every one is tried before any is tried again.
    await runs(r, chain, 2);
    expect(new Set(tried.slice(0, 25)).size).toBe(25);
    expect(chain.sent).toHaveLength(1);
  });

  it('an unpriced shortfall never pauses, in a vault or in the treasury, and is told in one notice a run', async () => {
    const chain = fakeChain();
    chain.hasPriceView = async (assets) => assets.map(() => false);
    chain.treasuryAssets = async () => [ASSET, at(7)];
    chain.vaultLedgers = async (pairs) => pairs.map(short);
    chain.treasuryLedgers = async (assets) => assets.map((asset) => ({ holder: DIAMOND, asset, liened: 9n, held: 0n, balance: 1n }));
    const r = rig(chain, vaultSource({ all: [VAULT], vaultAssets: async () => [ASSET, at(7)] }));
    await runs(r, chain, 4, 5 * 60_000);
    expect(chain.sent).toEqual([]);
    expect(r.store.rows.size).toBe(0);
    expect(r.alerts).toHaveLength(4);
    expect(r.alerts[0]).toMatch(/never pause the platform .*: 4 read short, the first /);
  });

  it('a distrusted price is a view of the asset, and only a missing one is not', () => {
    // IPriceGuard.PriceStatus: Priced, Unavailable, Divergent.
    expect([0, 1, 2].map(isPriceView)).toEqual([true, false, true]);
  });

  it('a treasury shortfall in a priced asset pauses', async () => {
    const chain = fakeChain();
    chain.treasuryAssets = async () => [ASSET];
    chain.treasuryLedgers = async (assets) => assets.map((asset) => ({ holder: DIAMOND, asset, liened: 9n, held: 0n, balance: 1n }));
    const r = rig(chain);
    r.marks.m.set('1|pausing-assets', ASSET);
    await runs(r, chain, 2, 5 * 60_000);
    expect(chain.sent).toHaveLength(1);
  });

  it('keeps the last answer while the status cannot be read, and pauses for no asset never answered for', async () => {
    for (const [known, sent] of [[ASSET, 1], ['', 0]] as const) {
      const chain = fakeChain();
      chain.hasPriceView = async (assets) => assets.map(() => null);
      chain.treasuryAssets = async () => [ASSET];
      chain.vaultLedgers = async (pairs) => pairs.map(short);
      const r = rig(chain, vaultSource({ all: [VAULT], vaultAssets: async () => [ASSET] }));
      r.marks.m.set('1|pausing-assets', known);
      await runs(r, chain, 2, 5 * 60_000);
      expect(chain.sent, known).toHaveLength(sent);
    }
  });

  it('the watched assets pause without a price, and an alert-only asset never does', async () => {
    const chain = fakeChain();
    chain.hasPriceView = async (assets) => assets.map(() => false);
    chain.everyVaultAssets = [ASSET];
    chain.vaultLedgers = async (pairs) => pairs.map(short);
    const r = rig(chain, vaultSource({ all: [VAULT] }));
    await runs(r, chain, 2, 5 * 60_000);
    expect(chain.sent).toHaveLength(1);
    const listed = rig(chain, vaultSource({ all: [VAULT] }));
    listed.deps.settings = { ...settings(), alertOnlyAssets: [`1:${ASSET}`] };
    chain.sent.length = 0;
    await runs(listed, chain, 3, 5 * 60_000);
    expect(chain.sent).toEqual([]);
    expect(listed.alerts[0]).toMatch(/alert-only list, so this never pauses/);
  });

  it('an alert-only asset is read before the rest, in vaults and in the treasury, and told apart from them', async () => {
    const chain = fakeChain();
    const junk = Array.from({ length: 40 }, (_, i) => at(5000 + i));
    chain.hasPriceView = async (assets) => assets.map(() => false);
    chain.treasuryAssets = async () => [ASSET, ...junk];
    const r = rig(chain, vaultSource({ all: [VAULT], vaultAssets: async () => [ASSET, ...junk] }));
    r.deps.settings = { ...settings(), alertOnlyAssets: [`1:${ASSET}`] };
    r.marks.m.set('1|pausing-assets', '');
    const order: string[] = [];
    chain.vaultLedgers = async (pairs) => {
      order.push(...pairs.map((p) => p.asset));
      return pairs.map(short);
    };
    chain.treasuryLedgers = async (assets) => {
      order.push(...assets.map((a) => `treasury ${a}`));
      return assets.map((asset) => ({ holder: DIAMOND, asset, liened: 9n, held: 0n, balance: 1n }));
    };
    await runVaultWatch(r.deps);
    expect(order.slice(0, 2)).toEqual([`treasury ${ASSET}`, ASSET]);
    const own = r.alerts.filter((a) => a.includes('alert-only list'));
    expect(own).toHaveLength(1);
    expect(own[0]).toMatch(/2 holdings of /);
    expect(r.alerts.filter((a) => a.includes('no price source')).every((a) => !a.includes(ASSET))).toBe(true);
    expect(r.store.rows.size).toBe(0);
    expect(chain.sent).toEqual([]);
  });

  it('drops an open row whose asset can no longer pause once its count would start again', async () => {
    const chain = fakeChain();
    const r = rig(chain);
    r.marks.m.set('1|pausing-assets', '');
    r.store.rows.set(`vault-ledger|${VAULT}:${ASSET}`, { since: 0, lastSeen: 0, reads: 1, firstBlock: 1n });
    r.clock.ms = 60_000;
    await runVaultWatch(r.deps);
    expect(r.store.rows.size).toBe(1);
    r.clock.ms = 11 * 60_000;
    await runVaultWatch(r.deps);
    expect(r.store.rows.size).toBe(0);
    expect(chain.sent).toEqual([]);
  });
});

describe('the assets and vaults the shared database names (#4190)', () => {
  const [ann, bob, cat] = [at(100), at(101), at(102)];
  const [vAnn, vBob, vCat] = [at(200), at(201), at(202)];
  const ZERO = `0x${'0'.repeat(40)}` as Address;
  const [T1, T2, T3, T4, T5, T6, T7, T8, T9, T10, T11, T12, T13] = Array.from({ length: 13 }, (_, i) => at(300 + i));

  function book() {
    const { db, d1 } = createSharedD1('auto-pause');
    const put = (table: string, row: Record<string, string | number>) =>
      db.prepare(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`).run(...Object.values(row));
    for (const [i, [account, vault]] of [[ann, vAnn], [bob, vBob], [cat, vCat]].entries()) put('user_vaults', { chain_id: 1, account, vault, block_number: 1, log_index: i });
    const loan = (id: number, row: Record<string, string | number>) =>
      put('loans', { chain_id: 1, loan_id: id, offer_id: id, principal: '1', collateral_amount: '1', start_block: 1, start_at: 1, updated_at: 1, asset_type: 0, collateral_asset_type: 0, ...row });
    const offer = (id: number, row: Record<string, string | number>) =>
      put('offers', { chain_id: 1, offer_id: id, offer_type: 0, asset_type: 0, collateral_asset_type: 0, amount: '1', interest_rate_bps: 1, collateral_amount: '1', duration_days: 1, first_seen_block: 1, first_seen_at: 1, updated_at: 1, ...row });
    // Ann lent to Bob, then sold the loan to Cat.
    loan(1, { lender: cat, borrower: bob, lender_current_owner: cat, borrower_current_owner: bob, lending_asset: T1, collateral_asset: T2 });
    for (const [wallet, role] of [[ann, 'lender'], [cat, 'lender'], [bob, 'borrower']]) put('loan_participants', { chain_id: 1, loan_id: 1, wallet, role, from_at: 1 });
    // An NFT's contract is no ERC-20 holding.
    offer(2, { creator: ann, lending_asset: T3, collateral_asset: T4, collateral_asset_type: 1 });
    offer(3, { creator: ann, creator_current_owner: cat, lending_asset: T5, collateral_asset: T5 });
    // A rental Ann offered and Bob took, paid in T10; an ERC-20 offer's prepay asset is unused.
    offer(4, { creator: ann, lending_asset: at(400), collateral_asset: ZERO, asset_type: 1, prepay_asset: T10 });
    loan(4, { lender: ann, borrower: bob, lending_asset: at(400), collateral_asset: ZERO, asset_type: 1, collateral_asset_type: 1 });
    offer(5, { creator: cat, lending_asset: T8, collateral_asset: T8, prepay_asset: T9 });
    put('auto_lend_slot', { chain_id: 1, owner: bob, lending_asset: T6, collateral_asset: T7, slot: 0, updated_at: 1 });
    put('lending_balance', { chain_id: 1, owner: cat, lending_asset: T8, balance: '1', open_room: '0', block_number: 1, log_index: 1, updated_at: 1 });
    // Basket legs: loan 1's, offer 3's (Ann posted it, Cat holds it), and one of
    // a loan that shares offer 3's number.
    for (const [holder_kind, holder_id, asset] of [['loan', 1, T11], ['offer', 3, T12], ['loan', 3, T13]] as const) {
      put('collateral_legs', { chain_id: 1, holder_kind, holder_id, leg_index: 0, asset, amount: '1', opening_cap_bps: 0, lender_cap_bps: 0, read_block: 1, updated_at: 1 });
    }
    // Another network's rows.
    put('lending_balance', { chain_id: 2, owner: ann, lending_asset: T9, balance: '1', open_room: '0', block_number: 1, log_index: 1, updated_at: 1 });
    return { d1: d1 as unknown as D1Database, put };
  }

  it('reads a vault for the assets its own account has rows in, a loan it has since sold among them', async () => {
    const { d1 } = book();
    const of = async (vault: Address) => (await bookAssets(d1, 1, vault)).sort();
    expect(await of(vAnn)).toEqual([T1, T2, T3, T5, T10, T11, T12]);
    expect(await of(vBob)).toEqual([T1, T2, T6, T7, T10, T11]);
    expect(await of(vCat)).toEqual([T1, T2, T5, T8, T11, T12]);
    expect(await of(at(999))).toEqual([]);
    expect((await bookAssets(d1, 1)).sort()).toEqual([T1, T2, T3, T5, T6, T7, T8, T10, T11, T12, T13]);
  });

  it('gives the vaults that moved from where the last run stopped, a page at a time', async () => {
    const { d1, put } = book();
    const activity = (block: number, actor: Address, i: number) => put('activity_events', { chain_id: 1, block_number: block, log_index: i, tx_hash: `0x${block}${i}`, kind: 'x', args_json: '{}', block_at: 1, actor });
    activity(5, bob, 0);
    activity(5, ann, 1);
    activity(5, cat, 2);
    activity(6, ann, 0);
    activity(9, bob, 0);
    const source = d1VaultSource(d1);
    expect(await source.movedVaults(1, 4, '', 9, 2)).toEqual([{ vault: vAnn, block: 5 }, { vault: vBob, block: 5 }]);
    // Ann and Bob are done for block 5; what they did later is still read.
    expect(await source.movedVaults(1, 4, vBob, 9, 10)).toEqual([{ vault: vCat, block: 5 }, { vault: vAnn, block: 6 }, { vault: vBob, block: 9 }]);
  });
});
