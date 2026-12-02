/**
 * #4203 — the passkey account as a wagmi connector (`id: 'passkey'`).
 *
 * It connects only to an account this device has set up or found (the
 * record in `store.ts`); setting one up is the setup screen's job. Every
 * step it sends or signs goes through `createPasskeyProvider`, which checks
 * the account on the chain first and shows the step before the passkey is
 * asked.
 *
 * The second signer of choice 3 is the browser's own wallet (EIP-1193 on
 * `window.ethereum`), asked only for the account it is.
 */
import { createConnector } from 'wagmi';
import { createPublicClient, createWalletClient, custom, getAddress, type Chain, type EIP1193Provider, type PublicClient } from 'viem';
import { assertPasskey } from './credential';
import { bundlerRoutes } from './bundler';
import { createPasskeyProvider, PasskeyRefusal, type PasskeyProvider, type SecondSigner } from './provider';
import { readRecord } from './store';
import { isMainnetChain, rpcProxyOrigin } from '../endpoints';
import { PASSKEY_CONNECTOR_ID } from './id';

export { PASSKEY_CONNECTOR_ID };

type Address = `0x${string}`;

export async function injectedSecond(expected: Address): Promise<SecondSigner> {
  const eth = (globalThis as { ethereum?: EIP1193Provider }).ethereum;
  if (!eth) throw new PasskeyRefusal('This account’s second signer is a browser wallet, and none is open in this browser.');
  const accounts = (await eth.request({ method: 'eth_requestAccounts' })) as string[];
  const match = accounts.find((a) => a.toLowerCase() === expected.toLowerCase());
  if (!match) throw new PasskeyRefusal('The browser wallet does not hold this account’s second signer.');
  const wallet = createWalletClient({ account: getAddress(match), transport: custom(eth) });
  return { address: getAddress(match), signTypedData: (td) => wallet.signTypedData({ ...(td as object), account: getAddress(match) } as never) };
}

export function passkeyConnector() {
  return createConnector<PasskeyProvider>((config) => {
    // A reload starts on the network the account was last used on, not the
    // app's default, where an account created elsewhere does not exist.
    const saved = readRecord()?.chainId;
    let chainId = saved !== undefined && config.chains.some((c) => c.id === saved) ? saved : config.chains[0].id;
    let provider: PasskeyProvider | null = null;
    const clients = new Map<number, PublicClient>();
    const chainOf = (id: number): Chain | undefined => config.chains.find((c) => c.id === id);

    function client(id: number): PublicClient {
      let c = clients.get(id);
      if (!c) {
        const chain = chainOf(id);
        const transport = config.transports?.[id];
        if (!chain || !transport) throw new PasskeyRefusal(`No network client for chain ${id}.`);
        c = createPublicClient({ chain, transport }) as PublicClient;
        clients.set(id, c);
      }
      return c;
    }

    function build(): PasskeyProvider {
      const record = readRecord();
      if (record === null) throw new PasskeyRefusal('No passkey account is set up on this device.', 4100);
      return createPasskeyProvider({
        record,
        chainId: () => chainId,
        setChainId: (id) => {
          chainId = id;
          config.emitter.emit('change', { chainId: id });
        },
        supported: (id) => chainOf(id) !== undefined,
        client,
        routes: (id) => bundlerRoutes(id, import.meta.env.VITE_PASSKEY_BUNDLERS, rpcProxyOrigin(import.meta.env), isMainnetChain(id)),
        passkey: async (challenge) => (await assertPasskey(challenge, record.credentialId)).signature,
        second: () => injectedSecond(record.second ?? '0x'),
      });
    }

    return {
      id: PASSKEY_CONNECTOR_ID,
      name: 'Passkey',
      type: 'passkey',
      async connect(params) {
        provider = build();
        // Always through the switch, which checks the account on that
        // network's chain (C3) before anything else: a saved record is never
        // reported connected on its say-so, even on the current network.
        const remembered = readRecord()?.chainId;
        const target = params?.chainId ?? (remembered !== undefined && chainOf(remembered) ? remembered : chainId);
        try {
          await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: `0x${target.toString(16)}` }] });
        } catch (e) {
          provider = null;
          throw e;
        }
        const accounts = (await provider.request({ method: 'eth_accounts' })) as Address[];
        return { accounts: accounts as never, chainId };
      },
      async disconnect() {
        provider = null;
      },
      async getAccounts() {
        const r = readRecord();
        return r === null ? [] : [r.account];
      },
      async getChainId() {
        return chainId;
      },
      async getProvider() {
        if (provider === null) provider = build();
        return provider;
      },
      async isAuthorized() {
        return readRecord() !== null;
      },
      async switchChain({ chainId: id }) {
        const p = await this.getProvider();
        await p.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: `0x${id.toString(16)}` }] });
        return chainOf(id)!;
      },
      onAccountsChanged() {},
      onChainChanged(id) {
        chainId = Number(id);
        config.emitter.emit('change', { chainId });
      },
      onDisconnect() {
        config.emitter.emit('disconnect');
      },
    };
  });
}
