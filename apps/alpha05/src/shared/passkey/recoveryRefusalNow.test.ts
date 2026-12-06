import { describe, expect, it, vi } from 'vitest';
import { PINNED } from '../../chain/passkey/published';

// Codex #4235: the refusal is read again right before a recovery step is
// sent, from the chain, for a connected passkey account only.
const state = vi.hoisted(() => ({
  connector: 'passkey' as string,
  owners: [] as string[],
}));
const ACCOUNT = '0x1111111111111111111111111111111111111111';
const W = '0x6666666666666666666666666666666666666666';
vi.mock('wagmi/actions', () => ({
  getAccount: vi.fn(() => ({ connector: { id: state.connector }, chainId: 84532, address: ACCOUNT })),
  getPublicClient: vi.fn(() => ({
    getCode: async ({ address }: { address: string }) => (address.toLowerCase() === ACCOUNT ? '0x6080' : '0x'),
    readContract: async ({ functionName }: { functionName: string }) => (functionName === 'getOwners' ? state.owners : { x: 0n, y: 0n, verifiers: 0n }),
  })),
}));
vi.mock('../../chain/passkey/store', async (orig) => ({
  ...(await orig<typeof import('../../chain/passkey/store')>()),
  readRecord: () => ({ account: ACCOUNT, credentialId: 'c', key: { x: '1', y: '2' }, salt: '3', second: null, chainId: 84532 }),
  planOf: () => ({ key: { x: 1n, y: 2n }, salt: 3n, second: null }),
}));

const { passkeyRecoveryRefusalNow } = await import('./usePasskeyRecoveryRefusal');

describe('the recovery address read again before the send (#4223)', () => {
  it('refuses an owner added after the review opened', async () => {
    state.owners = [PINNED.sharedSigner.address];
    expect(await passkeyRecoveryRefusalNow({} as never, W)).toBeNull();
    state.owners = [PINNED.sharedSigner.address, W];
    expect(await passkeyRecoveryRefusalNow({} as never, W)).toBe('is-owner');
  });
  it('reads nothing for a wallet that is not a passkey account', async () => {
    state.connector = 'injected';
    expect(await passkeyRecoveryRefusalNow({} as never, W)).toBeNull();
    state.connector = 'passkey';
  });
});
