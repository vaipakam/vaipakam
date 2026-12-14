import { describe, expect, it } from 'vitest';
import { parseRemembered, recallIds, rememberedRaw, rememberIds, rememberKey, REMEMBER_MAX, subscribeRemembered, withRemembered, type RememberScope } from './rememberedIds';

const scope: RememberScope = { kind: 'sold', chainId: 84532, diamond: '0x00000000000000000000000000000000000000AA', wallet: '0x00000000000000000000000000000000000000Bb' };

function memory(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
  };
}

describe('numbers this browser remembers', () => {
  it('keys by kind, network, Diamond and wallet, under the app’s own prefix', () => {
    expect(rememberKey(scope)).toBe('alpha05.seen.v1:sold:84532:0x00000000000000000000000000000000000000aa:0x00000000000000000000000000000000000000bb');
    expect(rememberKey({ ...scope, kind: 'borrowing' })).not.toBe(rememberKey(scope));
  });

  it('reads back only whole numbers above zero, once each', () => {
    expect(parseRemembered(null)).toEqual([]);
    expect(parseRemembered('not json')).toEqual([]);
    expect(parseRemembered('{"a":1}')).toEqual([]);
    expect(parseRemembered('["3","0","-1","x","3",4,"05","12"]')).toEqual([3n, 12n]);
  });

  it('moves a number seen again to the newest end and drops the oldest past the cap', () => {
    expect(withRemembered([1n, 2n, 3n], [2n, 9n])).toEqual([1n, 3n, 2n, 9n]);
    const full = Array.from({ length: REMEMBER_MAX }, (_, i) => BigInt(i + 1));
    const next = withRemembered(full, [999n]);
    expect(next.length).toBe(REMEMBER_MAX);
    expect(next[0]).toBe(2n);
    expect(next.at(-1)).toBe(999n);
  });

  it('keeps and recalls per scope, and writes nothing when nothing is new', () => {
    const store = memory();
    rememberIds(scope, [7n, 3n], store);
    expect(recallIds(scope, store)).toEqual([7n, 3n]);
    expect(recallIds({ ...scope, chainId: 1 }, store)).toEqual([]);
    let writes = 0;
    const counting = { ...store, setItem: (k: string, v: string) => (writes++, store.setItem(k, v)) } as Storage;
    rememberIds(scope, [3n], counting);
    expect(writes).toBe(0);
  });

  it('remembers nothing, and fails nothing, where the browser refuses storage', () => {
    const refusing = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } } as unknown as Storage;
    expect(() => rememberIds(scope, [1n], refusing)).not.toThrow();
    expect(recallIds(scope, refusing)).toEqual([]);
    expect(recallIds(scope, null)).toEqual([]);
  });

  it('tells a reader when a number is remembered during the outage, and only when one is new', () => {
    const store = memory();
    let calls = 0;
    const stop = subscribeRemembered(() => void calls++);
    rememberIds(scope, [7n], store);
    expect(calls).toBe(1);
    expect(parseRemembered(rememberedRaw(scope, store))).toEqual([7n]);
    rememberIds(scope, [7n], store);
    expect(calls).toBe(1);
    stop();
    rememberIds(scope, [8n], store);
    expect(calls).toBe(1);
  });
});
