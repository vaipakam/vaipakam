/**
 * #4431 — the chain-only copy's entry point, in place of `main.tsx`.
 *
 * The build swaps it in for the hosted entry and removes the page's inline
 * scripts (the theme and language bootstraps read browser storage, and the
 * copy's policy allows no inline script). It decides whether the copy may
 * start BEFORE anything reads storage or a wallet is reached: only when it
 * starts does it load the app, whose providers detect the language and
 * theme as they do in the hosted app, after first paint. The slow-start
 * notice is in the page itself (`html.ts`), so it shows even when this
 * module never arrives.
 */
import { BOOT_COPY } from './bootCopy';
import { isFramed, startVerdict, type StartVerdict } from './startGate';

/** The hosted page's splash, removed once a notice replaces it. */
const SPLASH_ID = 'boot-splash';

function renderNotice(verdict: Exclude<StartVerdict, 'start'>): void {
  document.getElementById(SPLASH_ID)?.remove();
  const root = document.getElementById('root') ?? document.body;
  const box = document.createElement('main');
  box.setAttribute('role', 'alert');
  box.style.cssText = 'max-width:36rem;margin:15vh auto;padding:0 1rem;font-family:system-ui,sans-serif;line-height:1.5';
  const h = document.createElement('h1');
  h.style.fontSize = '1.25rem';
  const p = document.createElement('p');
  box.append(h, p);
  if (verdict === 'framed') {
    h.textContent = BOOT_COPY.framedTitle;
    p.textContent = BOOT_COPY.framedBody;
    const a = document.createElement('a');
    a.href = window.location.href;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = BOOT_COPY.framedLink;
    box.append(a);
  } else {
    h.textContent = BOOT_COPY.pathTitle;
    p.textContent = BOOT_COPY.pathBody;
  }
  root.replaceChildren(box);
}

const verdict = startVerdict(window.location, isFramed(window));
if (verdict === 'start') {
  void import('../main');
} else {
  renderNotice(verdict);
}
