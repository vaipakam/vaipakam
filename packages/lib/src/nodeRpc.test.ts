import { describe, expect, it } from 'vitest';
import { jsonRpc, reverted, RpcFailure, StatedFailure, statedText, stateGone } from './nodeRpc';

const MARK = 'MARKER-7f3a';
const answering = (body: unknown, status = 200) =>
  jsonRpc(`https://node.example/v2/${MARK}`, { fetch: (async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status })) as unknown as typeof fetch });
const failure = async (body: unknown, status = 200): Promise<RpcFailure> => {
  const e = await answering(body, status).call('eth_call', []).catch((x: unknown) => x);
  expect(e).toBeInstanceOf(RpcFailure);
  return e as RpcFailure;
};
/** Everything a caller could write from a failure. */
const everything = (e: Error) => [e.message, e.stack, String(e), JSON.stringify(e), JSON.stringify(Object.getOwnPropertyDescriptors(e)), statedText(e)].join('\n');

describe('what a node failure says', () => {
  it.each([
    ['a bare word', `unauthorized: ${MARK}`],
    ['a relative path', `no route for /v2/${MARK}`],
    ['a query', `denied for ?apikey=${MARK}`],
    ['a whole address', `denied at https://node.example/v2/${MARK}`],
    ['a pruned block', `missing trie node ${MARK}`],
    ['a rate limit', `rate limit exceeded for ${MARK}`],
    ['a revert', `execution reverted: ${MARK}`],
  ])('repeats none of the node text (%s)', async (_what, message) => {
    const e = await failure({ error: { code: -32000, message, data: message } });
    expect(everything(e)).not.toContain(MARK);
    expect(e.cause).toBeUndefined();
  });

  it.each([
    ['not JSON', `<html>${MARK}</html>`, 200],
    ['a refused status', { note: MARK }, 401],
    ['a server error', MARK, 503],
  ] as const)('repeats none of the body (%s)', async (_what, body, status) => {
    expect(everything(await failure(body, status))).not.toContain(MARK);
  });

  it('repeats nothing of a request that did not go out', async () => {
    const rpc = jsonRpc(`https://node.example/${MARK}`, {
      fetch: (async () => {
        throw new TypeError(`Failed to parse URL from ${MARK}`);
      }) as unknown as typeof fetch,
    });
    const e = (await rpc.call('eth_call', []).catch((x: unknown) => x)) as RpcFailure;
    expect(everything(e)).not.toContain(MARK);
    expect(e.message).toBe('eth_call: the node did not answer');
  });

  it('names the read, our category and the code', async () => {
    const e = await failure({ error: { code: -32601, message: 'the method does not exist' } });
    expect(e.message).toBe('eth_call: the node refused the request (code -32601)');
    expect(e.within('getLoanDetails').message).toBe('getLoanDetails: eth_call: the node refused the request (code -32601)');
    expect((await failure({}, 401)).message).toBe('eth_call: the node refused the request (HTTP 401)');
  });

  it('takes only a number of code size for a code', async () => {
    expect((await failure({ error: { code: 123456789012, message: 'x' } })).code).toBeNull();
    expect((await failure({ error: { code: MARK, message: 'x' } })).message).toBe('eth_call: the node refused the request');
  });
});

describe('how a node failure is told apart', () => {
  it.each([
    [-32000, 'missing trie node abc', 'state-gone', 'refused'],
    [-32000, 'header not found', 'state-gone', 'refused'],
    [3, 'execution reverted', 'reverted', 'refused'],
    [-32000, 'execution reverted', 'reverted', 'refused'],
    [-32601, 'the method does not exist', 'other', 'refused'],
    [-32005, 'limit', 'rate-limited', 'transient'],
    [-32000, 'Too Many Requests', 'rate-limited', 'transient'],
    [-32000, 'temporarily unavailable', 'try-later', 'transient'],
  ] as const)('%s %s', async (code, message, category, kind) => {
    const e = await failure({ error: { code, message } });
    expect([e.category, e.kind]).toEqual([category, kind]);
    expect(stateGone(e)).toBe(category === 'state-gone');
    expect(reverted(e)).toBe(category === 'reverted');
    expect([stateGone(e.within('f')), e.within('f').kind]).toEqual([category === 'state-gone', kind]);
  });

  it.each(['try again', 'timeout', 'temporarily closed', 'rate limit', 'too many requests', 'missing trie node', 'header not found', 'unknown block'])(
    'a revert is a revert whatever its own words are (%s)',
    async (words) => {
      for (const error of [
        { code: 3, message: `execution reverted: ${words}` },
        { code: 3, message: words },
        { code: -32000, message: `execution reverted: ${words}` },
        { code: -32005, message: `Execution reverted: ${words}` },
        { code: -32000, message: `err: execution reverted: ${words}` },
        { code: -32603, message: `VM Exception while processing transaction: reverted with reason string '${words}'` },
        { code: -32000, message: words, data: '0x08c379a0' },
      ]) {
        const e = await failure({ error });
        expect([e.category, e.kind], JSON.stringify(error)).toEqual(['reverted', 'refused']);
      }
      // The same words from the node about itself keep their own category.
      expect((await failure({ error: { code: -32000, message: words } })).category).not.toBe('reverted');
      expect((await failure({ error: { code: -32000, message: words, data: '0x' } })).category).not.toBe('reverted');
    },
  );

  it('keeps revert data, and only as hex', async () => {
    expect((await failure({ error: { code: 3, message: 'execution reverted', data: '0xAB12' } })).data).toBe('0xAB12');
    expect((await failure({ error: { code: 3, message: 'execution reverted', data: 'no' } })).data).toBeUndefined();
  });
});

describe('what may be written about any error', () => {
  it('says a stated failure and only names any other', () => {
    expect(statedText(new StatedFailure('no deployment record'))).toBe('no deployment record');
    let e: unknown;
    try {
      BigInt(MARK);
    } catch (x) {
      e = x;
    }
    expect(statedText(e)).toMatch(/^unexpected SyntaxError( at [\w.-]+:\d+)?$/);
    expect(statedText(new Error(`one\n    at ${MARK}.ts:1:1`))).not.toContain(MARK);
    expect(statedText(MARK)).toBe('unexpected failure');
  });

  it('reads no stack line longer than 300 characters', () => {
    const withStack = (...lines: string[]) => Object.assign(new Error('m'), { stack: ['Error: m', ...lines].join('\n') });
    // One 100,000-character word: the pattern alone takes seconds on it.
    const long = `    at ${'a'.repeat(100_000)}`;
    const from = performance.now();
    expect(statedText(withStack(long))).toBe('unexpected Error');
    expect(performance.now() - from).toBeLessThan(1_000);
    // The next line still names the place, and an ordinary line reads as before.
    expect(statedText(withStack(long, '    at run (/srv/keeper/tick.ts:42:7)'))).toBe('unexpected Error at tick.ts:42');
    // A line at the limit is read, one past it is not.
    const place = ' (/srv/tick.ts:42:7)';
    const upTo = (n: number) => `    at ${'x'.repeat(n - 7 - place.length)}${place}`;
    expect(upTo(300)).toHaveLength(300);
    expect(statedText(withStack(upTo(300)))).toBe('unexpected Error at tick.ts:42');
    expect(statedText(withStack(upTo(301)))).toBe('unexpected Error');
  });
});
