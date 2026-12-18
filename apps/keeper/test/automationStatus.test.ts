import { afterEach, expect, it, vi } from 'vitest';
import { toFunctionSelector, toHex } from 'viem';
import { runStandingInstructions } from '../src/standingInstructions';
import { runAutoLifecycle } from '../src/autoLifecycle';
import { getChainConfigs, type Env } from '../src/env';
import { disarmEpochFence } from '../src/epochFence';
import { settleIndexer } from './helpers/epochFence';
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
  vi.stubGlobal('fetch', async (req: Request, init?: RequestInit) => {
    const { id, method, params } = (await new Request(req, init).json()) as {
      id: number;
      method: string;
      params: { data: string }[];
    };
    const reply = (result: string) => Response.json({ id, jsonrpc: '2.0', result });
    if (method === 'eth_chainId') return reply(toHex(served));
    if (method === 'eth_call') {
      const data = params[0].data;
      if (data === toFunctionSelector('paused()')) return reply(toHex(Number(paused), { size: 32 }));
      if (data === toFunctionSelector('getAutoExtendEnabled()')) return reply(toHex(Number(extend), { size: 32 }));
      if (data === toFunctionSelector('getActiveLoansCount()')) return reply(toHex(0, { size: 32 }));
    }
    throw Error('unexpected RPC method ' + method);
  });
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
  served = 1;
  expect(await scan()).toEqual(states(0, 0, 0));
}, 20000);
