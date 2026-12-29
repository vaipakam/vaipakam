import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import '../../test/i18n';
import { OPEN, closed, unknownVerdict } from '../eligibility/types';
import { figured, textValue, type Receipt as ReceiptModel } from '../receipt/types';
import { summarize } from '../tx/outcome';
import { ActionList } from './ActionList';
import { FinishCard, verdictCopyKey } from './FinishCard';
import { Receipt, renderValue } from './Receipt';

const USDC = ('0x' + 'a'.repeat(40)) as `0x${string}`;
const UNKNOWN_ASSET = ('0x' + 'b'.repeat(40)) as `0x${string}`;
const describeAsset = (asset: `0x${string}`) => (asset === USDC ? { symbol: 'USDC', decimals: 6 } : null);

const receipt: ReceiptModel = {
  title: 'Repay in full',
  rows: [
    { label: 'You pay', value: { kind: 'amount', asset: USDC, amount: 1_500_000n }, binding: true },
    { label: 'Collateral released', value: { kind: 'amount', asset: UNKNOWN_ASSET, amount: 1n }, binding: true },
    { label: 'Late fee', value: { kind: 'unknown', why: 'the clock view could not be read' }, binding: true },
  ],
  consequences: ['Once paid, the loan closes and the collateral returns to your vault.'],
  prompts: 1,
  readAt: 1_000_000,
};

const html = (el: React.ReactElement) => renderToStaticMarkup(createElement(MemoryRouter, null, el));

describe('Receipt', () => {
  it('renders every row, marking an unknown as unknown and never as a figure', () => {
    const out = html(createElement(Receipt, { receipt, describeAsset, nowMs: 1_061_000 }));
    expect(out).toContain('1.5 USDC');
    expect(out).toContain('Unknown: asset 0xbbbb…bbbb not identified');
    expect(out).not.toMatch(/>1<\/dd>/);
    expect(out).toContain('Unknown: the clock view could not be read');
    expect(out).toContain('Wallet prompts: 1.');
    expect(out).toContain('Figures read 1 min ago.');
    expect(out).toContain('Once paid, the loan closes');
    expect((out.match(/data-binding="true"/g) ?? []).length).toBe(3);
  });
  it('marks money leaving the wallet and an unknown figure with their RB-ICONS icons, beside the words', () => {
    const moving: ReceiptModel = { ...receipt, rows: [{ ...receipt.rows[0], movesOut: true }, receipt.rows[1], receipt.rows[2]] };
    const out = html(createElement(Receipt, { receipt: moving, describeAsset, nowMs: 1_061_000 }));
    expect(out.match(/icon-money-out/g)?.length).toBe(1);
    expect(out).toMatch(/data-moves-out="true"><svg[^>]*icon-money-out[\s\S]*?<\/svg>You pay<\/dt>/);
    // Both unknowns (an unreadable asset and an unread late fee) carry the icon.
    expect(out.match(/icon-unknown/g)?.length).toBe(2);
  });

  it('renderValue states a time in UTC', () => {
    expect(renderValue({ kind: 'time', unixSeconds: 1_700_000_000 }, describeAsset, 'Unknown')).toEqual({ text: '2023-11-14 22:13 UTC', unknown: false, cut: false, full: null });
  });

  it('shows an amount short, marked approximate, with every digit on request', () => {
    const long = { kind: 'amount' as const, asset: USDC, amount: 1_000_939_726n };
    expect(renderValue(long, describeAsset, 'Unknown')).toEqual({ text: '≈ 1,000.9397 USDC', unknown: false, cut: true, full: '1000.939726 USDC' });
    expect(renderValue(long, describeAsset, 'Unknown', true).text).toBe('1000.939726 USDC');
    const out = html(createElement(Receipt, { receipt: { ...receipt, rows: [{ label: 'Interest', value: long, binding: false }] }, describeAsset, nowMs: 1_061_000 }));
    expect(out).toContain('title="1000.939726 USDC"');
    expect(out).toContain('Show exact figures');
    // A receipt whose figures are all exact offers no toggle.
    expect(html(createElement(Receipt, { receipt, describeAsset, nowMs: 1_061_000 }))).not.toContain('Show exact figures');
  });

  it('switches a figure written inside a sentence with the amount rows, rows and "You can lose" lines alike', () => {
    const share = figured((x) => `2% of interest, ${x ? '0.123456789 VPFI' : '≈ 0.1234 VPFI'}`);
    expect(share).toEqual({ text: '2% of interest, ≈ 0.1234 VPFI', exact: '2% of interest, 0.123456789 VPFI' });
    // Nothing shortened: a plain string, no toggle.
    expect(figured(() => 'Never')).toBe('Never');
    const value = textValue(share);
    expect(renderValue(value, describeAsset, 'Unknown')).toEqual({ text: '2% of interest, ≈ 0.1234 VPFI', unknown: false, cut: true, full: '2% of interest, 0.123456789 VPFI' });
    expect(renderValue(value, describeAsset, 'Unknown', true).text).toBe('2% of interest, 0.123456789 VPFI');
    // Only a "You can lose" line is shortened: the toggle is still offered.
    const out = html(
      createElement(Receipt, {
        receipt: { ...receipt, rows: [], consequences: [figured((x) => `Tariff ${x ? '1.234567 VPFI' : '≈ 1.2345 VPFI'}`)] },
        describeAsset,
        nowMs: 1_061_000,
      }),
    );
    expect(out).toContain('Tariff ≈ 1.2345 VPFI');
    expect(out).toContain('title="Tariff 1.234567 VPFI"');
    expect(out).toContain('Show exact figures');
  });
});

describe('FinishCard', () => {
  it('states a partial outcome as partial, one leg per effect with its reason', () => {
    const outcome = summarize(
      [
        { status: 'done', label: 'Repay' },
        { status: 'unknown', label: 'Collateral returned', reason: 'the vault balance could not be read' },
      ],
      1,
    );
    const out = html(createElement(FinishCard, { card: { receipt, outcome, next: { label: 'See the position', to: '/positions/1' } }, describeAsset, nowMs: 1_000_000 }));
    expect(out).toContain('Partly done: some parts are confirmed on the chain; the rest could not be read back');
    expect(out).not.toContain('did not land');
    expect(out).toContain('Repay</span>: done');
    expect(out).toContain('Collateral returned</span>: the vault balance could not be read');
    expect(out).toContain('href="/positions/1"');
    expect(out).toContain('Repay in full');
  });
});

describe('FinishCard verdict sentence', () => {
  it('says "did not land" only of legs whose failure was read', () => {
    const done = { status: 'done', label: 'A' } as const;
    const failed = { status: 'not-done', label: 'B', reason: 'reverted', proof: 'reverted' } as const;
    const unread = { status: 'unknown', label: 'C', reason: 'not read back' } as const;
    expect(verdictCopyKey(summarize([done, failed], 1))).toBe('finish.partialFailed');
    expect(verdictCopyKey(summarize([done, unread], 1))).toBe('finish.partialUnknown');
    expect(verdictCopyKey(summarize([done, failed, unread], 1))).toBe('finish.partialMixed');
    expect(verdictCopyKey(summarize([done], 1))).toBe('finish.done');
    expect(verdictCopyKey(summarize([failed, unread], 1))).toBe('finish.unknown');
    expect(verdictCopyKey(summarize([failed], 1))).toBe('finish.notDone');
    // Only a transaction that failed leaves the chain unchanged.
    expect(verdictCopyKey(summarize([{ ...failed, proof: 'stated' }], 1))).toBe('finish.notDonePart');
    expect(verdictCopyKey(summarize([failed, { ...failed, proof: 'read-back' }], 1))).toBe('finish.notDoneLeft');
  });
});

describe('ActionList', () => {
  it('withholds a control under an unknown verdict and disables one under a closed verdict with its refusals', () => {
    const out = html(
      createElement(ActionList, {
        actions: [
          { id: 'repay', label: 'Repay', verdict: OPEN, to: '/repay', primary: true },
          { id: 'extend', label: 'Extend', verdict: unknownVerdict('not read'), onStart: () => {} },
          {
            id: 'sell',
            label: 'Sell',
            verdict: closed(
              [{ code: 'SaleListingActive', reason: 'A sale is already listed.', reopensAt: 1_700_000_000, remedy: { label: 'See the listing', to: '/offers/3' } }],
              null,
              1,
              'own',
            ),
            onStart: () => {},
          },
        ],
      }),
    );
    expect(out).toContain('href="/repay"');
    expect(out).toContain('Extend: not offered until its inputs are read');
    expect(out).toContain('data-code="NotRead">not read');
    expect(out).not.toMatch(/<button[^>]*>Extend<\/button>/);
    expect(out).toMatch(/<button[^>]*disabled[^>]*>Sell<\/button>/);
    expect(out).toContain('A sale is already listed.');
    expect(out).toContain('May reopen at 2023-11-14 22:13 UTC.');
    expect(out).toContain('href="/offers/3"');
  });
});
