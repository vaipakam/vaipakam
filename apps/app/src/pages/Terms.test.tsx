// @vitest-environment jsdom
/**
 * #4431 ruling C (Security notes on #4639) — the copy's Terms page shows
 * every word of the carried file, in order, so a change to the reader of
 * the text cannot drop a line unnoticed; and it shows the version and
 * fingerprint the chain records beside the carried fingerprint.
 */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';

const CHAIN_NAME = vi.hoisted(() => ['Base', 'Sepolia'].join(' '));
const chainRecord = vi.hoisted(() => ({ value: [1, '0x'] as readonly [number, string], fail: false }));

vi.mock('wagmi', () => ({
  usePublicClient: () => ({
    readContract: async () => {
      if (chainRecord.fail) throw new Error('unreachable');
      return chainRecord.value;
    },
  }),
}));
vi.mock('../chain/useActiveChain', () => ({
  useActiveChain: () => ({
    readChain: { chainId: 84532, name: CHAIN_NAME, diamondAddress: `0x${'02'.repeat(20)}` },
  }),
}));

import { copy } from '../content/copy';
import { BUNDLED_TERMS } from '../chainOnly/copyTerms';
import { Terms } from './Terms';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let cleanup: (() => Promise<void>) | null = null;
afterEach(async () => {
  await cleanup?.();
  cleanup = null;
  chainRecord.fail = false;
});

async function render(path: string): Promise<HTMLElement> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/terms" element={<Terms />} />
            <Route path="/terms/:version" element={<Terms />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  cleanup = async () => {
    await act(async () => root.unmount());
    host.remove();
  };
  return host;
}

/** The file's words with the formatting marks removed (headings, bullets, bold, italic, code). */
function fileWords(markdown: string): string[] {
  return markdown
    .split('\n')
    .map((line) => line.replace(/^\s*#{1,3}\s+/, '').replace(/^\s*[-*]\s+/, ''))
    .join(' ')
    .replace(/\*\*|\*|`/g, '')
    .split(/\s+/)
    .filter(Boolean);
}

/** The page's words, block by block. */
function pageWords(host: HTMLElement): string[] {
  const blocks = host.querySelectorAll('.terms-text h2, .terms-text h3, .terms-text p, .terms-text li');
  return [...blocks]
    .map((b) => b.textContent ?? '')
    .join(' ')
    .split(/\s+/)
    .filter(Boolean);
}

describe('the copy’s Terms page (#4431)', () => {
  it('carries at least one version', () => {
    expect(BUNDLED_TERMS.length).toBeGreaterThan(0);
  });

  it.each(BUNDLED_TERMS.map((t) => [t.version, t] as const))('shows every word of version %i, in order', async (_v, terms) => {
    chainRecord.value = [terms.version, terms.hash];
    const host = await render(`/terms/v${terms.version}`);
    expect(pageWords(host)).toEqual(fileWords(terms.text));
  });

  it('shows the chain’s version and fingerprint beside the carried one, and says they match', async () => {
    const terms = BUNDLED_TERMS[BUNDLED_TERMS.length - 1];
    chainRecord.value = [terms.version, terms.hash];
    const host = await render('/terms');
    expect(host.querySelector('[data-testid="copy-terms-hash"]')?.textContent).toBe(terms.hash);
    expect(host.querySelector('[data-testid="copy-terms-chain-hash"]')?.textContent).toBe(terms.hash);
    expect(host.textContent).toContain(copy.copyTerms.chainRecord(CHAIN_NAME));
    expect(host.querySelector('[data-testid="copy-terms-chain"]')?.textContent).toBe(copy.copyTerms.chainMatches);
  });

  it('says so when the chain records another fingerprint for this version', async () => {
    const terms = BUNDLED_TERMS[BUNDLED_TERMS.length - 1];
    chainRecord.value = [terms.version, `0x${'ee'.repeat(32)}`];
    const host = await render('/terms');
    expect(host.querySelector('[data-testid="copy-terms-chain"]')?.textContent).toBe(copy.copyTerms.chainDiffers);
  });

  it('says so when the chain records another version', async () => {
    const terms = BUNDLED_TERMS[BUNDLED_TERMS.length - 1];
    chainRecord.value = [terms.version + 1, `0x${'ee'.repeat(32)}`];
    const host = await render('/terms');
    expect(host.querySelector('[data-testid="copy-terms-chain"]')?.textContent).toBe(
      copy.copyTerms.chainOtherVersion(String(terms.version + 1), String(terms.version)),
    );
    // The carried row names its version as the one shown, never as the one in
    // force: only the chain's record says what is in force (Codex #4639 r12).
    const carriedTerms = [...host.querySelectorAll('[data-testid="copy-terms"] dt')].map((dt) => dt.textContent);
    expect(carriedTerms).toContain(copy.copyTerms.versionShown);
    expect(carriedTerms).not.toContain(copy.legalGate.currentVersion);
  });

  it('says when the chain’s record cannot be read', async () => {
    chainRecord.fail = true;
    const host = await render('/terms');
    expect(host.querySelector('[data-testid="copy-terms-chain"]')?.textContent).toBe(copy.copyTerms.chainRecordUnread);
  });
});
