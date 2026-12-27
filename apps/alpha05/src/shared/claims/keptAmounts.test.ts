import { encodeAbiParameters, encodeEventTopics, getAddress, type Abi, type Log } from 'viem';
import { describe, expect, it } from 'vitest';
import { OfferCancelFacetABI, VaultOutflowFacetABI } from '@vaipakam/contracts/abis';
import { OPEN } from '../eligibility/types';
import type { IndexerClient } from '../reads/world/indexerClient';
import { collectedFrom, discoverKeptLines, keptLineId, keptLines, keptPollMs, keptRowShown, keptVerdict, type KeptLine, type KeptRow } from './keptAmounts';
import { keptKey } from './KeptCollect';
import { callable, keptBlockers, keptCall, keptChanged, keptReceipt, measureKept, type KeptReview } from './keptReview';

type Hex = `0x${string}`;
const DIAMOND = '0x00000000000000000000000000000000000000d1' as Hex;
const ME = '0x00000000000000000000000000000000000000aa' as Hex;
const OTHER = '0x00000000000000000000000000000000000000bb' as Hex;
const WETH = getAddress('0x00000000000000000000000000000000000000e1');
const VAULT = '0x00000000000000000000000000000000000000c1' as Hex;

const copy = { text: (k: string) => k, format: (k: string, v?: Record<string, string>) => `${k}${v ? JSON.stringify(v) : ''}` } as never;
const words = { what: (_l: KeptLine, v: bigint) => `${v}` };

const line = (over: Partial<KeptLine> = {}): KeptLine => ({ positionToken: 9n, offerId: 4n, kind: 0, asset: WETH, tokenId: 0n, heldSince: 1_700_000_000, ...over });
const row = (over: Partial<KeptRow> = {}): KeptRow => ({ line: line(), amount: 500n, holder: ME, ...over });
const code = (v: ReturnType<typeof keptVerdict>) => (v.state === 'open' ? 'open' : v.state === 'unknown' ? 'unknown' : v.refusals[0]!.code);

const wire = (over: Record<string, unknown> = {}) => ({ positionTokenId: '9', offerId: '4', assetKind: 0, asset: WETH.toLowerCase(), tokenId: '0', amount: '500', heldSince: 1_700_000_000, ...over });
const answer = (over: Record<string, unknown> = {}) => ({ chainId: 84532, address: ME.toLowerCase(), kept: [wire()], truncated: false, nextBefore: null, ...over });
/** An index that answers the pages in turn, recording what it was asked. */
function indexer(pages: (Record<string, unknown> | ((path: string) => Record<string, unknown>))[]): { client: IndexerClient; asked: string[] } {
  const asked: string[] = [];
  const client = {
    getJson: async (path: string) => {
      asked.push(path);
      const p = pages[Math.min(asked.length, pages.length) - 1]!;
      return typeof p === 'function' ? p(path) : p;
    },
  } as unknown as IndexerClient;
  return { client, asked };
}

describe('the index’s list of kept offer amounts', () => {
  it('asks for the holder on its chain and reads each line', async () => {
    const { client, asked } = indexer([answer()]);
    expect(await discoverKeptLines(client, 84532, ME)).toEqual({ lines: [line()], complete: true, next: null });
    expect(asked).toEqual([`/offers/kept-amounts/${ME}?chainId=84532`]);
  });

  it('follows the cursor unchanged, and merges a line that two pages show', async () => {
    const { client, asked } = indexer([answer({ truncated: true, nextBefore: '120:3' }), answer({ kept: [wire(), wire({ positionTokenId: '8' })] })]);
    const r = await discoverKeptLines(client, 84532, ME);
    expect(r.lines.map(keptLineId)).toEqual([keptLineId(line()), keptLineId(line({ positionToken: 8n }))]);
    expect(r.complete).toBe(true);
    expect(new URLSearchParams(asked[1]!.split('?')[1]).get('before')).toBe('120:3');
  });

  it('says there may be more when the list is cut short, repeats its cursor or runs past ten pages', async () => {
    expect((await discoverKeptLines(indexer([answer({ truncated: true })]).client, 84532, ME)).complete).toBe(false);
    expect((await discoverKeptLines(indexer([answer({ nextBefore: '1:1' })]).client, 84532, ME)).complete).toBe(false);
    let n = 0;
    const endless = indexer([() => answer({ truncated: true, nextBefore: `${++n}:0` })]);
    expect((await discoverKeptLines(endless.client, 84532, ME)).complete).toBe(false);
    expect(endless.asked).toHaveLength(10);
  });

  it('gives the place to go on from after ten pages, so an old amount stays reachable', async () => {
    let n = 0;
    const page = () => {
      n += 1;
      return n < 12 ? answer({ kept: [wire({ positionTokenId: String(100 + n) })], truncated: true, nextBefore: `${1000 - n}:0` }) : answer({ kept: [wire({ positionTokenId: '1' }), wire({ positionTokenId: '101' })] });
    };
    const index = indexer(Array.from({ length: 12 }, () => page));
    const first = await discoverKeptLines(index.client, 84532, ME);
    expect(first).toMatchObject({ complete: false, next: '990:0' });
    const second = await discoverKeptLines(index.client, 84532, ME, first.next);
    expect(new URLSearchParams(index.asked[10]!.split('?')[1]).get('before')).toBe('990:0');
    expect(second).toMatchObject({ complete: true, next: null });
    const all = keptLines([first, second]);
    expect(all).toHaveLength(12);
    expect(all.at(-1)!.positionToken).toBe(1n);
  });

  it('refuses the whole answer when it is another’s, or a line cannot be read', async () => {
    const refused = [
      answer({ chainId: 97 }),
      answer({ address: OTHER }),
      answer({ kept: undefined }),
      answer({ truncated: undefined }),
      answer({ kept: [wire(), wire({ asset: 'x' })] }),
      answer({ kept: [wire({ assetKind: 7 })] }),
      answer({ kept: [wire({ positionTokenId: '-1' })] }),
      answer({ kept: [wire({ tokenId: null })] }),
    ];
    for (const a of refused) await expect(discoverKeptLines(indexer([a]).client, 84532, ME)).rejects.toMatchObject({ why: 'shape' });
  });

  it('keeps a line whose kind is not known, and one with no date', async () => {
    const r = await discoverKeptLines(indexer([answer({ kept: [wire({ assetKind: null, heldSince: null })] })]).client, 84532, ME);
    expect(r.lines).toEqual([line({ kind: null, heldSince: null })]);
  });
});

describe('collecting a kept amount', () => {
  it('lists what the account’s token has, and a row that could not be read, never an empty one', () => {
    expect(keptRowShown(row(), ME)).toBe(true);
    expect(keptRowShown(row({ amount: null }), ME)).toBe(true);
    expect(keptRowShown(row({ holder: null }), ME)).toBe(true);
    expect(keptRowShown(row({ amount: 0n }), ME)).toBe(false);
    expect(keptRowShown(row({ holder: OTHER }), ME)).toBe(false);
  });

  it('checks the pause, the holder, the manager, the screen, then the amount', () => {
    const v = (r: KeptRow, paused: boolean | null = false, acting: 'self' | 'manager' | 'other' | 'unread' = 'self', frozen?: 'flagged' | 'outage') => code(keptVerdict(r, ME, paused, acting, copy, 1, frozen));
    expect(v(row())).toBe('open');
    expect(v(row(), false, 'manager')).toBe('open');
    expect(v(row(), true, 'other', 'flagged')).toBe('EnforcedPause');
    expect(v(row({ holder: OTHER }), false, 'other', 'flagged')).toBe('NotNFTOwner');
    expect(v(row(), false, 'other', 'flagged')).toBe('NotAccountManager');
    expect(v(row({ amount: 0n }), false, 'self', 'flagged')).toBe('SanctionedAddress');
    expect(v(row({ amount: 0n }))).toBe('NothingHeldForOfferToken');
    // A screen that cannot be read is left to the dry run.
    expect(v(row(), false, 'self', 'outage')).toBe('open');
    for (const unread of [v(row(), null), v(row({ holder: null })), v(row({ amount: null })), v(row(), false, 'unread')]) expect(unread).toBe('unknown');
  });

  it('offers nothing while the kind of the asset is not known', () => {
    const r = row({ line: line({ kind: null }) });
    expect(code(keptVerdict(r, ME, false, 'self', copy, 1))).toBe('unknown');
    expect(callable(r.line)).toBeNull();
  });

  it('sends the line as the protocol takes it', () => {
    expect(keptCall({ ...line({ kind: 2, tokenId: 6n }), kind: 2 }).args).toEqual([9n, 2, WETH, 6n]);
  });

  it('keeps each account’s collection under its own key', () => {
    expect(keptKey(line(), null)).toBe(`claim.keptAmount.9-${WETH.toLowerCase()}-0`);
    expect(keptKey(line(), OTHER)).toBe(`claim.keptAmount.${OTHER}-9-${WETH.toLowerCase()}-0`);
  });
});

function review(over: Partial<KeptReview> = {}): KeptReview {
  return { identity: 'i', line: line(), account: ME, managed: null, manager: ME, row: row(), paused: false, protection: { enabled: false, delaySeconds: 0 } as never, frozen: 'clear' as never, dryRun: null, verdict: { ...OPEN, readAt: 1, rail: 'own' }, readAt: 1, ...over };
}

function event(abi: Abi, name: string, args: Record<string, unknown>): Log {
  const ev = abi.find((e) => e.type === 'event' && e.name === name) as unknown as { inputs: { name: string; type: string; indexed?: boolean }[] };
  const plain = ev.inputs.filter((i) => !i.indexed);
  return {
    address: DIAMOND,
    topics: encodeEventTopics({ abi, eventName: name, args } as never),
    data: encodeAbiParameters(plain, plain.map((i) => args[i.name]) as never),
  } as unknown as Log;
}
const collected = (over: Record<string, unknown> = {}) => event(OfferCancelFacetABI as Abi, 'OfferRefundCollected', { positionToken: 9n, holder: ME, asset: WETH, tokenId: 0n, amount: 500n, ...over });
const moved = (delivered: bigint, class_ = 20, ref = 0n): Log => {
  const abi = VaultOutflowFacetABI as Abi;
  const ev = abi.find((e) => e.type === 'event' && e.name === 'VaultOutflow') as unknown as { inputs: { name: string; type: string }[] };
  const args: Record<string, unknown> = { class_, ref, asset: WETH, tokenId: 0n, delivered, amount: 500n, vault: VAULT, to: VAULT };
  for (const i of ev.inputs) if (!(i.name in args)) args[i.name] = i.type === 'address' ? ME : i.type === 'bool' ? false : i.type.startsWith('bytes') ? `0x${'00'.repeat(Number(i.type.slice(5)) || 0)}` : /^uint(8|16|32)$/.test(i.type) ? 0 : 0n;
  return event(abi, 'VaultOutflow', args);
};

describe('what the transaction collected', () => {
  it('is what arrived in the holder’s vault, by the protocol’s own record', () => {
    expect(collectedFrom([collected(), moved(500n)], DIAMOND, line(), ME)).toEqual({ amount: 500n });
    expect(measureKept(review(), [collected(), moved(500n)], DIAMOND, words, copy).map((l) => l.status)).toEqual(['done']);
    // A token that charges on a transfer: less arrived, and it is said.
    expect(measureKept(review(), [collected(), moved(490n)], DIAMOND, words, copy)[0]!.status).toBe('unknown');
  });

  it('is not done when the record names another token, holder or asset, or none', () => {
    for (const logs of [[], [moved(500n)], [collected({ positionToken: 8n }), moved(500n)], [collected({ holder: OTHER }), moved(500n)], [collected({ tokenId: 1n }), moved(500n)]])
      expect(measureKept(review(), logs, DIAMOND, words, copy)[0]!.status).toBe('not-done');
  });

  it('never states an amount the record does not give', () => {
    expect(collectedFrom([collected(), moved(500n, 19), moved(500n, 20, 4n)], DIAMOND, line(), ME)).toEqual({ amount: null });
  });
});

describe('the review of a collection', () => {
  it('states the amount, the token’s address, where it is and where it lands', () => {
    const r = keptReceipt(review(), words, copy);
    expect(r.rows.map((x) => x.label)).toEqual(['kept.rowWhat', 'kept.rowToken', 'kept.rowFrom', 'takeBack.rowTo']);
    expect(r.rows[0]!.value).toEqual({ kind: 'amount', asset: WETH, amount: 500n });
    expect(r.rows[1]!.value).toEqual({ kind: 'text', text: WETH });
    expect(r.consequences).toContain('loanClaim.pauseHolds');
    const nft = keptReceipt(review({ line: line({ kind: 1, tokenId: 6n }), row: row({ amount: 1n, line: line({ kind: 1, tokenId: 6n }) }) }), words, copy);
    expect(nft.rows[0]!.value).toEqual({ kind: 'text', text: '1' });
    expect(keptReceipt(review({ row: row({ amount: null }) }), words, copy).rows[0]!.value.kind).toBe('unknown');
  });

  it('is reopened by any change in what it states', () => {
    expect(keptChanged(review(), review(), copy)).toBeNull();
    expect(keptChanged(review(), review({ row: row({ amount: 400n }) }), copy)).toBe('kept.changed');
    expect(keptChanged(review(), review({ row: row({ holder: OTHER }) }), copy)).toBe('kept.changed');
    expect(keptChanged(review(), review({ manager: OTHER }), copy)).toBe('repay.changedHolders');
    expect(keptChanged(review(), review({ paused: true }), copy)).toBe('repay.changedHolders');
  });

  it('is held back by the dry run', () => {
    expect(keptBlockers(review(), copy)).toEqual([]);
    expect(keptBlockers(review({ dryRun: 'unread' }), copy)).toEqual(['kept.dryRunUnread']);
    expect(keptBlockers(review({ dryRun: { code: 'X', reason: 'why', reopensAt: null, remedy: null } }), copy)).toEqual(['repay.dryRunRefused{"reason":"why"}']);
  });
});

describe('how often the list is asked for again', () => {
  it('never stops, and slows with each run a re-read repeats', () => {
    expect(keptPollMs(0)).toBe(60_000);
    expect(keptPollMs(1)).toBe(60_000);
    expect(keptPollMs(4)).toBe(240_000);
  });
});
