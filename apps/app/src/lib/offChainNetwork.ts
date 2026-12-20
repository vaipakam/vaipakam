/**
 * #4431 — the app's one door to the network for everything that is not a
 * chain read (Security's root rule A on #4636).
 *
 * Our own services (the indexer, the agent and its sockets), the token
 * check and the Safe message service are reached only through these two
 * functions. In the chain-only copy both refuse: the copy reads the chain
 * through the wallet (`chain/readTransport.ts`) and nothing else, so a
 * service a future change reaches is refused here by name instead of being
 * left to the page policy alone. Every caller already treats a failed
 * request as "not known" (a service figure shown as unknown, a Safe
 * approval read again from the chain), so a refusal reads the same way.
 *
 * `transportRule.test.ts` fails on a `fetch`, socket or beacon anywhere
 * else in the code the copy can reach.
 */

/** A request the chain-only copy does not make. */
export class OffChainRequestRefused extends Error {
  constructor() {
    super('This copy reads only the chain, through your wallet; it makes no other request.');
    this.name = 'OffChainRequestRefused';
  }
}

/** `fetch`, refused in the chain-only copy. */
export function offChainFetch(input: string, init?: RequestInit): Promise<Response> {
  if (__CHAIN_ONLY__) return Promise.reject(new OffChainRequestRefused());
  return fetch(input, init);
}

/** `new WebSocket`, refused in the chain-only copy (it throws, as the constructor can). */
export function offChainSocket(url: string): WebSocket {
  if (__CHAIN_ONLY__) throw new OffChainRequestRefused();
  return new WebSocket(url);
}
