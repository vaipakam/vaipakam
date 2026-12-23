/**
 * What the passkey relay route of the RPC proxy forwards (#4216), stated once
 * for the Worker (`apps/rpc-proxy`) and the app that builds the request
 * (`apps/alpha05/src/chain/passkey/bundler.ts`).
 *
 * A passkey account's step is an ERC-4337 operation the account has signed. A
 * relay service puts it on chain and is repaid from the account's own
 * balance, inside the caps the signature covers. The route is
 * `POST /bundler/<route>/<chainId>` and it forwards two methods only: the gas
 * estimate and the send. It holds the service's key; the caller sees the
 * route's name, never the service's.
 *
 * This is the one write path of a proxy that is otherwise read-only, so its
 * request is a closed shape: one call (never a batch), to the one EntryPoint
 * the app is pinned to, with exactly the fields an unsponsored operation has.
 * A paymaster field is refused: the service bills sponsorship to whoever owns
 * the key, and the account pays its own network fee here.
 */
import { RPC_PROXY_CHAINS, type RpcCallCheck } from './rpcProxyPolicy';

/** The relay routes a build may name in `VITE_PASSKEY_BUNDLERS`. Neutral on
 *  purpose: which service answers a route is the secret behind it, so it can
 *  change without a new build. */
export const PASSKEY_RELAY_ROUTES = ['one', 'two'] as const;
export type PasskeyRelayRoute = (typeof PASSKEY_RELAY_ROUTES)[number];

/** The Secrets Store name holding a route's URL on a chain, or `null` when
 *  the route or the chain is not one the proxy serves. */
export function passkeyRelaySecret(route: string, chainId: number): string | null {
  if (!(PASSKEY_RELAY_ROUTES as readonly string[]).includes(route)) return null;
  const chain = RPC_PROXY_CHAINS[chainId];
  return chain === undefined ? null : `PASSKEY_RELAY_${route.toUpperCase()}_${chain.slice('RPC_PROXY_'.length)}`;
}

/** The EntryPoint (v0.7) every operation is sent to; the same address on
 *  every chain. The app's own pin is checked against it by a test there. */
export const PASSKEY_ENTRY_POINT = '0x0000000071727De22E5E9d8BAf0edAc6f37da032';

/** Largest request body the route reads: an operation's calldata with its
 *  signature, well above any step the app builds. */
export const PASSKEY_RELAY_MAX_BODY_BYTES = 128 * 1024;

/** Largest answer the route reads from a relay service. */
export const PASSKEY_RELAY_MAX_UPSTREAM_BYTES = 64 * 1024;

export type PasskeyRelayMethod = 'eth_estimateUserOperationGas' | 'eth_sendUserOperation';

const ADDRESS = /^0x[0-9a-f]{40}$/i;
const HASH = /^0x[0-9a-f]{64}$/i;
const BYTES = /^0x(?:[0-9a-f]{2})*$/i;
/** A number of at most 32 bytes. */
const NUMBER = /^0x[0-9a-f]{1,64}$/i;

const FIELDS: Readonly<Record<string, RegExp>> = {
  sender: ADDRESS,
  nonce: NUMBER,
  callData: BYTES,
  callGasLimit: NUMBER,
  verificationGasLimit: NUMBER,
  preVerificationGas: NUMBER,
  maxFeePerGas: NUMBER,
  maxPriorityFeePerGas: NUMBER,
  signature: BYTES,
};
/** Present together, on the operation that creates the account. */
const FACTORY_FIELDS: Readonly<Record<string, RegExp>> = { factory: ADDRESS, factoryData: BYTES };

const invalid = (message: string): RpcCallCheck => ({ ok: false, code: -32602, message });

/** Whether one relay call may be forwarded, and if not, its JSON-RPC error. */
export function checkRelayCall(method: string, params: unknown): RpcCallCheck {
  if (method !== 'eth_estimateUserOperationGas' && method !== 'eth_sendUserOperation') {
    return { ok: false, code: -32601, message: 'method not served by this route' };
  }
  if (!Array.isArray(params) || params.length !== 2) return invalid(`${method} takes an operation and its EntryPoint`);
  const [op, entryPoint] = params as unknown[];
  if (typeof entryPoint !== 'string' || entryPoint.toLowerCase() !== PASSKEY_ENTRY_POINT.toLowerCase()) {
    return invalid('the EntryPoint is not the one this route serves');
  }
  if (typeof op !== 'object' || op === null || Array.isArray(op)) return invalid('the operation must be an object');
  const o = op as Record<string, unknown>;
  const shape = 'factory' in o || 'factoryData' in o ? { ...FIELDS, ...FACTORY_FIELDS } : FIELDS;
  for (const key of Object.keys(o)) if (!Object.hasOwn(shape, key)) return invalid('the operation has a field this route does not serve');
  for (const [key, form] of Object.entries(shape)) {
    const v = o[key];
    if (typeof v !== 'string' || !form.test(v)) return invalid(`the operation's ${key} is missing or malformed`);
  }
  return { ok: true };
}

const ESTIMATE_FIELDS = ['preVerificationGas', 'verificationGasLimit', 'callGasLimit'] as const;

/** A relay service's result, rebuilt from the parts the app reads: the
 *  operation's hash, or the three gas figures. `null` for any other answer. */
export function relayResult(method: PasskeyRelayMethod, result: unknown): string | Record<string, string> | null {
  if (method === 'eth_sendUserOperation') return typeof result === 'string' && HASH.test(result) ? result : null;
  if (typeof result !== 'object' || result === null) return null;
  const r = result as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const f of ESTIMATE_FIELDS) {
    const v = r[f];
    if (typeof v !== 'string' || !NUMBER.test(v)) return null;
    out[f] = v;
  }
  return out;
}
