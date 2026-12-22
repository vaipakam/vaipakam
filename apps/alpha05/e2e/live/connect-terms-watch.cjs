// Watch-only: opening the wallet picker must not ask for Terms or show
// the wallet review. The local chain suite covers post-connect behavior.
// Usage: node e2e/live/connect-terms-watch.cjs
// (screenshots go to $LIVE_OUT or /tmp; $LIVE_URL overrides the origin)
const { chromium, devices } = require('playwright');
const BASE = process.env.LIVE_URL ?? 'https://alpha05.vaipakam.com/';
const OUT = process.env.LIVE_OUT ?? '/tmp';
async function session(b, opts, label) {
  const ctx = await b.newContext(opts);
  const p = await ctx.newPage();
  const errs = [];
  p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(BASE, { waitUntil: 'networkidle' });
  await p.getByRole('button', { name: 'Connect wallet' }).first().click();
  await p.getByTestId('picker-wallet-needed').filter({ visible: true }).first().waitFor();
  if (await p.getByTestId('terms-key-risks').count()) throw new Error('Terms appeared before wallet connection');
  console.log(label, 'wallet picker opened', await p.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]));
  await p.screenshot({ path: `${OUT}/live-connect-terms-${label}.png`, fullPage: true });
  console.log(`errors: ${JSON.stringify(errs)}`);
  await ctx.close();
}
(async () => {
  const b = await chromium.launch();
  await session(b, { viewport: { width: 1280, height: 900 } }, 'desktop');
  await session(b, { ...devices['iPhone 13'] }, 'phone');
  await b.close();
})();
