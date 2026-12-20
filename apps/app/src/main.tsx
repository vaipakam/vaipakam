import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, HashRouter } from 'react-router-dom';
import { isChainOnlyBuild } from './lib/endpoints';
import { WagmiProvider } from 'wagmi';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ConnectKitProvider } from 'connectkit';
import { wagmiConfig } from './chain/wagmi';
import { ThemeProvider, useTheme } from './app/ThemeContext';
import { ModeProvider } from './app/ModeContext';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
// i18n bootstrap — side-effect import BEFORE the app renders so the
// detection chain (cross-subdomain cookie → localStorage → navigator)
// has resolved and `<html lang>`/`dir` are correct by first paint.
import './i18n';
import { LanguageRemount } from './i18n/LanguageRemount';
import './styles/global.css';
import { registerServiceWorker } from './lib/registerServiceWorker';
import { attachReadProbe } from './lib/readProbe';

// UX-005 (Codex #1169 r1) — with route-level code splitting, a user who
// keeps the app open across a production deploy holds a STALE entry that
// references old hashed chunk names. Visiting a not-yet-cached lazy route
// then requests a chunk the deploy has replaced; the Worker SPA fallback
// answers with index.html (wrong MIME) and the dynamic import rejects,
// dropping the user into the error card. Vite fires `vite:preloadError`
// for exactly this — reload once to pick up the fresh index.html + chunk
// graph. A session-scoped guard prevents a reload loop if the failure is
// not a stale-chunk 404 (e.g. a truly offline network).
let chunkReloadedThisSession = false;
window.addEventListener('vite:preloadError', (event) => {
  const KEY = 'app.chunkReloaded';
  // Auto-reload AT MOST ONCE per session — a sticky flag, not a timed
  // window (Codex #1169 r3): a stale-deploy chunk graph is fixed by a
  // single reload, but if each failed fetch takes >10s (flaky net /
  // CDN outage) a timestamp window would expire between attempts and
  // reload-loop. The in-memory flag covers a tab with Web Storage
  // blocked.
  let already = chunkReloadedThisSession;
  try {
    already = already || sessionStorage.getItem(KEY) === '1';
  } catch {
    /* storage blocked — rely on the in-memory flag */
  }
  // Second+ error this session: do NOT preventDefault — let Vite
  // rethrow so React.lazy's rejection surfaces the ErrorBoundary's
  // manual-reload affordance instead of silently swallowing it
  // (Codex #1169 r4). preventDefault is scoped to the reload branch.
  if (already) return;
  // First error: suppress Vite's rethrow (else the dynamic import
  // rejects into React.lazy and the ErrorBoundary records a display
  // fault before our reload navigates — Codex #1169 r2), then reload.
  event.preventDefault();
  chunkReloadedThisSession = true;
  try {
    sessionStorage.setItem(KEY, '1');
  } catch {
    /* storage blocked — the in-memory flag above still holds */
  }
  window.location.reload();
});

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Indexer reads already carry their own refetch cadence; avoid
      // aggressive window-focus refetch storms on mobile tab switches.
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});
// #1672 — inert unless a live-review driver installed its report before
// load; see `lib/readProbe.ts`.
attachReadProbe(queryClient);

/** ConnectKit needs the RESOLVED theme (it has no 'system' mode that
 *  tracks ours), so this bridge lives under ThemeProvider. */
function ConnectKitThemed({ children }: { children: React.ReactNode }) {
  const { resolved } = useTheme();
  return (
    <ConnectKitProvider
      mode={resolved}
      // Let wallets on UNSUPPORTED chains connect — app's own
      // NetworkBanner then guides the switch. ConnectKit's default
      // gate would block the connection before the banner can render.
      options={{ initialChainId: 0, enforceSupportedChains: false }}
    >
      {children}
    </ConnectKitProvider>
  );
}

// #2687 — production builds only; a no-op everywhere else.
// #4431 — the chain-only copy is served by IPFS gateways, which have no
// SPA rewrite: every path but the root would 404, so it routes on the hash.
const Router = isChainOnlyBuild(import.meta.env) ? HashRouter : BrowserRouter;

registerServiceWorker();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {/* Outermost boundary: ABOVE the provider stack, because a
        boundary only catches its descendants — a throw inside
        ThemeProvider/Wagmi/QueryClient/ConnectKit/router would
        otherwise still white-screen. ErrorBoundary itself uses no
        hooks or context, so it is safe out here. No resetKey —
        reload recovers. */}
    <ErrorBoundary>
    <ThemeProvider>
      <ModeProvider>
        <WagmiProvider config={wagmiConfig}>
          <QueryClientProvider client={queryClient}>
            <ConnectKitThemed>
              <Router>
                {/* Inside the router + providers: a language switch
                    remounts the page tree (re-resolving every copy.*
                    string) while the URL, wallet connection, and
                    react-query cache survive above. */}
                <LanguageRemount>
                  <App />
                </LanguageRemount>
              </Router>
            </ConnectKitThemed>
          </QueryClientProvider>
        </WagmiProvider>
      </ModeProvider>
    </ThemeProvider>
    </ErrorBoundary>
  </StrictMode>,
);
