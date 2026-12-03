/**
 * #4203 — how a passkey account's signed operation reaches the chain.
 *
 * A passkey cannot send a transaction itself. A relay ("bundler") submits the
 * signed operation to the EntryPoint and is repaid from the account's own
 * balance; it cannot change the operation, and C7's validity window and fee
 * caps bound when it can send it and what it can cost. A relay that fails is
 * a delay, never a loss.
 *
 * Routes are the build's configuration (`VITE_PASSKEY_BUNDLERS`), never a
 * vendor named in code (Security: two independent public services with
 * open-source bundlers, behind the app's RPC proxy so any key stays on the
 * server and the user's address is not passed on; the owner picks the
 * providers). Each entry is a route name the proxy serves at
 * `<proxy>/bundler/<name>/<chainId>`, or, for a testnet build without the
 * proxy, a full URL with `{chainId}`. They are tried in order.
 *
 * And always the way out that needs no relay: the signed operation as a
 * plain `handleOps` call any ordinary wallet can send (`handleOpsRequest`),
 * the same principle as #4201's safety steps, where no submitter is a
 * dependence.
 */
import { encodeFunctionData, toHex, type Hex } from 'viem';
import { getUserOperationHash } from 'viem/account-abstraction';
import { ENTRY_POINT_ABI, PINNED } from './published';
import { packUserOperation, type UserOperation } from './safeOp';

type Address = `0x${string}`;

/** One configured relay. `label` is what the app shows ("relay 1"). */
export interface BundlerRoute {
  label: string;
  url: string;
}

/** The routes for a network, from the build's configuration. A route name
 *  needs the RPC proxy; without one only full URLs remain, and a mainnet
 *  build never takes a full URL (it could carry a key in the bundle). */
export function bundlerRoutes(chainId: number, config: string | undefined, proxyOrigin: string | null, mainnet: boolean): BundlerRoute[] {
  const entries = (config ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  const out: BundlerRoute[] = [];
  for (const e of entries) {
    if (/^https?:\/\//.test(e)) {
      if (mainnet || proxyOrigin !== null) continue;
      out.push({ label: `relay ${out.length + 1}`, url: e.replace('{chainId}', String(chainId)) });
    } else if (/^[a-z0-9-]+$/.test(e) && proxyOrigin !== null) {
      out.push({ label: `relay ${out.length + 1}`, url: `${proxyOrigin.replace(/\/$/, '')}/bundler/${e}/${chainId}` });
    }
  }
  return out;
}

/** The ERC-4337 JSON-RPC form of an operation. */
export function rpcUserOperation(op: UserOperation): Record<string, Hex | Address> {
  return {
    sender: op.sender,
    nonce: toHex(op.nonce),
    ...(op.factory === null ? {} : { factory: op.factory, factoryData: op.factoryData ?? '0x' }),
    callData: op.callData,
    callGasLimit: toHex(op.callGasLimit),
    verificationGasLimit: toHex(op.verificationGasLimit),
    preVerificationGas: toHex(op.preVerificationGas),
    maxFeePerGas: toHex(op.maxFeePerGas),
    maxPriorityFeePerGas: toHex(op.maxPriorityFeePerGas),
    signature: op.signature,
  };
}

/** The operation's id, as the EntryPoint computes it. */
export function userOperationHash(chainId: number, op: UserOperation): Hex {
  return getUserOperationHash({
    chainId,
    entryPointAddress: PINNED.entryPoint.address,
    entryPointVersion: '0.7',
    userOperation: {
      sender: op.sender,
      nonce: op.nonce,
      ...(op.factory === null ? {} : { factory: op.factory, factoryData: op.factoryData ?? '0x' }),
      callData: op.callData,
      callGasLimit: op.callGasLimit,
      verificationGasLimit: op.verificationGasLimit,
      preVerificationGas: op.preVerificationGas,
      maxFeePerGas: op.maxFeePerGas,
      maxPriorityFeePerGas: op.maxPriorityFeePerGas,
      signature: op.signature,
    },
  });
}

/** The signed operation as a transaction any ordinary wallet can send. The
 *  sender pays the network fee and the EntryPoint repays `beneficiary` from
 *  the account's balance, up to the signed caps. */
export function handleOpsRequest(op: UserOperation, beneficiary: Address): { to: Address; data: Hex } {
  return {
    to: PINNED.entryPoint.address,
    data: encodeFunctionData({ abi: ENTRY_POINT_ABI, functionName: 'handleOps', args: [[packUserOperation(op)], beneficiary] }),
  };
}

/** A relay's refusal, kept with the route that gave it. */
export class BundlerError extends Error {
  readonly route: string;
  readonly code: number | null;
  constructor(route: string, message: string, code: number | null) {
    super(`${route}: ${message}`);
    this.name = 'BundlerError';
    this.route = route;
    this.code = code;
  }
}

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

async function call<T>(route: BundlerRoute, method: string, params: unknown[], fetchFn: Fetch): Promise<T> {
  let res;
  try {
    res = await fetchFn(route.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  } catch (e) {
    throw new BundlerError(route.label, e instanceof Error ? e.message : 'unreachable', null);
  }
  if (!res.ok) throw new BundlerError(route.label, `HTTP ${res.status}`, null);
  const body = (await res.json()) as { result?: T; error?: { code?: number; message?: string } };
  if (body.error) throw new BundlerError(route.label, body.error.message ?? 'refused', body.error.code ?? null);
  return body.result as T;
}

/** The first route's answer, trying each in order; the last refusal when
 *  every route refuses. No routes is its own refusal, so the caller offers
 *  the any-wallet way. */
export async function throughRoutes<T>(routes: readonly BundlerRoute[], method: string, params: unknown[], fetchFn: Fetch = fetch as unknown as Fetch): Promise<{ route: BundlerRoute; result: T }> {
  if (routes.length === 0) throw new BundlerError('none', 'no relay is configured for this network', null);
  let last: unknown = null;
  for (const route of routes) {
    try {
      return { route, result: await call<T>(route, method, params, fetchFn) };
    } catch (e) {
      last = e;
    }
  }
  throw last;
}

/** The relay's gas figures for an operation (signed with a stand-in). */
export interface GasEstimate {
  preVerificationGas: bigint;
  verificationGasLimit: bigint;
  callGasLimit: bigint;
}

export async function estimateOperation(routes: readonly BundlerRoute[], op: UserOperation, fetchFn?: Fetch): Promise<GasEstimate> {
  const { result } = await throughRoutes<Record<string, Hex>>(routes, 'eth_estimateUserOperationGas', [rpcUserOperation(op), PINNED.entryPoint.address], fetchFn);
  return {
    preVerificationGas: BigInt(result.preVerificationGas ?? '0x0'),
    verificationGasLimit: BigInt(result.verificationGasLimit ?? '0x0'),
    callGasLimit: BigInt(result.callGasLimit ?? '0x0'),
  };
}

export async function sendOperation(routes: readonly BundlerRoute[], op: UserOperation, fetchFn?: Fetch): Promise<{ route: BundlerRoute; hash: Hex }> {
  const { route, result } = await throughRoutes<Hex>(routes, 'eth_sendUserOperation', [rpcUserOperation(op), PINNED.entryPoint.address], fetchFn);
  return { route, hash: result };
}
