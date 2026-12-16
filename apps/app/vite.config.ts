import { build, defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { cloudflare } from '@cloudflare/vite-plugin';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { cspScriptHashesPlugin } from '@vaipakam/lib/cspScriptHashes';
import { buildCommitLabel, buildSourceTime } from '@vaipakam/lib/buildTime';
// #3921 — build.json, the commit this build names, read into the build history.
import { buildFilePlugin } from '@vaipakam/lib/buildFile';
import { e2eDeploymentsBundlePlugin } from '@vaipakam/lib/e2eDeploymentsBundle';
import { REPORT_ONLY_HEADER, cspConnectSourcesPlugin } from '@vaipakam/lib/cspConnectSources';
import {
  chainOnlyConnectSources,
  connectSources,
  isChainOnlyBuild,
  rpcConfigProblems,
} from './src/lib/endpoints.ts';
import { chainOnlyPolicy, inlineStyles, styleHash, withPolicyMeta } from './src/chainOnly/csp.ts';
import { chainOnlyHtml } from './src/chainOnly/html.ts';
import { chainOnlyTermsPlugin } from './src/chainOnly/termsBundle.ts';

// Stamp the commit + build time into the bundle (shown on the Help page)
// so a tester can always tell which build they're looking at.
// A fixed 12-digit slice of the commit, never `git rev-parse --short`,
// whose length depends on the clone's depth (#3236, @vaipakam/lib/buildTime).
process.env.VITE_BUILD_HASH = buildCommitLabel();
// #3236 — the time is the COMMIT's, not the clock's, so two builds of one
// commit produce the same files and the served build can be checked by
// rebuilding it (see @vaipakam/lib/buildTime).
const buildTime = buildSourceTime();
if (!buildTime.reproducible) console.warn(`[build-time] ${buildTime.reason}; stamping the clock, so this build will not match a rebuild`);
process.env.VITE_BUILD_TIME = buildTime.iso;

// #2687 — whether this build registers the service worker. Set here on
// every build, never left to an env file (a value already in the process
// environment outranks `.env*`): the e2e build stubs requests with
// Playwright, which a worker would sit in front of.
process.env.VITE_SERVICE_WORKER = process.env.APP_E2E ? 'off' : 'on'; // the chain-only build skips registration itself (#4431)

// The Cloudflare plugin boots a workerd sandbox with the dev server —
// unnecessary for the fork-tier e2e (plain SPA serving is enough) and
// slow/fragile on CI runners. The e2e webServer sets APP_E2E=1 to
// serve without it; every normal dev/build/deploy path is unchanged.

// Deploy-env guard (live-review incident 2026-07-14): a production
// build WITHOUT `VITE_INDEXER_ORIGIN` compiles and deploys cleanly but
// silently ships the app in its all-chain fallback posture — no
// indexer book, no push rail, no config snapshot. CI/preview builds
// legitimately lack operator env, so a bare `vite build` only WARNS;
// the `deploy` script sets REQUIRE_INDEXER_ORIGIN=1 so the operator
// path hard-fails instead. (`loadEnv`, not `process.env`: Vite reads
// .env.local itself and does not populate process.env at config time.)
function checkIndexerOrigin(mode: string, command: string): void {
  if (command !== 'build') return;
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  if (env.VITE_INDEXER_ORIGIN || process.env.VITE_INDEXER_ORIGIN) return;
  const msg =
    'VITE_INDEXER_ORIGIN is not set — this build will run WITHOUT the ' +
    'indexer (no offer book feed, no push rail, no config snapshot). ' +
    'Create apps/app/.env.local before building for deploy.';
  if (process.env.REQUIRE_INDEXER_ORIGIN) {
    throw new Error(`[deploy-env guard] ${msg}`);
  }
  console.warn(`\n[deploy-env guard] WARNING: ${msg}\n`);
}

// #1724 — the build refuses an RPC configuration that would ship a provider
// key, or serve a mainnet without the read-only proxy. The rules are
// `rpcConfigProblems` in src/lib/endpoints.ts, the same module that decides
// where the bundle sends its reads. Every production build, not only the
// operator's deploy: a key compiled into a preview bundle is as public as
// one in production. Skipped for the e2e build, which reads a local Anvil.
function checkRpcConfig(mode: string, command: string): void {
  if (command !== 'build' || process.env.APP_E2E) return;
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const problems = rpcConfigProblems(env, deployedChainIds());
  if (problems.length > 0) {
    throw new Error(`[rpc-config guard]\n  - ${problems.join('\n  - ')}`);
  }
}

/** Every chain the committed deployments bundle carries a Diamond for. */
function deployedChainIds(): number[] {
  const require = createRequire(import.meta.url);
  const bundle = JSON.parse(
    fs.readFileSync(require.resolve('@vaipakam/contracts/deployments.json'), 'utf8'),
  ) as Record<string, { diamond?: string }>;
  return Object.entries(bundle)
    .filter(([, d]) => typeof d?.diamond === 'string' && d.diamond !== '')
    .map(([id]) => Number(id));
}

// E2E ONLY (#2334): serve the deployments bundle the e2e global setup wrote
// instead of the committed one, through the plugin shared with apps/alpha05
// (`@vaipakam/lib/e2eDeploymentsBundle`): it redirects the one import of the
// committed bundle to the file under `e2e/.state` and waits for this run's
// stamp (`APP_E2E_RUN_ID`) rather than ever falling back to the live testnet.
// Registered only when APP_E2E is set; no other dev, build or deploy path
// sees it.
function e2eDeploymentsBundle(): Plugin {
  return e2eDeploymentsBundlePlugin({
    stateDir: path.join(path.dirname(fileURLToPath(import.meta.url)), 'e2e', '.state'),
    runIdEnv: 'APP_E2E_RUN_ID',
  }) as Plugin;
}

// #43 (ET-017) — the Content-Security-Policy allows inline scripts only by
// hash. The shared plugin writes the hashes of the BUILT page's inline
// scripts into the built `_headers`, replacing the placeholder
// `_headers.base` carries in `script-src`, and throws rather than ship a
// policy it could not complete. See packages/lib/src/cspScriptHashes.mjs.
function cspScriptHashes(): Plugin {
  return cspScriptHashesPlugin({
    missingHeadersHint: 'run the prebuild (scripts/generate-seo.mjs) first.',
  }) as Plugin;
}

// #43 (ET-017) — the hosts the page may connect to, written into the
// built `_headers` from the SAME resolver the bundle reads its endpoints
// through (`src/lib/endpoints.ts`), with the variables Vite compiles in
// (`loadEnv` also takes the process environment's `VITE_*`), for every
// chain the committed deployments bundle carries a Diamond for.
//
// STAGED: for now the list is the REPORT-ONLY policy (owner decision
// 2026-10-26, "report-only first, then enforce"). The enforced policy keeps
// `connect-src 'self' https: wss:` until a deployed build has been driven
// clean under it, because a wallet SDK host missed in an enforced list
// silently breaks that wallet. The live drives fail on any report
// (`e2e/live/driver.mjs`), which is how a miss is found before it can
// block anything.
//
// Production builds only: the e2e build reads a local Anvil over plain
// http, which no policy here may name, and the e2e tier serves no
// `_headers` at all.
function cspConnectSources(mode: string): Plugin {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const deployed = deployedChainIds();
  return cspConnectSourcesPlugin({
    header: REPORT_ONLY_HEADER,
    sources: () => connectSources(env, deployed),
    missingHeadersHint: 'run the prebuild (scripts/generate-seo.mjs) first.',
  }) as Plugin;
}

// #2687 — builds `sw/sw.ts` into `dist/sw.js` beside the app. A second,
// self-contained build because a service worker must be one classic script
// at a fixed address, while the app's output is hashed ES-module chunks.
// `__SHELL_VERSION__` names this build's cache, so the worker file changes
// with every build (which is what makes a browser install the new one) and
// the new worker can delete the old build's cache.
function serviceWorker(): Plugin {
  return {
    name: 'vaipakam-service-worker',
    apply: 'build',
    async writeBundle(options, bundle) {
      // Only the client output carries the page; the Cloudflare plugin's
      // worker environment writes none and gets no service worker.
      if (!options.dir || !('index.html' in bundle)) return;
      const version = `${process.env.VITE_BUILD_HASH}-${process.env.VITE_BUILD_TIME}`;
      await build({
        configFile: false,
        logLevel: 'warn',
        publicDir: false,
        define: { __SHELL_VERSION__: JSON.stringify(version) },
        build: {
          outDir: options.dir,
          emptyOutDir: false,
          copyPublicDir: false,
          sourcemap: false,
          lib: {
            entry: fileURLToPath(new URL('./sw/sw.ts', import.meta.url)),
            formats: ['iife'],
            name: 'vaipakamServiceWorker',
            fileName: () => 'sw.js',
          },
        },
      });
      console.log(`[sw] dist/sw.js written for shell ${version}`);
    },
  };
}

// #4431 — the chain-only build: the copy published on IPFS with each
// release, reading only the chain. It is a plain static bundle with
// relative asset paths (a gateway serves it under /ipfs/<cid>/), no Worker,
// no service worker, and no `_headers` policy plugins (a gateway ignores
// `_headers`). Its endpoint rules are `chainOnlyConfigProblems`, applied
// through `checkRpcConfig`.
function chainOnly(mode: string): boolean {
  return isChainOnlyBuild(loadEnv(mode, process.cwd(), 'VITE_'));
}

/**
 * #4431 part 6 — files that mean something only to the Cloudflare host:
 * `_headers` (and its template `_headers.base`) and `_redirects`. Vite copies
 * them from `public/`; a gateway serves them as plain files, so the copy
 * would publish routing and header rules nothing reads. Removed from the
 * copy's output; the copy's policy is the `<meta>` in its page.
 */
export const CHAIN_ONLY_DROPPED_FILES = ['_headers', '_headers.base', '_redirects'] as const;

function chainOnlyDropHostFiles(): Plugin {
  let outDir = '';
  return {
    name: 'vaipakam-chain-only-drop-host-files',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      for (const name of CHAIN_ONLY_DROPPED_FILES) fs.rmSync(path.join(outDir, name), { force: true });
    },
  };
}

// #4431 — the chain-only page: no inline script, and `boot.ts` as the entry
// (see src/chainOnly/html.ts). Runs before Vite reads the entry.
/**
 * #4431 ruling C — `virtual:chain-only-terms`: every registered Terms
 * version with its frozen text, read from the marketing site's files and
 * refused at build if any text does not hash to its registered value.
 */
function chainOnlyTerms(carry: boolean): Plugin {
  return chainOnlyTermsPlugin(fileURLToPath(new URL('../www/src/pages/terms', import.meta.url)), carry);
}

function chainOnlyPage(): Plugin {
  return {
    name: 'vaipakam-chain-only-page',
    transformIndexHtml: { order: 'pre', handler: (html: string) => chainOnlyHtml(html) },
  };
}

// #4431 — the chain-only copy's policy as the first element of <head>
// (src/chainOnly/csp.ts), written after Vite has placed its own tags so
// the hashes cover every inline <style> the built page carries.
function chainOnlyPolicyMeta(mode: string): Plugin {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  return {
    name: 'vaipakam-chain-only-csp',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler: (html: string) =>
        withPolicyMeta(
          html,
          chainOnlyPolicy({
            connect: chainOnlyConnectSources(env, deployedChainIds()),
            styleHashes: inlineStyles(html).map(styleHash),
          }),
        ),
    },
  };
}

export default defineConfig(({ mode, command }) => {
  const isChainOnly = !process.env.APP_E2E && chainOnly(mode);
  if (!isChainOnly) checkIndexerOrigin(mode, command);
  checkRpcConfig(mode, command);
  return {
  base: isChainOnly ? './' : '/',
  // #4431 — a compile-time constant, so the hosted-only code the copy
  // must not carry (the Coinbase and WalletConnect SDKs, the chart
  // library) folds away rather than riding in the bundle unused.
  define: { __CHAIN_ONLY__: JSON.stringify(isChainOnly) },
  // #4431 — the chain-only copy never reaches ConnectKit (its modal injects
  // styles the copy's policy refuses); the stub keeps it, and the
  // styled-components it brings, out of the bundle.
  resolve: isChainOnly
    ? { alias: { connectkit: fileURLToPath(new URL('./src/chainOnly/connectkitStub.ts', import.meta.url)) } }
    : undefined,
  plugins: process.env.APP_E2E
    ? [e2eDeploymentsBundle(), react(), chainOnlyTerms(false), cspScriptHashes()]
    : isChainOnly
      ? [chainOnlyPage(), chainOnlyTerms(true), react(), chainOnlyPolicyMeta(mode), buildFilePlugin() as Plugin, chainOnlyDropHostFiles()]
      : [react(), chainOnlyTerms(false), cloudflare(), cspScriptHashes(), cspConnectSources(mode), serviceWorker(), buildFilePlugin() as Plugin],
  build: {
    rollupOptions: {
      output: {
        // UX-005 — split the big, rarely-changing dependency groups out
        // of the entry chunk so the boot payload shrinks (2.4 MB → 118
        // kB) and vendor code stays cacheable across app deploys and
        // downloads in PARALLEL with the entry (faster than one serial
        // file). Note: main.tsx statically imports the wallet providers,
        // so wallet-vendor is still on the critical path to first
        // interactive paint — the boot splash in index.html covers that
        // download; deferring the providers so the shell paints first is
        // the larger refactor tracked in #1170 (Codex #1169 r1).
        // Authored as a function (not the object form) because the
        // Cloudflare plugin narrows `output.manualChunks` to the
        // function signature.
        manualChunks(id: string) {
          // UX2-008 — isolate the combined Diamond ABI (`DIAMOND_ABI_VIEM`;
          // ~648 kB uncompressed since UX3-008 de-duplicated it)
          // into its OWN chunk. It's imported by always-on shell code
          // (sanctions screening, indexer sync) so it can't be deferred
          // off first paint without lazy-loading security machinery, but
          // splitting it out (a) shrinks the every-deploy entry chunk by
          // the ABI's whole weight, (b) lets it download in PARALLEL with
          // the entry instead of inflating it, and (c) makes it a stable,
          // long-cached file — the ABIs only change on a contract deploy,
          // so its hash survives ordinary app deploys and every in-app
          // route navigation reuses it from cache. Same rationale as the
          // vendor splits below (UX-005). Matched before the node_modules
          // branch because the workspace package resolves via a symlink,
          // not under node_modules.
          // UX3-008 — the combined ABI is now `src/diamondAbi.json`, a
          // de-duplicated union built at export time, beside `src/abis/`
          // rather than inside it; both belong in this chunk.
          if (
            /[\\/]packages[\\/]contracts[\\/]src[\\/](abis[\\/]|diamondAbi\.json)/.test(id)
          ) {
            return 'contract-abis';
          }
          if (id.includes('node_modules')) {
            if (
              /[\\/]node_modules[\\/](wagmi|viem|connectkit|@tanstack[\\/]react-query|@wagmi)[\\/]/.test(
                id,
              )
            ) {
              return 'wallet-vendor';
            }
            if (
              /[\\/]node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/.test(
                id,
              )
            ) {
              return 'react-vendor';
            }
          }
          return undefined;
        },
      },
    },
  },
};
});
