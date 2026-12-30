import { afterEach, expect, it, vi } from 'vitest';
import { decodeFunctionData, encodeAbiParameters, encodeFunctionResult, multicall3Abi, type Hex, parseAbiParameters, zeroAddress, toFunctionSelector, toHex } from 'viem';
import { runStandingInstructions } from '../src/standingInstructions';
import { runAutoLifecycle } from '../src/autoLifecycle';
import { getChainConfigs, type Env } from '../src/env';
import { resetProviderHealth } from '../src/providers';
import { MULTICALL3_ADDRESS } from '../src/multicall3';
import { disarmEpochFence } from '../src/epochFence';
import { settleIndexer } from './helpers/epochFence';
import { reportScan } from '../src/stepStatus';
import { createSharedD1, createKeeperD1, bindings } from './helpers/schemas';

afterEach(() => {
  disarmEpochFence();
  vi.unstubAllGlobals();
});

it('observes empty scans, independent switches, protocol pause and wrong RPC chain', async () => {
  const shared = createSharedD1();
  const env = {
    ...bindings(shared, createKeeperD1()),
    KEEPER_ENABLED: 'true',
    KEEPER_PRIVATE_KEY: '0x' + 'a'.repeat(64),
    RPC_BASE_SEPOLIA: 'https://example.invalid',
    AUTO_EXTEND_ENABLED: 'true',
    STANDING_TOPUP_ENABLED: 'true',
    STANDING_PAYMENTS_ENABLED: 'true',
  } as Env;
  const chain = getChainConfigs(env).find((c) => c.id === 84532)!;
  settleIndexer(shared, chain.id, chain.diamond!);
  let paused = false,
    extend = true,
    served = chain.id;
  let candidate = false,
    broken = '',
    fundingReads = 0;
  const fetchFn = async (req: Request | string, init?: RequestInit): Promise<Response> => {
    const { id, method, params } = (await new Request(req, init).json()) as {
      id: number;
      method: string;
      params: { to?: string; data: string }[];
    };
    const reply = (result: string) => Response.json({ id, jsonrpc: '2.0', result });
    if (method === 'eth_chainId') return reply(toHex(served));
    if (method === 'eth_call' && params[0].to?.toLowerCase() === MULTICALL3_ADDRESS.toLowerCase()) {
      // Each inner call answered as if asked alone.
      const { args } = decodeFunctionData({ abi: multicall3Abi, data: params[0].data as Hex });
      const result = await Promise.all(
        (args![0] as readonly { target: Hex; callData: Hex }[]).map(async (c) => {
          const body = JSON.stringify({ id: 1, method, params: [{ to: c.target, data: c.callData }] });
          const one = (await (await fetchFn('https://example.invalid', { method: 'POST', body })).json()) as { result: Hex };
          return { success: true, returnData: one.result };
        }),
      );
      return reply(encodeFunctionResult({ abi: multicall3Abi, functionName: 'aggregate3', result }));
    }
    if (method === 'eth_call') {
      const data = params[0].data;
      if (data === toFunctionSelector('paused()')) return reply(toHex(Number(paused), { size: 32 }));
      if (data === toFunctionSelector('getAutoExtendEnabled()')) return reply(toHex(Number(extend), { size: 32 }));
      if (data === toFunctionSelector('getActiveLoansCount()')) return reply(toHex(Number(candidate), { size: 32 }));
      const call = (signature: string) => data.startsWith(toFunctionSelector(signature));
      if (call('getActiveLoansPaginated(uint256,uint256)'))
        return reply(encodeAbiParameters(parseAbiParameters('uint256[]'), [[7n]]));
      if (call('getAutoExtendBorrowerCaps(uint256)') || call('getAutoExtendLenderCaps(uint256)'))
        return reply(
          encodeAbiParameters(parseAbiParameters('bool,uint16,uint16,uint64,address,uint256'), [
            true,
            1,
            500,
            4000000000n,
            zeroAddress,
            0n,
          ]),
        );
      if (call('previewExtension(uint256,address)'))
        return reply(encodeAbiParameters(parseAbiParameters('uint16,uint256,bytes'), [300, 30n, '0x']));
      if (call('getAutoExtendWindow(uint256)'))
        return reply(
          broken === 'window'
            ? '0x'
            : encodeAbiParameters(parseAbiParameters('uint64,uint64,address'), [1n, 4000000000n, zeroAddress]),
        );
      if (call('getExtendFunding(uint256,address)')) {
        fundingReads++;
        return reply(
          broken === 'funding'
            ? '0x'
            : encodeAbiParameters(parseAbiParameters('address,uint256,uint256,uint256,uint256,uint256'), [
                zeroAddress,
                0n,
                0n,
                20n,
                25n,
                25n,
              ]),
        );
      }
    }
    throw Error('unexpected RPC method ' + method);
  };
  vi.stubGlobal('fetch', fetchFn);
  async function scan() {
    const tick = { scheduledTimeMs: Date.now(), deadlineMs: Date.now() + 50000 };
    await runStandingInstructions(env, tick);
    await runAutoLifecycle(env, tick);
    return shared.db.prepare('SELECT pass, step, armed FROM keeper_step_status ORDER BY step').all();
  }
  const states = (renew: number, payments: number, topUp: number) => [
    { pass: 'autoLifecycle', step: 'extend', armed: renew },
    { pass: 'standingInstructions', step: 'payments', armed: payments },
    { pass: 'standingInstructions', step: 'topUp', armed: topUp },
  ];
  expect(await scan()).toEqual(states(1, 1, 1));
  candidate = true;
  // A well-read but underfunded loan completed its scan. A failed view did not.
  expect(await scan()).toEqual(states(1, 1, 1));
  expect(fundingReads).toBe(1);
  broken = 'funding';
  expect(await scan()).toEqual(states(0, 1, 1));
  broken = 'window';
  expect(await scan()).toEqual(states(0, 1, 1));
  expect(fundingReads).toBe(2);
  candidate = false;
  extend = false;
  env.STANDING_PAYMENTS_ENABLED = 'false';
  expect(await scan()).toEqual(states(0, 0, 1));
  extend = true;
  env.STANDING_TOPUP_ENABLED = 'false';
  env.STANDING_PAYMENTS_ENABLED = 'true';
  expect(await scan()).toEqual(states(1, 1, 0));
  paused = true;
  expect(await scan()).toEqual(states(0, 0, 0));
  paused = false;
  // As a new process meets it: a provider's network is asked again every ten minutes.
  served = 1;
  resetProviderHealth();
  expect(await scan()).toEqual(states(0, 0, 0));
}, 20000);

it('records a step\'s public named reason with its scan, and clears it on the next clean scan (#4855)', async () => {
  const shared = createSharedD1();
  const env = { ...bindings(shared, createKeeperD1()), RPC_BASE_SEPOLIA: 'https://example.invalid' } as Env;
  const chain = getChainConfigs(env).find((c) => c.id === 84532)!;
  settleIndexer(shared, chain.id, chain.diamond!);
  const read = () => shared.db.prepare('SELECT armed, reason FROM keeper_step_status WHERE step = ?').get('roll');
  await reportScan(shared.d1 as never, chain.id, chain.diamond!, 'roll', 100, false, 'GAS_PRICE_UNAVAILABLE');
  expect(await read()).toEqual({ armed: 0, reason: 'GAS_PRICE_UNAVAILABLE' });
  await reportScan(shared.d1 as never, chain.id, chain.diamond!, 'roll', 101, true);
  expect(await read()).toEqual({ armed: 1, reason: null });
});
