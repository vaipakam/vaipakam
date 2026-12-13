/**
 * #4207 — the read-only link page's entry (`view.html`). It mounts the link
 * view alone: no wallet provider, no connector, no router. The build checks
 * that nothing this entry reaches is wallet code (vite.config.ts).
 */
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../i18n';
import '../styles/global.css';
import { ViewApp } from './ViewApp';

// The theme the reader chose in the app, else the system's; the page has no
// inline script (its CSP allows hashed scripts from index.html only).
try {
  const stored = localStorage.getItem('app.theme');
  document.documentElement.dataset.theme =
    stored === 'light' || stored === 'dark' ? stored : window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
} catch {
  document.documentElement.dataset.theme = 'light';
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ViewApp />
  </StrictMode>,
);
