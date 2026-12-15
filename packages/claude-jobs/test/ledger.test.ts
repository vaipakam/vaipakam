import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BudgetExceededError, SpendLedger, readSpendLog, spendSummaryMarkdown } from '../src/ledger.ts';
import { costOf, estimateInputTokens, profileFor, worstCaseCost } from '../src/pricing.ts';
import { jobOptionsFromArgs } from '../src/cli.ts';

const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cj-')), 'spend.jsonl');

describe('pricing', () => {
  it('bounds a prompt by its UTF-8 bytes, not its characters', () => {
    // Tamil: one character is three UTF-8 bytes and can be more than one token.
    const tamil = 'தமிழ்'.repeat(100);
    expect(estimateInputTokens(tamil)).toBe(Buffer.byteLength(tamil, 'utf8') + 64);
    expect(estimateInputTokens(tamil)).toBeGreaterThan(tamil.length);
  });

  it('prices a request and halves it in a batch', () => {
    const u = { input_tokens: 1_000_000, output_tokens: 100_000 };
    expect(costOf('claude-sonnet-5-5', u, false)).toBeCloseTo(3);
    expect(costOf('claude-sonnet-5-5', u, true)).toBeCloseTo(1.5);
  });
  it('uses the long-prompt rate past its size', () => {
    expect(costOf('claude-haiku-5-5', { input_tokens: 200_000, output_tokens: 0 }, false)).toBeCloseTo(0.1);
    expect(costOf('claude-haiku-5-5', { input_tokens: 100_000, output_tokens: 0 }, false)).toBeCloseTo(0.01);
  });
  it('counts cache tokens as input', () => {
    expect(
      costOf('claude-sonnet-5-5', { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1_000_000 }, false),
    ).toBeCloseTo(2);
  });
  it('refuses an unpriced model', () => {
    expect(() => profileFor('claude-unknown')).toThrow(/No price recorded/);
  });
});

describe('SpendLedger', () => {
  it('refuses a reservation past the cap and sends nothing', () => {
    const l = new SpendLedger({ capUsd: 1, job: 't' });
    l.reserve(0.6);
    expect(() => l.reserve(0.5)).toThrow(BudgetExceededError);
  });

  it('replaces a reservation by the real cost and logs it', () => {
    const file = tmp();
    const l = new SpendLedger({ capUsd: 1, job: 't', logFile: file });
    const r = l.reserve(worstCaseCost('claude-sonnet-5-5', 1000, 32000, false));
    l.settle(r, { id: 'a', model: 'claude-sonnet-5-5', batch: false, usage: { input_tokens: 1000, output_tokens: 500 } });
    expect(l.spentUsd()).toBeCloseTo(0.007);
    expect(l.remainingUsd()).toBeCloseTo(0.993);
    const lines = readSpendLog(file);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ job: 't', id: 'a', input_tokens: 1000, output_tokens: 500 });
    // settling twice does not release twice
    l.release(r);
    expect(l.remainingUsd()).toBeCloseTo(0.993);
  });

  it('shares one cap across processes through the log', () => {
    const file = tmp();
    const first = new SpendLedger({ capUsd: 0.01, job: 'a', logFile: file });
    first.settle(first.reserve(0.005), {
      id: 'x', model: 'claude-sonnet-5-5', batch: false, usage: { input_tokens: 1000, output_tokens: 500 },
    });
    const second = new SpendLedger({ capUsd: 0.01, job: 'b', logFile: file });
    expect(second.spentUsd()).toBeCloseTo(0.007);
    expect(() => second.reserve(0.004)).toThrow(BudgetExceededError);
  });

  it('summarises a log by job with the total and the cap', () => {
    const md = spendSummaryMarkdown(
      [
        { time: '', job: 'translate', id: 'a', model: 'm', batch: true, input_tokens: 10, output_tokens: 5, usd: 0.5 },
        { time: '', job: 'translate', id: 'b', model: 'm', batch: true, input_tokens: 10, output_tokens: 5, usd: 0.25 },
      ],
      5,
    );
    expect(md).toContain('| translate | m (batch) | 2 | 20 | 10 | $0.7500 |');
    expect(md).toContain('Total spent this run: $0.7500 of a $5.00 cap.');
  });
});

describe('jobOptionsFromArgs', () => {
  it('reads the shared flags', () => {
    const o = jobOptionsFromArgs(
      ['--model', 'claude-haiku-5-5', '--batch', '--budget-usd', '2.5', '--spend-log', 'x.jsonl'],
      { model: 'claude-sonnet-5-5' },
      {},
      '/w',
    );
    expect(o).toEqual({ model: 'claude-haiku-5-5', effort: 'low', batch: true, capUsd: 2.5, logFile: '/w/x.jsonl' });
  });
  it('falls back to the environment and the default cap', () => {
    expect(jobOptionsFromArgs([], { model: 'claude-sonnet-5-5' }, { CLAUDE_JOBS_BUDGET_USD: '3' }).capUsd).toBe(3);
    expect(jobOptionsFromArgs([], { model: 'claude-sonnet-5-5' }, {}).capUsd).toBe(5);
  });
  it('refuses a bad cap, effort or model', () => {
    expect(() => jobOptionsFromArgs(['--budget-usd', '0'], { model: 'claude-sonnet-5-5' }, {})).toThrow();
    expect(() => jobOptionsFromArgs(['--effort', 'max'], { model: 'claude-sonnet-5-5' }, {})).toThrow();
    expect(() => jobOptionsFromArgs(['--model', 'nope'], { model: 'claude-sonnet-5-5' }, {})).toThrow();
  });
});

import { loadWordingCheck, loadWordingRules, wordingPromptLines } from '../src/wording.ts';

describe('wording', () => {
  it('reads the wording rules and turns them into prompt lines', () => {
    const rules = loadWordingRules();
    expect(rules.length).toBeGreaterThan(5);
    expect(wordingPromptLines(rules)).toContain('Write instead: your own vault.');
  });
  it('runs the wording check itself, by the file the text would become', async () => {
    const check = await loadWordingCheck();
    const ids = (rel: string, text: string) => check(rel, text).map((h) => h.rule);
    // A site page: the site rules apply.
    expect(ids('apps/www/src/content/x.en.md', 'Funds sit in escrow.\n')).toContain('site-escrow');
    // The same sentence in a release note: those rules are the site's only.
    expect(ids('docs/ReleaseNotes/ReleaseNotes-2026-01-01.md', 'Funds sit in escrow.\n')).not.toContain('site-escrow');
    expect(ids('apps/www/src/content/x.en.md', 'The instant market fills a borrowing.\n')).toEqual([]);
  });
});
