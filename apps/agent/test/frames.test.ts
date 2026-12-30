/**
 * The active-loans card says what it knows: a network that could not be
 * read is named, and never counted as one with no loans.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { decodeFunctionData, encodeFunctionResult, toFunctionSelector, type Abi, type Hex } from 'viem';
import { ForcedSalePreviewFacetABI } from '@vaipakam/contracts/abis';
import { getDeployedNetworks, type Env } from '../src/env';
import {
  handleActiveLoansFrameImage,
  handleActiveLoansFramePost,
  loansWords,
  summariseLoans,
  type NetworkLoans,
} from '../src/frames';

const WALLET = `0x${'ab'.repeat(20)}`;
const HEALTH = toFunctionSelector('calculateHealthFactor(uint256)');
const HEALTH_READ = toFunctionSelector((ForcedSalePreviewFacetABI as Abi).find((e) => e.type === 'function' && e.name === 'previewAsCloseOut') as never);
const word = (n: bigint) => n.toString(16).padStart(64, '0');

/** What each RPC origin answers: loan ids, or 'down'. A loan id of 9 has
 *  no Health Factor. */
function stubRpc(answers: Record<string, bigint[] | 'down'>) {
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const answer = answers[new URL(url).host];
    if (answer === undefined || answer === 'down') return new Response('no', { status: 400 });
    const body = JSON.parse(String(init?.body)) as { id: number; params: [{ data: string }] };
    const data = body.params[0].data;
    if (data.startsWith(HEALTH_READ)) {
      const { args } = decodeFunctionData({ abi: ForcedSalePreviewFacetABI as Abi, data: data as Hex });
      const out = (args![0] as { id: bigint }[]).map(({ id }) =>
        id === 9n
          ? { ok: false, view_: HEALTH, data: '0x1fb202b3' }
          : { ok: true, view_: HEALTH, data: `0x${word(2n * 10n ** 18n)}` },
      );
      const result = encodeFunctionResult({ abi: ForcedSalePreviewFacetABI as Abi, functionName: 'previewAsCloseOut', result: out });
      return Response.json({ jsonrpc: '2.0', id: body.id, result });
    }
    const result = `0x${word(32n)}${word(BigInt(answer.length))}${answer.map(word).join('')}`;
    return Response.json({ jsonrpc: '2.0', id: body.id, result });
  });
}

/** The networks the build is deployed to, each with its own RPC host. */
const RPC_VARS: Record<number, keyof Env> = {
  84532: 'RPC_BASE_SEPOLIA',
  421614: 'RPC_ARB_SEPOLIA',
  97: 'RPC_BNB_TESTNET',
  11155111: 'RPC_SEPOLIA',
  11155420: 'RPC_OP_SEPOLIA',
};
const networks = getDeployedNetworks({} as Env);
const host = (id: number) => `rpc-${id}.test`;
const envFor = (ids: number[]): Env =>
  ({
    FRONTEND_ORIGIN: 'https://app.example',
    ...Object.fromEntries(ids.map((id) => [RPC_VARS[id], `https://${host(id)}`])),
  }) as unknown as Env;

async function card(env: Env) {
  const res = await handleActiveLoansFramePost(
    new Request('https://agent.example/frames/active-loans', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ untrustedData: { inputText: WALLET } }),
    }),
    env,
  );
  const html = await res.text();
  const image = /og:image" content="([^"]+)"/.exec(html)![1]!.replaceAll('&amp;', '&');
  const svg = await handleActiveLoansFrameImage(new Request(image), env).text();
  return { html, svg };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the active-loans card', () => {
  const ids = networks.map((n) => n.id);

  it('covers at least two networks here, so a partial answer is a real case', () => {
    expect(ids.length).toBeGreaterThan(1);
    for (const id of ids) expect(RPC_VARS[id]).toBeDefined();
  });

  it('says "No active loans" only when every network was read', async () => {
    stubRpc(Object.fromEntries(ids.map((id) => [host(id), []])));
    const { html, svg } = await card(envFor(ids));
    expect(html).toContain('No active loans. This wallet has no open Vaipakam positions.');
    expect(svg).toContain('>No active loans<');
    expect(html).toContain('content="Open Vaipakam"');
  });

  it('names a network that did not answer, in the text and the image', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const [down, ...up] = networks;
    stubRpc({ [host(down!.id)]: 'down', ...Object.fromEntries(up.map((n) => [host(n.id), []])) });
    const { html, svg } = await card(envFor(ids));
    for (const text of [html, svg]) {
      expect(text).toContain('No active loans on the networks read');
      expect(text).toContain(`Not read: ${down!.name}`);
      expect(text).not.toContain('has no open Vaipakam positions');
    }
    // The next step reads the networks again.
    expect(html).toContain('See these positions');
  });

  it('names a network this service has no way to read', async () => {
    const [missing, ...up] = networks;
    stubRpc(Object.fromEntries(up.map((n) => [host(n.id), [1n, 9n]])));
    const { html, svg } = await card(envFor(up.map((n) => n.id)));
    for (const text of [html, svg]) {
      expect(text).toContain(`At least ${up.length * 2} active loans`);
      expect(text).toContain(`Not read: ${missing!.name}`);
      expect(text).toContain('Lowest Health Factor read: 2.00');
      expect(text).toContain(`${up.length} of them gave no Health Factor`);
    }
  });

  it('gives no figure, and names every network, when none could be read', async () => {
    const { html, svg } = await card(envFor([]));
    for (const text of [html, svg]) {
      expect(text).toMatch(/Couldn('|&#39;)t check this wallet/);
      expect(text).not.toContain('active loans on');
      expect(text).not.toContain('No active loans');
      // The picture wraps its lines, so it is read as one run of words.
      const words = text === svg ? [...svg.matchAll(/>([^<]+)<\/text>/g)].map((m) => m[1]).join(' ') : text;
      for (const n of networks) expect(words).toContain(n.name);
    }
  });

  it('an image address that states no network result is not drawn as "no loans"', async () => {
    const svg = await handleActiveLoansFrameImage(
      new Request(`https://agent.example/frames/active-loans/image?state=result&addr=${WALLET}&count=0`),
      {} as Env,
    ).text();
    expect(svg).not.toContain('No active loans');
    expect(svg).toContain('This card is out of date.');
  });
});

describe('the words for a summary', () => {
  const read = (chain: string, count: number): NetworkLoans => ({ chain, read: true, count, lowestHf: null, withoutHf: 0 });
  it('counts in the singular and the plural', () => {
    expect(loansWords(summariseLoans([read('A', 1)])).headline).toBe('1 active loan');
    expect(loansWords(summariseLoans([read('A', 1), read('B', 2)])).headline).toBe('3 active loans');
  });
  it('writes every unread network in the image, however many there are', async () => {
    const names = networks.map((n) => n.name);
    const q = new URLSearchParams({ state: 'result', addr: WALLET, count: '0', withoutHf: '0', nothingRead: '0', unread: names.join('|') });
    const svg = await handleActiveLoansFrameImage(new Request(`https://agent.example/i?${q}`), {} as Env).text();
    const text = [...svg.matchAll(/>([^<]+)<\/text>/g)].map((m) => m[1]).join(' ');
    for (const n of names) expect(text).toContain(n);
  });
});

describe('the picture draws only its own words', () => {
  const words = 'Send funds to 0xdead';
  const [first] = networks;
  const good = { state: 'result', addr: WALLET, count: '1', withoutHf: '0', nothingRead: '0', unread: '', breakdown: `${first!.name}:1` };
  const draw = (q: Record<string, string>) =>
    handleActiveLoansFrameImage(new Request(`https://agent.example/i?${new URLSearchParams(q)}`), {} as Env).text();

  it('draws a card made of our networks', async () => {
    expect(await draw(good)).toContain(`${first!.name}: 1 loan`);
  });
  it.each([
    ['an unread network', { unread: words }],
    ['a network with loans', { breakdown: `${words}:1` }],
    ['a network named twice', { unread: first!.name }],
    ['a network with no count', { breakdown: first!.name }],
    ['the wallet', { addr: words }],
  ])('refuses the whole card for %s that is not ours', async (_what, change) => {
    const svg = await draw({ ...good, ...change });
    expect(svg).not.toContain('Send');
    expect(svg).toContain('This card is out of date.');
  });
  it('an error card says one of its own sentences, whatever the address says', async () => {
    const svg = await draw({ state: 'error', err: words });
    expect(svg).not.toContain('Send');
    expect(await draw({ state: 'error', err: 'toString' })).toContain('This card is out of date.');
    expect(await draw({ state: 'error', err: 'address' })).toContain('Address must be');
  });
});
