// Watch-only live review of a private loan by link (#4204) (live tier, run
// after each deploy), through the shared watch-only wallet (watch-wallet.cjs),
// which refuses every signature: nothing is signed, nothing reaches the offer
// book and nothing is sent. As <address> in Advanced mode it:
//  1. opens the desk's first market, switches the ticket to "for one wallet
//     you know", prints the blockers for no taker and for its own address,
//     names <taker>, opens the review and prints it (or the Terms step), ticks
//     the consent and presses "Sign and make the link": the wallet's refusal
//     must come back as "Nothing was signed", with no offer-book POST;
//  2. opens a damaged link and prints the page's refusal;
//  3. when $PRIVATE_LINK holds a link a test wallet made, opens it and prints
//     the facts and the wallet gate (another wallet, the named one, or the
//     maker), without pressing anything.
// Checks that nothing scrolls sideways and saves full-page screenshots per
// device.
// Usage: node e2e/live/private-link-watch.cjs <address> <taker>
// (screenshots go to $LIVE_OUT or /tmp; $LIVE_URL overrides the origin)
const { chromium, devices } = require('playwright');
const { watchedPage, connect } = require('./watch-wallet.cjs');
const [ADDR, TAKER] = process.argv.slice(2);
const BASE = process.env.LIVE_URL ?? 'https://alpha05.vaipakam.com/';
const OUT = process.env.LIVE_OUT ?? '/tmp';
const LINK = process.env.PRIVATE_LINK ?? null;
const text = async (loc) => (await loc.innerText()).replace(/\n+/g, '\n');
const width = (p) => p.evaluate(() => [document.documentElement.scrollWidth, window.innerWidth]);

if (!ADDR || !TAKER) {
  console.error('usage: node e2e/live/private-link-watch.cjs <address> <taker>');
  process.exit(2);
}

async function session(b, opts, label) {
  const { ctx, p, errs } = await watchedPage(b, opts, ADDR, false);
  const posts = [];
  p.on('request', (r) => {
    if (r.method() === 'POST' && r.url().includes('/signed-offers')) posts.push(r.url());
  });
  await p.goto(new URL('desk', BASE).href, { waitUntil: 'networkidle' });
  await connect(p);
  await p.evaluate(() => window.localStorage.setItem('app.mode', 'advanced'));
  await p.reload({ waitUntil: 'networkidle' });
  const t = p.getByTestId('desk-ticket');
  await t.waitFor({ timeout: 90000 }).catch(() => {});
  if (!(await t.count())) {
    console.log(`===== ${label}: desk-ticket not shown`);
  } else {
    await t
      .getByTestId('desk-ticket-mode')
      .getByRole('radio', { name: /For one wallet you know/ })
      .check();
    const blocker = t.getByTestId('desk-ticket-blocker');
    await t.getByTestId('desk-ticket-amount').fill('0.001');
    await t.getByTestId('desk-ticket-collateral').fill('1');
    await t.getByTestId('desk-ticket-rate').fill('5');
    await p.waitForTimeout(1500);
    console.log(`===== ${label}: ticket in private mode (${await t.getAttribute('data-market')})`);
    console.log(`----- blocker with no taker: ${(await blocker.count()) ? await blocker.innerText() : 'none'}`);
    await t.getByTestId('desk-ticket-taker').fill(ADDR);
    console.log(`----- blocker with its own address: ${(await blocker.count()) ? await blocker.innerText() : 'none'}`);
    await t.getByTestId('desk-ticket-taker').fill(TAKER);
    await p.waitForTimeout(1000);
    console.log(`----- blocker with ${TAKER}: ${(await blocker.count()) ? await blocker.innerText() : 'none'}`);
    console.log('scrollWidth/innerWidth', await width(p));
    await p.screenshot({ path: `${OUT}/live-private-ticket-${label}.png`, fullPage: true });
    const review = t.getByTestId('desk-ticket-review');
    if (!(await review.isDisabled())) {
      await review.click();
      const signReview = t.getByTestId('desk-sign-review');
      await signReview
        .locator('.receipt')
        .waitFor({ timeout: 60000 })
        .catch(() => {});
      if (!(await signReview.count())) {
        console.log(`----- review not open (Terms step?)\n${await text(t)}`);
      } else {
        console.log(`----- private-order review\n${await text(signReview)}`);
        console.log('scrollWidth/innerWidth', await width(p));
        await p.screenshot({ path: `${OUT}/live-private-review-${label}.png`, fullPage: true });
        const consent = signReview.getByTestId('desk-sign-consent');
        if (await consent.count()) {
          await consent.check();
          await signReview.getByTestId('desk-sign-submit').click();
          await p.waitForTimeout(3000);
          const notice = signReview.getByRole('alert').filter({ hasText: 'Nothing was signed' });
          console.log(`----- after the wallet refuses: ${(await notice.count()) ? await notice.innerText() : 'no not-signed notice'}`);
        } else console.log('----- no consent offered (a blocker stands)');
      }
    }
    const mine = p.getByTestId('desk-private');
    if (await mine.count()) console.log(`----- your private orders\n${await text(mine)}`);
  }
  console.log(`offer-book POSTs = ${posts.length}`);

  // A damaged link is refused with its reason.
  await p.goto(new URL('private#v=1&c=84532&o=AAAA&s=0x00', BASE).href, { waitUntil: 'networkidle' });
  const page = p.getByTestId('private-page');
  await page.waitFor({ timeout: 30000 }).catch(() => {});
  console.log(`----- damaged link: state=${await page.getAttribute('data-state')} problem=${await page.getAttribute('data-problem')}\n${await text(page)}`);

  if (LINK !== null) {
    const u = new URL(LINK);
    await p.goto(new URL(`private${u.hash}`, BASE).href, { waitUntil: 'networkidle' });
    await page.waitFor({ timeout: 30000 }).catch(() => {});
    await p.waitForTimeout(3000);
    console.log(`----- the given link: state=${await page.getAttribute('data-state')}\n${await text(page)}`);
    console.log(
      `other-wallet notice = ${await p.getByTestId('private-other-wallet').count()}, review offered = ${await p.getByTestId('private-review').count()}, maker notice = ${await p.getByTestId('private-yours').count()}`,
    );
    console.log('scrollWidth/innerWidth', await width(p));
    await p.screenshot({ path: `${OUT}/live-private-page-${label}.png`, fullPage: true });
  }
  console.log(`errors: ${JSON.stringify(errs)}`);
  await ctx.close();
}

(async () => {
  const b = await chromium.launch();
  await session(b, { viewport: { width: 1280, height: 900 } }, 'desktop');
  await session(b, { ...devices['Pixel 7'] }, 'phone');
  await b.close();
})();
