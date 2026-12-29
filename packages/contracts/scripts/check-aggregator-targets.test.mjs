import test from 'node:test';
import assert from 'node:assert/strict';
import { checkTargets, exitCode } from '../../../contracts/script/check-aggregator-targets.mjs';

const HOLDER = '0x0000000000001fF3684f28c67538d4D072C22734';
const ROUTER = '0x111111125421cA6dc452d289314280a0f8842A65';
const SETTLER = `0x${'5e'.repeat(20)}`;
const ADAPTERS = { ZeroEx: `0x${'a1'.repeat(20)}`, OneInch: `0x${'a2'.repeat(20)}`, UniswapV3: `0x${'a3'.repeat(20)}` };
const KEYS = { ZEROEX_API_KEY: 'zero-secret', ONEINCH_API_KEY: 'one-secret' };
const ASK = { rpc: 'https://rpc.invalid/rpc-secret', diamond: `0x${'d1'.repeat(20)}`, sell: `0x${'01'.repeat(20)}`, buy: `0x${'02'.repeat(20)}`, amount: '1000' };

const pad = (h) => h.replace(/^0x/, '').toLowerCase().padStart(64, '0');
const num = (n) => pad(BigInt(n).toString(16));
const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });

/** A chain with one adapter per name in `names`, and the venues' answers. */
function world({ names = Object.keys(ADAPTERS), venue = { ZeroEx: HOLDER, OneInch: ROUTER }, zeroEx, oneInch } = {}) {
  const asked = [];
  const fetchFn = async (url, init = {}) => {
    const u = String(url);
    if (u === ASK.rpc) {
      const { method, params } = JSON.parse(init.body);
      if (method === 'eth_chainId') return json({ result: '0x2105' });
      const { to, data } = params[0];
      if (data === '0x512c87c8') return json({ result: `0x${num(32)}${num(names.length)}${names.map((n) => pad(ADAPTERS[n])).join('')}` });
      const name = Object.keys(ADAPTERS).find((n) => ADAPTERS[n] === to);
      if (data === '0xba286578') return json({ result: `0x${num(32)}${num(name.length)}${Buffer.from(name).toString('hex').padEnd(64, '0')}` });
      return json(venue[name] ? { result: `0x${pad(venue[name])}` } : { error: { code: 3 } });
    }
    asked.push({ url: new URL(u), headers: init.headers });
    return u.startsWith('https://api.0x.org/')
      ? (zeroEx ?? json({ transaction: { to: HOLDER }, allowanceTarget: HOLDER }))
      : (oneInch ?? json({ tx: { to: ROUTER } }));
  };
  return { fetchFn, asked };
}

test('adapters whose venue the live quotes name agree, and an on-chain venue is not asked', async () => {
  const { fetchFn, asked } = world();
  const rows = await checkTargets(ASK, KEYS, fetchFn);
  assert.deepEqual(rows.map((r) => [r.name, r.state]), [['ZeroEx', 'agrees'], ['OneInch', 'agrees']]);
  assert.equal(exitCode(rows), 0);
  assert.equal(asked[0].url.pathname, '/swap/allowance-holder/quote', 'the kind of quote the keeper asks for');
  assert.equal(asked[0].url.searchParams.get('taker'), ADAPTERS.ZeroEx, 'the adapter is the taker');
  assert.equal(asked[0].url.searchParams.get('chainId'), '8453');
});

test('a quote that names another call or allowance target differs', async () => {
  for (const body of [{ transaction: { to: SETTLER }, allowanceTarget: HOLDER }, { transaction: { to: HOLDER }, allowanceTarget: SETTLER }]) {
    const rows = await checkTargets(ASK, KEYS, world({ zeroEx: json(body) }).fetchFn);
    assert.equal(rows[0].state, 'differs');
    assert.match(rows[0].detail, new RegExp(SETTLER));
    assert.equal(exitCode(rows), 1);
  }
});

test('what could not be read is unknown, never agreement', async () => {
  const cases = [
    [{ zeroEx: json({}, 429) }, KEYS, /HTTP 429/],
    [{ zeroEx: json({}) }, KEYS, /no call target/],
    [{ zeroEx: json({ transaction: { to: HOLDER } }) }, KEYS, /no allowance target/],
    [{ venue: { OneInch: ROUTER } }, KEYS, /eth_call: refused/],
    [{}, { ONEINCH_API_KEY: 'one-secret' }, /ZEROEX_API_KEY is not set/],
  ];
  for (const [w, keys, why] of cases) {
    const rows = await checkTargets(ASK, keys, world(w).fetchFn);
    assert.equal(rows[0].state, 'unknown');
    assert.match(rows[0].detail, why);
    assert.equal(rows[1].state, 'agrees', 'the other adapter is still checked');
    assert.equal(exitCode(rows), 2);
  }
  assert.equal(exitCode(await checkTargets(ASK, KEYS, world({ names: ['UniswapV3'] }).fetchFn)), 2, 'none registered');
});

test('no key and no RPC URL ever reaches the output', async () => {
  const bad = async (url) => { throw new Error(`failed ${url} zero-secret`); };
  await assert.rejects(checkTargets(ASK, KEYS, bad), (e) => !/secret/.test(e.message));
  const rows = await checkTargets(ASK, KEYS, world({ zeroEx: { ok: true, json: () => bad('zero-secret') } }).fetchFn);
  assert.doesNotMatch(JSON.stringify(rows), /secret/);
});
