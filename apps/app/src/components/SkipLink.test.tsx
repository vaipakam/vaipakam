// @vitest-environment jsdom
/**
 * The skip link moves focus to the main landmark without touching the URL, so
 * the chain-only copy's fragment route survives (Codex #4630 r13).
 */
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import { copy } from '../content/copy';
import { SkipLink } from './SkipLink';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  window.location.hash = '';
});

it('focuses the main landmark and leaves the route fragment as it was', () => {
  window.location.hash = '#/offers';
  const host = document.createElement('div');
  document.body.appendChild(host);
  const main = createRef<HTMLElement>();
  root = createRoot(host);
  act(() =>
    root!.render(
      <>
        <SkipLink target={main} label={copy.chrome.skipToContent} />
        <main id="main-content" tabIndex={-1} ref={main} />
      </>,
    ),
  );
  const link = host.querySelector('a.skip-link') as HTMLAnchorElement;
  expect(link.getAttribute('href')).toBe('#main-content');
  const click = new MouseEvent('click', { bubbles: true, cancelable: true });
  act(() => {
    link.dispatchEvent(click);
  });
  // The browser's own fragment navigation is what would replace the route.
  expect(click.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(main.current);
  expect(window.location.hash).toBe('#/offers');
});
