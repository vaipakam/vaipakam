import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DEPLOYMENTS } from '@vaipakam/contracts/deployments';
import { getChainConfigs, type Env } from '../src/env';

/**
 * Each running service reads a network through a Secrets Store entry of its
 * own, so its use shows apart at the RPC provider and its key can be replaced
 * without touching another service. `apps/keeper`'s Worker config is not
 * listed: that Worker declines every scheduled run, and the keeper reads its
 * machine's env file.
 */
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

interface RpcEntry {
  binding: string;
  secret: string;
}

/** The RPC entries a Worker's config binds: binding name and store entry. */
function rpcEntries(worker: string): RpcEntry[] {
  const config = readFileSync(resolve(REPO, worker, 'wrangler.jsonc'), 'utf8');
  return [
    ...config.matchAll(/"binding":\s*"(RPC_[A-Z0-9_]+)",\s*"store_id":\s*"[0-9a-f]+",\s*"secret_name":\s*"([A-Z0-9_]+)"/g),
  ].map((m) => ({ binding: m[1]!, secret: m[2]! }));
}

/** The agent's binding name for each network with a deployment, read by
 *  asking its own chain list which network one filled binding turns on. */
function deployedNetworkBindings(): Map<number, string> {
  const out = new Map<number, string>();
  for (const { binding } of rpcEntries('apps/agent')) {
    const env = { [binding]: 'http://rpc.test' } as unknown as Env;
    for (const chain of getChainConfigs(env)) out.set(chain.id, binding);
  }
  return out;
}

describe('one RPC entry per service on every network with a deployment', () => {
  const networks = deployedNetworkBindings();
  const live = Object.values(DEPLOYMENTS).map((d) => d.chainId);
  const secretOf = (worker: string, binding: string) =>
    rpcEntries(worker).find((e) => e.binding === binding)?.secret;

  it('finds the networks it is about', () => {
    expect(networks.size).toBeGreaterThan(0);
    for (const id of networks.keys()) expect(live).toContain(id);
  });

  it('gives the indexer, agent, mesh watcher and proxy each its own entry', () => {
    for (const [id, binding] of networks) {
      const suffix = binding.replace(/^RPC_/, '');
      expect(
        [
          secretOf('apps/indexer', binding),
          secretOf('apps/agent', binding),
          secretOf('ops/mesh-watcher', `RPC_${id}`),
          secretOf('apps/rpc-proxy', `RPC_PROXY_${suffix}`),
        ],
        `network ${id}`,
      ).toEqual([`RPC_${suffix}`, `RPC_AGENT_${suffix}`, `RPC_MESH_${suffix}`, `RPC_PROXY_${suffix}`]);
    }
  });
});
