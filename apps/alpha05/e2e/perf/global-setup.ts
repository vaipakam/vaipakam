/**
 * The speed tier's bootstrap (#4443 part 2): the e2e chain, contracts,
 * stand-in Worker and wallets exactly as the scenario tier sets them up
 * (`../global-setup.ts`), then a PRODUCTION build of the app served
 * compressed, so the figures are those of what users download.
 *
 * The build runs here, after the chain is up, and not as Playwright's
 * `webServer`: Playwright starts the web server before global setup, and the
 * build waits for the deployments bundle global setup writes, so a
 * build-and-serve web server would wait on itself.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { APP_E2E_ENV } from '../../playwright.config';
import baseSetup from '../global-setup';
import { STATE_DIR } from '../lib/artifacts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP_DIR = path.resolve(HERE, '..', '..');
export const PERF_DIST = path.join(STATE_DIR, 'dist-perf');
export const PERF_PORT = 4176;
const PIDS_FILE = path.join(STATE_DIR, 'pids.json');

async function waitForHttp(url: string, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.status < 500) return;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`service not ready: ${url}`);
}

export default async function perfGlobalSetup(): Promise<void> {
  await baseSetup();

  const build = spawnSync(
    process.execPath,
    ['node_modules/vite/bin/vite.js', 'build', '--outDir', PERF_DIST, '--emptyOutDir', '--logLevel', 'warn'],
    { cwd: APP_DIR, stdio: 'inherit', env: { ...process.env, ...APP_E2E_ENV } },
  );
  if (build.status !== 0) throw new Error(`production build failed (exit ${build.status})`);
  console.log('[perf] production build ready');

  const server = spawn(process.execPath, [path.join(HERE, 'lib', 'static-server.mjs'), PERF_DIST, String(PERF_PORT)], {
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const pids = JSON.parse(fs.readFileSync(PIDS_FILE, 'utf8')) as number[];
  if (server.pid) pids.push(server.pid);
  fs.writeFileSync(PIDS_FILE, JSON.stringify(pids));
  await waitForHttp(`http://127.0.0.1:${PERF_PORT}/`);
  if (server.exitCode !== null) throw new Error(`static server exited early (code ${server.exitCode})`);
  console.log(`[perf] serving the build on ${PERF_PORT}, compressed`);
}
