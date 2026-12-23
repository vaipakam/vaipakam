import { describe, expect, it } from 'vitest';
import { autoLendRanges } from '@vaipakam/lib/lendBookAnswer';
import { chainBook, compareActivityRow, compareAutoLend, compareLoans, compareOffers, statusMatches } from '../src/compare';
import { encodeAbiParameters, encodeEventTopics, type Abi } from 'viem';
import { VaultProtectionABI } from '@vaipakam/contracts/abis';
import { BORROWER, chainLoan, DIAMOND, EMITTERS, indexLoan, LENDER, POSITION_NFT, termsAcceptedLog, USDC, WETH } from './model';
import type { ChainLoan } from '../src/types';

const C = 84532;
const view = (l: ChainLoan, lenderHolder: string | null = LENDER, borrowerHolder: string | null = BORROWER) => ({ loan: l, lenderHolder, borrowerHolder });

describe('loans', () => {
  it('finds nothing when the index matches the chain', () => {
    const l = chainLoan(1);
    expect(compareLoans({ chainId: C, chainOpen: [view(l)], indexActive: [indexLoan(l)], indexById: new Map(), chainById: new Map(), chainListedNoRecord: [] })).toEqual([]);
  });

  it('reports a loan open on the chain that the index does not have', () => {
    const l = chainLoan(4);
    const f = compareLoans({ chainId: C, chainOpen: [view(l)], indexActive: [], indexById: new Map([[4, null]]), chainById: new Map(), chainListedNoRecord: [] });
    expect(f.map((x) => x.key)).toEqual([`loan:${C}:4:missing`]);
  });

  it('reports a wrong status, both ways', () => {
    const fallback = chainLoan(2, { status: 4 });
    const repaid = chainLoan(3, { status: 1 });
    const f = compareLoans({
      chainId: C,
      chainOpen: [view(fallback)],
      indexActive: [indexLoan(fallback), indexLoan(repaid)],
      indexById: new Map(),
      chainById: new Map([[3, repaid]]), chainListedNoRecord: [],
    });
    expect(f.map((x) => [x.key, x.text])).toEqual([
      [`loan:${C}:2:status`, 'loan 2: the chain says FallbackPending, the index says active'],
      [`loan:${C}:3:status`, 'loan 3: the chain says Repaid, the index says active'],
    ]);
  });

  it('reads an index liquidation as the chain Defaulted', () => {
    expect(statusMatches(2, 'liquidated')).toBe(true);
    expect(statusMatches(2, 'repaid')).toBe(false);
  });

  it('reports a wrong holder and a wrong principal', () => {
    const l = chainLoan(5);
    const f = compareLoans({
      chainId: C,
      chainOpen: [view(l, '0x9999999999999999999999999999999999999999')],
      indexActive: [indexLoan(l, { principal: '999' })],
      indexById: new Map(),
      chainById: new Map(), chainListedNoRecord: [],
    });
    expect(f.map((x) => x.key)).toEqual([`loan:${C}:5:principal`, `loan:${C}:5:lender-holder`]);
  });

  it('compares holders without regard to letter case', () => {
    const l = chainLoan(6);
    const f = compareLoans({ chainId: C, chainOpen: [view(l, LENDER.toUpperCase().replace('0X', '0x'))], indexActive: [indexLoan(l)], indexById: new Map(), chainById: new Map(), chainListedNoRecord: [] });
    expect(f).toEqual([]);
  });

  it('reports an index loan the chain has never had', () => {
    const ghost = indexLoan(chainLoan(9));
    const f = compareLoans({ chainId: C, chainOpen: [], indexActive: [ghost], indexById: new Map(), chainById: new Map([[9, null]]), chainListedNoRecord: [] });
    expect(f.map((x) => x.key)).toEqual([`loan:${C}:9:not-on-chain`]);
  });
});

describe('offers', () => {
  it('reports each side of a difference in the open sets', () => {
    expect(compareOffers(C, [1n, 2n], [2, 3]).map((f) => f.key)).toEqual([`offer:${C}:1:missing`, `offer:${C}:3:not-open`]);
    expect(compareOffers(C, [1n], [1])).toEqual([]);
  });
});

describe('Auto-lend capital', () => {
  const slot = { owner: LENDER, lendingAsset: USDC, collateralAsset: WETH, slot: 0, maxExposure: 500n, minRateBps: 400, maxDurationDays: 30, minFillAmount: 10n, livePrincipal: 100n, lendUntil: 0 };
  const funded = [{ owner: LENDER, lendingAsset: USDC, balance: 300n, activeSlots: 1 }];
  const pair = `${USDC}/${WETH}`.toLowerCase();

  it('matches a book built by the same rule', () => {
    const book = chainBook([slot], funded).get(pair)!;
    const ranges = autoLendRanges(book.slots, book.balances, 1_800_000_000).map((r) => ({ key: r.key, total: r.total }));
    const r = compareAutoLend(C, pair, book, { judgedAt: 1_800_000_000, autoLend: { state: 'shown', activeSlots: 1, ranges } });
    expect(r).toEqual({ findings: [], unchecked: null });
    expect(ranges.find((x) => x.key === 'd8-30')?.total).toBe('300');
  });

  it('reports a range whose capital differs', () => {
    const book = chainBook([slot], funded).get(pair)!;
    const r = compareAutoLend(C, pair, book, { judgedAt: 1_800_000_000, autoLend: { state: 'shown', activeSlots: 1, ranges: [{ key: 'd8-30', total: '250' }, { key: 'd1-7', total: '300' }] } });
    expect(r.findings.map((f) => f.key)).toEqual([`autolend:${C}:${pair}:d8-30`]);
  });

  it('reports capital only the index shows', () => {
    const r = compareAutoLend(C, pair, { slots: [], balances: new Map() }, { judgedAt: 1_800_000_000, autoLend: { state: 'shown', activeSlots: 1, ranges: [{ key: 'd8-30', total: '300' }] } });
    expect(r.findings.map((f) => f.text)).toEqual([`Auto-lend ${pair}, terms d8-30: capital on the chain 0, in the index 300`]);
  });

  it('leaves a book the index does not show unchecked, and says so', () => {
    const book = chainBook([slot], funded).get(pair)!;
    const r = compareAutoLend(C, pair, book, { judgedAt: 0, autoLend: { state: 'too-many' } });
    expect(r.findings).toEqual([]);
    expect(r.unchecked).toMatch(/too-many/);
  });
});

describe('sampled activity', () => {
  const { log, row } = termsAcceptedLog(90, 3, '0xaa');

  it('accepts a row that matches its receipt', () => {
    expect(compareActivityRow(C, row, log, EMITTERS)).toEqual({ ok: true });
  });

  it('reports a row whose transaction has no such event', () => {
    const v = compareActivityRow(C, row, null, EMITTERS);
    expect(v).toEqual({ finding: { key: `activity:${C}:0xaa:3`, kind: 'activity', text: 'activity row TermsAccepted at 0xaa#3: the transaction has no log at that index' } });
    expect('finding' in compareActivityRow(C, row, 'no-receipt', EMITTERS)).toBe(true);
  });

  it('reports a different event name, block or value', () => {
    expect(compareActivityRow(C, { ...row, kind: 'OfferCreated' }, log, EMITTERS)).toMatchObject({ finding: { text: expect.stringMatching(/the chain's log is TermsAccepted/) } });
    expect(compareActivityRow(C, { ...row, blockNumber: 91 }, log, EMITTERS)).toMatchObject({ finding: { text: expect.stringMatching(/block 90 on the chain/) } });
    expect(compareActivityRow(C, { ...row, args: { ...row.args, version: 3 } }, log, EMITTERS)).toMatchObject({ finding: { text: expect.stringMatching(/version differ/) } });
  });

  it('ignores a field the index adds for its own readers', () => {
    expect(compareActivityRow(C, { ...row, args: { ...row.args, creator: BORROWER } }, log, EMITTERS)).toEqual({ ok: true });
  });

  it("leaves a platform contract's log this build cannot decode unchecked, and says whose it is", () => {
    const odd = { ...log, topics: [`0x${'01'.repeat(32)}`] };
    expect(compareActivityRow(C, row, odd, EMITTERS)).toMatchObject({ unchecked: expect.stringMatching(/from the Diamond does not decode/) });
    expect(compareActivityRow(C, row, { ...odd, address: POSITION_NFT }, EMITTERS)).toMatchObject({ unchecked: expect.stringMatching(/from the position token does not decode/) });
  });

  it('reports the same event from any other contract, such as another Diamond', () => {
    const other = { ...log, address: '0x5555555555555555555555555555555555555555' };
    expect(compareActivityRow(C, row, other, EMITTERS)).toMatchObject({
      finding: { kind: 'activity', text: expect.stringMatching(/emitted by 0x5555.*, not by the Diamond, the position token or the account's recorded vault/) },
    });
  });

  it("accepts a vault event only from the account's recorded vault", () => {
    const vault = '0x6666666666666666666666666666666666666666';
    const abi = VaultProtectionABI as Abi;
    const topics = encodeEventTopics({ abi, eventName: 'AllowlistAddCancelled', args: { account: LENDER, destination: BORROWER } } as never) as string[];
    const data = encodeAbiParameters([{ type: 'address' }], [LENDER]);
    const vlog = { address: vault, topics, data, blockNumber: 90n, logIndex: 4 };
    const vrow = { blockNumber: 90, logIndex: 4, txHash: '0xbb', kind: 'AllowlistAddCancelled', args: { account: LENDER, destination: BORROWER, by: LENDER } };
    expect(compareActivityRow(C, vrow, vlog, { ...EMITTERS, accountVault: vault })).toEqual({ ok: true });
    expect(compareActivityRow(C, { ...vrow, args: { ...vrow.args, by: BORROWER } }, vlog, { ...EMITTERS, accountVault: vault })).toMatchObject({ finding: { text: expect.stringMatching(/by differ/) } });
    expect(compareActivityRow(C, vrow, vlog, EMITTERS)).toMatchObject({ finding: { text: expect.stringMatching(/emitted by 0x6666/) } });
    expect(compareActivityRow(C, vrow, vlog, { ...EMITTERS, accountVault: '0x7777777777777777777777777777777777777777' })).toMatchObject({ finding: { text: expect.stringMatching(/emitted by 0x6666/) } });
  });
});
