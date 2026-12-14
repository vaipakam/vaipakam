// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '../../test/i18n';
import { ModeProvider } from '../../app/ModeContext';
import { HelpProvider } from './HelpContext';
import { HelpPanel } from './HelpPanel';
import { TopicHeading } from './TopicHeading';

vi.mock('./guideTopics', () => ({
  topicAnchor: (topic: string, mode: string) => {
    if (topic === 'vault') return mode === 'advanced' ? null : 'dashboard.your-vault';
    throw new Error(`guide topic "${topic}" is not in guideTopics.json`);
  },
  guideTopics: () => ({ vault: { basic: 'dashboard.your-vault', advanced: null } }),
}));

vi.mock('./guideSection', () => ({
  loadTopicSection: vi.fn(async () => ({
    locale: 'en',
    section: { heading: 'Your Vaipakam Vault', summary: 'Your vault holds your own assets.', markdown: '<a id="dashboard.your-vault"></a>\n\n### Your Vaipakam Vault\n\nIt is a small contract only you control.\n' },
  })),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function tree() {
  return createElement(
    ModeProvider,
    null,
    createElement(HelpProvider, null, createElement(TopicHeading, { topic: 'vault', children: 'Your vault' }), createElement(HelpPanel)),
  );
}

describe('#4518 TopicHeading', () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    localStorage.clear();
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });
  afterEach(() => {
    act(() => root.unmount());
    host.remove();
  });

  it('names the guide button after the heading and gives it a dialog popup', () => {
    const html = renderToStaticMarkup(tree());
    expect(html).toContain('aria-label="About Your vault"');
    expect(html).toContain('aria-haspopup="dialog"');
    expect(html).toContain('icon-guide');
  });

  it('opens the summary first, the section on request, then links the whole guide', async () => {
    await act(async () => root.render(tree()));
    const button = host.querySelector<HTMLButtonElement>('button[aria-label="About Your vault"]')!;
    await act(async () => button.click());
    const dialog = host.querySelector('[role="dialog"]')!;
    // The guide sheet is its own chunk: it shows the heading while it loads.
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(dialog.textContent).toContain('Your vault holds your own assets.');
    });
    expect(dialog.querySelector('[data-testid="guide-section"]')).toBeNull();
    // The loaded body replaced the fallback head: focus stays in the dialog.
    expect(dialog.contains(document.activeElement)).toBe(true);
    const read = [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Read the guide')!;
    await act(async () => read.click());
    expect(dialog.querySelector('[data-testid="guide-section"]')?.textContent).toContain('only you control');
    const last = [...dialog.querySelectorAll('a')].pop()!;
    expect(last.getAttribute('href')).toBe('https://vaipakam.com/help/basic#dashboard.your-vault');
    expect(last.textContent).toBe('Open the whole guide');
  });

  it('shows no icon where the reader mode has no section', () => {
    localStorage.setItem('app.mode', 'advanced');
    const html = renderToStaticMarkup(tree());
    expect(html).toContain('Your vault');
    expect(html).not.toContain('About Your vault');
  });
});
