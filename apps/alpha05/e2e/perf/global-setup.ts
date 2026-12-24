/**
 * The speed tier's bootstrap (#4443 part 2): the e2e chain, contracts,
 * stand-in Worker and wallets exactly as the scenario tier sets them up
 * (`../global-setup.ts`), then a PRODUCTION build of the app served
 * compressed and over HTTP/2, as the live host serves it, so the figures are
 * those of what users download.
 *
 * The build runs here, after the chain is up, and not as Playwright's
 * `webServer`: Playwright starts the web server before global setup, and the
 * build waits for the deployments bundle global setup writes, so a
 * build-and-serve web server would wait on itself.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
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

/** A key and certificate for this run's server on the loopback address. */
function makeCertificate(): { key: string; cert: string } {
  const key = path.join(STATE_DIR, 'perf-key.pem');
  const cert = path.join(STATE_DIR, 'perf-cert.pem');
  execFileSync(
    'openssl',
    ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '2', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
  return { key, cert };
}

function statusOf(url: string, ca: Buffer): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { ca, timeout: 5_000 }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('timeout', () => req.destroy(new Error('no answer')));
    req.on('error', reject);
  });
}

async function waitForServer(url: string, ca: Buffer, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if ((await statusOf(url, ca)) < 500) return;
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

  const { key, cert } = makeCertificate();
  const server = spawn(process.execPath, [path.join(HERE, 'lib', 'static-server.mjs'), PERF_DIST, String(PERF_PORT), key, cert], {
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const pids = JSON.parse(fs.readFileSync(PIDS_FILE, 'utf8')) as number[];
  if (server.pid) pids.push(server.pid);
  fs.writeFileSync(PIDS_FILE, JSON.stringify(pids));
  await waitForServer(`https://127.0.0.1:${PERF_PORT}/`, fs.readFileSync(cert));
  if (server.exitCode !== null) throw new Error(`static server exited early (code ${server.exitCode})`);
  console.log(`[perf] serving the build on ${PERF_PORT}, compressed, over HTTP/2`);
}
