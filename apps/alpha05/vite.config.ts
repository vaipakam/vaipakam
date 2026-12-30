import { defineConfig, loadEnv, type Plugin } from 'vite';
import { developerDigest } from './src/app/developer.ts';
import react from '@vitejs/plugin-react';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cspScriptHashesPlugin } from '@vaipakam/lib/cspScriptHashes';
import { REPORT_ONLY_HEADER, cspConnectSourcesPlugin } from '@vaipakam/lib/cspConnectSources';
import { e2eDeploymentsBundlePlugin } from '@vaipakam/lib/e2eDeploymentsBundle';
import { connectSources, rpcConfigProblems } from './src/chain/endpoints.ts';
import { applyFrameAncestors } from './src/chain/safeOrigins.ts';
import { serviceWorkerSource, shellFiles } from './src/shared/install/serviceWorkerSource.ts';
import { buildCommitLabel, buildSourceTime } from '@vaipakam/lib/buildTime';
import { walletModulesReachedFrom, type ChunkInfo } from './src/view/walletFree.ts';
// #4587 — each page's text loads with the page.
import { copyBlocksPlugin } from './src/content/copyBlocks.ts';
// The first screen loads the error catalogue, so only the fields shown are bundled.
import { errorCatalogueBundlePlugin } from '@vaipakam/lib/errorCatalogueBundle';
// #3921 — build.json, the commit this build names, read into the build history.
import { buildFilePlugin } from '@vaipakam/lib/buildFile';

// Stamp the commit and build time into the bundle (shown on the Help page
// and in the capability service's provenance) so a tester can always tell
// which build they are looking at.
// A fixed 12-digit slice of the commit, never `git rev-parse --short`,
// whose length depends on the clone's depth (#3236, @vaipakam/lib/buildTime).
process.env.VITE_BUILD_HASH = buildCommitLabel();
// #3236 — the time is the COMMIT's, not the clock's, so two builds of one
// commit produce the same files and the served build can be checked by
// rebuilding it (see @vaipakam/lib/buildTime).
const buildTime = buildSourceTime();
if (!buildTime.reproducible) console.warn(`[build-time] ${buildTime.reason}; stamping the clock, so this build will not match a rebuild`);
process.env.VITE_BUILD_TIME = buildTime.iso;

/** #3770 — writes the Safe origin list into `frame-ancestors`, from the one
 *  list the connector and the runtime guard read; the build fails when
 *  `_headers` carries no placeholder or the list holds a non-exact origin. */
function frameAncestorsPlugin(): Plugin {
  return {
    name: 'vaipakam-frame-ancestors',
    apply: 'build',
    writeBundle(output) {
      const outDir = output.dir;
      if (!outDir) return;
      const file = path.join(outDir, '_headers');
      let headers: string;
      try {
        headers = fs.readFileSync(file, 'utf8');
      } catch {
        this.error(`[safe-origins] ${file} is missing`);
      }
      try {
        fs.writeFileSync(file, applyFrameAncestors(headers));
      } catch (e) {
        this.error((e as Error).message);
      }
    },
  };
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

// A production build refuses an RPC configuration that would ship a
// provider key, or serve a mainnet without the read-only proxy. The rules
// are `rpcConfigProblems` in src/chain/endpoints.ts, the same module that
// decides where the bundle sends its reads (#1724).
function checkRpcConfig(mode: string, command: string): void {
  if (command !== 'build' || process.env.APP_E2E) return;
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const problems = rpcConfigProblems(env, deployedChainIds());
  if (problems.length > 0) {
    throw new Error(`[rpc-config guard]\n  - ${problems.join('\n  - ')}`);
  }
}

// The e2e tier (apps/alpha05/e2e) runs the dev server against a local Anvil
// carrying a fixture deployed from source. The shared plugin redirects the
// one import of the committed deployments bundle to the one global setup
// writes, accepted only under this run's stamp (`APP_E2E_RUN_ID`), never
// falling back to the live testnet. Registered only when APP_E2E is set; no
// other dev, build or deploy path sees it. The CSP plugins stay out of that
// mode: the stand-in Worker's origin is not a deployment, and the policy is
// completed and checked on the real build.
const HERE = path.dirname(fileURLToPath(import.meta.url));
function e2eDeploymentsBundle(): Plugin {
  return e2eDeploymentsBundlePlugin({ stateDir: path.join(HERE, 'e2e', '.state'), runIdEnv: 'APP_E2E_RUN_ID' }) as Plugin;
}

// #4587 — the served app and the build split `copy.ts` the same way, so the
// e2e tier runs what ships.
function copyBlocks(): Plugin {
  return copyBlocksPlugin(path.join(HERE, 'src', 'content', 'copy.ts'), path.join(HERE, 'src', 'shared', 'copy', 'tiers.ts'));
}

function errorCatalogue(): Plugin {
  return errorCatalogueBundlePlugin(() => fs.readFileSync(path.join(HERE, '..', '..', 'packages', 'contracts', 'src', 'errorCatalogue.json'), 'utf8'));
}

// ACC-11 — the service worker is written from the files this build emitted,
// so it can keep copies of those and nothing else (the rule and the worker
// are src/shared/install/serviceWorkerSource.ts). Its store is named by a
// digest of that list, so two builds of one commit name the same store and
// any change to the output names a new one.
function serviceWorkerPlugin(): Plugin {
  return {
    name: 'alpha05-service-worker',
    apply: 'build',
    generateBundle(_options, bundle) {
      const shell = shellFiles(Object.keys(bundle));
      const id = createHash('sha256').update(shell.join('\n')).digest('hex').slice(0, 16);
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: serviceWorkerSource(id, shell) });
    },
  };
}

// #4207 — the read-only link page (view.html) must load no wallet code, so it
// has nothing to sign with. The build walks every chunk the view entry can
// load and fails on any wallet module (src/view/walletFree.ts).
function walletFreeViewPlugin(): Plugin {
  return {
    name: 'alpha05-wallet-free-view',
    apply: 'build',
    generateBundle(_options, bundle) {
      const chunks: ChunkInfo[] = Object.values(bundle).flatMap((b) =>
        b.type === 'chunk' ? [{ fileName: b.fileName, name: b.name, isEntry: b.isEntry, imports: b.imports, dynamicImports: b.dynamicImports, moduleIds: b.moduleIds }] : [],
      );
      const reached = walletModulesReachedFrom('view', chunks);
      if (reached.length > 0) this.error(`[wallet-free] the read-only link page reaches wallet code:\n  - ${reached.join('\n  - ')}`);
    },
  };
}

// RB-INTEGRITY — the Content-Security-Policy is completed from the build
// itself and the build throws rather than ship a policy it could not
// complete: inline scripts are allowed by hash only, and the hosts the page
// may connect to are written from the SAME resolver the bundle reads its
// endpoints through. The connect list ships REPORT-ONLY first (the rulebook's
// deployment acceptance: a live review of the deployed build fails on any
// report), and moves into the enforced line before the domain switches.
export default defineConfig(({ mode, command }) => {
  checkRpcConfig(mode, command);
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  const walletNames = ['LENDER_ADDRESS', 'BORROWER_ADDRESS', 'NEW_LENDER_ADDRESS', 'NEW_BORROWER_ADDRESS'];
  const wallets = loadEnv(mode, process.cwd(), walletNames);
  return {
    define: {
      __DEVELOPER_DIGESTS__: JSON.stringify(
        walletNames.map(key => wallets[key]?.trim())
          .filter((value): value is string => !!value && /^0x[\da-f]{40}$/i.test(value) && !/^0x0{40}$/.test(value))
          .map(developerDigest),
      ),
    },
    plugins: process.env.APP_E2E
      ? [e2eDeploymentsBundle(), react(), copyBlocks(), errorCatalogue()]
      : [
          react(),
          copyBlocks(),
          errorCatalogue(),
          serviceWorkerPlugin(),
          walletFreeViewPlugin(),
          buildFilePlugin() as Plugin,
          cspScriptHashesPlugin() as Plugin,
          frameAncestorsPlugin(),
          cspConnectSourcesPlugin({
            header: REPORT_ONLY_HEADER,
            sources: () => connectSources(env, deployedChainIds()),
          }) as Plugin,
        ],
    build: {
      rollupOptions: {
        // Two pages: the app, and the read-only link page (#4207).
        input: { main: path.join(HERE, 'index.html'), view: path.join(HERE, 'view.html') },
        output: {
          // The rarely-changing dependency groups out of the entry chunk, so
          // the boot payload stays small and vendor code stays cacheable
          // across app deploys.
          manualChunks(id: string) {
            // A facet's own functions travel with the page that reads them
            // (#4443), so a page pays only for its own ABIs. The two files
            // every page shares, the errors and events written once and the
            // Diamond's whole ABI, each get one long-cached chunk; they change
            // only on a contract export.
            if (/[\\/]packages[\\/]contracts[\\/]src[\\/]abis[\\/]_shared\.json/.test(id)) {
              return 'abi-shared';
            }
            if (/[\\/]packages[\\/]contracts[\\/]src[\\/]diamondAbi\.json/.test(id)) {
              return 'abi-diamond';
            }
            // React alone is grouped from node_modules: every page needs it.
            // No other vendor group is forced (#4443): a forced group pulled
            // modules that only lazy code imports (the wallet picker, the
            // Safe connector's copy of viem) onto the first screen. Rolldown
            // splits the rest by who imports them.
            if (/[\\/]node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/.test(id)) {
              return 'react-vendor';
            }
            return undefined;
          },
        },
      },
    },
  };
});
