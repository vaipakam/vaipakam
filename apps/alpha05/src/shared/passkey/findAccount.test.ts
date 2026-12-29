import { describe, expect, it, vi } from 'vitest';
import type { AccountCheck } from '../../chain/passkey/accountCheck';

const answers = vi.hoisted(() => ({ list: [] as unknown[] }));
vi.mock('../../chain/passkey/accountCheck', () => ({ checkAccount: () => Promise.resolve(answers.list.shift()) }));
vi.mock('../../chain/passkey/credential', async (orig) => ({
  ...(await orig<object>()),
  candidatePlans: () => [1n, 2n].map((x) => ({ key: { x, y: 1n }, salt: 1n, second: null })),
}));
const { findAccount } = await import('./setup');

const no = (why: string) => ({ ok: false, refusal: { why, detail: '' } }) as unknown as AccountCheck;
const find = (...a: AccountCheck[]) => {
  answers.list = a;
  return findAccount({} as never, {} as never);
};

describe('findAccount', () => {
  it('says absent only when every candidate was read and is empty', async () => {
    expect(await find(no('no-account'), no('no-account'))).toEqual({ kind: 'absent' });
  });
  it('says unreadable when one candidate could not be read, whatever the other says', async () => {
    for (const other of ['no-account', 'proxy-code']) {
      expect(await find(no('unreadable'), no(other))).toEqual({ kind: 'unreadable' });
      expect(await find(no(other), no('unreadable'))).toEqual({ kind: 'unreadable' });
    }
  });
  it('takes a match beside an unread candidate', async () => {
    expect(await find(no('unreadable'), { ok: true })).toMatchObject({ kind: 'match', plan: { key: { x: 2n } } });
  });
  it('names why an account that is there is not used', async () => {
    expect(await find(no('no-account'), no('owners'))).toEqual({ kind: 'not-ours', why: 'owners' });
  });
});
