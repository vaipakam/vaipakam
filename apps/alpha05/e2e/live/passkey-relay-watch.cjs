// Live review of the passkey relay route (#4216; live tier, run after the
// route is switched on). From the deployed app's page, for each relay route
// and network: a call the route must refuse is refused, and a gas estimate
// for an account that does not exist reaches the relay service. Both send
// nothing. With CREATE=1 it then creates a passkey account through the relay
// with a virtual passkey: it prints the account's address, waits for someone
// to send it test coin, and creates the account. That writes to the test
// network and the virtual passkey is lost with the browser, so send only a
// little.
// Usage: node e2e/live/passkey-relay-watch.cjs
//   ROUTES=one,two  CHAINS=84532,421614,97  PROXY=https://rpc.vaipakam.com
//   CREATE=1        create one account on the app's current network
//   LIVE_URL, LIVE_OUT as in the other drivers
const { chromium } = require('playwright');
const BASE = process.env.LIVE_URL ?? 'https://alpha05.vaipakam.com/';
const OUT = process.env.LIVE_OUT ?? '/tmp';
const PROXY = process.env.PROXY ?? 'https://rpc.vaipakam.com';
const ROUTES = (process.env.ROUTES ?? 'one').split(',');
const CHAINS = (process.env.CHAINS ?? '84532,421614,97').split(',');
const ENTRY_POINT = '0x0000000071727De22E5E9d8BAf0edAc6f37da032';
const OP = {
  sender: '0x00000000000000000000000000000000000e2e42',
  nonce: '0x0',
  callData: '0x',
  callGasLimit: '0x186a0',
  verificationGasLimit: '0x186a0',
  preVerificationGas: '0x186a0',
  maxFeePerGas: '0x3b9aca00',
  maxPriorityFeePerGas: '0x3b9aca00',
  signature: '0x01',
};
let bad = 0;
const check = (ok, line) => {
  if (!ok) bad += 1;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${line}`);
};

async function routes(p) {
  const call = (route, chain, method, params) =>
    p.evaluate(
      async ([url, body]) => {
        try {
          const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body });
          return { status: r.status, body: await r.json() };
        } catch (e) {
          return { status: 0, body: String(e) };
        }
      },
      [`${PROXY}/bundler/${route}/${chain}`, JSON.stringify({ jsonrpc: '2.0', id: 1, method, params })],
    );
  for (const route of ROUTES) {
    for (const chain of CHAINS) {
      const no = await call(route, chain, 'eth_sendRawTransaction', ['0x']);
      check(no.status === 200 && no.body.error?.code === -32601, `${route}/${chain} refuses another method: ${JSON.stringify(no)}`);
      const est = await call(route, chain, 'eth_estimateUserOperationGas', [OP, ENTRY_POINT]);
      // No such account, so the service refuses it, in its own words rather
      // than one of the route's (packages/lib/src/passkeyRelayPolicy.ts).
      const why = est.body?.error?.message;
      const own = /this route|^the operation|no usable answer/.test(why ?? '');
      check(est.status === 200 && (est.body.result !== undefined || (why !== undefined && !own)), `${route}/${chain} reaches the relay service: ${JSON.stringify(est)}`);
    }
  }
}

async function create(p) {
  const cdp = await p.context().newCDPSession(p);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  await p.goto(new URL('/wallet-keys', BASE).href);
  await p.getByTestId('wallet-keys-passkey').click();
  const dialog = p.getByTestId('passkey-dialog');
  await dialog.getByTestId('passkey-create').click();
  await dialog.getByTestId('passkey-choice-alone').check();
  await dialog.getByTestId('passkey-weak-tick').check();
  await dialog.getByTestId('passkey-make').click();
  const address = await dialog.getByTestId('passkey-fund-address').textContent({ timeout: 60_000 });
  console.log(`send test coin to ${address} (waiting up to 20 minutes)\n${await dialog.innerText()}`);
  await p.waitForFunction(() => !document.querySelector('[data-testid="passkey-deploy"]')?.disabled, undefined, { timeout: 1_200_000 });
  await dialog.getByTestId('passkey-deploy').click();
  const confirm = p.getByTestId('passkey-confirm');
  await confirm.getByTestId('passkey-confirm-cost').waitFor();
  console.log(await confirm.innerText());
  await p.screenshot({ path: `${OUT}/live-passkey-confirm.png` });
  await confirm.getByTestId('passkey-confirm-approve').click();
  const ready = dialog.getByText('Your passkey account is ready.');
  const self = confirm.getByTestId('passkey-self-send-data');
  await ready.or(self).first().waitFor({ timeout: 300_000 });
  check(await ready.isVisible(), 'the relay put the first step on chain (no ordinary wallet asked for)');
  await p.screenshot({ path: `${OUT}/live-passkey-ready.png` });
}

(async () => {
  const b = await chromium.launch();
  const p = await b.newPage();
  await p.goto(BASE, { waitUntil: 'domcontentloaded' });
  await routes(p);
  if (process.env.CREATE === '1') await create(p);
  await b.close();
  process.exitCode = bad === 0 ? 0 : 1;
})();
