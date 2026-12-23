import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PASSKEY_RELAY_ROUTES, passkeyRelaySecret } from '@vaipakam/lib/passkeyRelayPolicy';
import { RPC_PROXY_CHAINS } from '@vaipakam/lib/rpcProxyPolicy';

/** Base Sepolia, Arbitrum Sepolia, BNB Testnet: the chains the testnet app reads. */
const TESTNET_CHAIN_IDS = [84532, 421614, 97];

/** Every secret name the relay route can ask for. */
const RELAY_SECRETS = PASSKEY_RELAY_ROUTES.flatMap((r) => Object.keys(RPC_PROXY_CHAINS).map((id) => passkeyRelaySecret(r, Number(id))));

const HERE = dirname(fileURLToPath(import.meta.url));
const wrangler = readFileSync(resolve(HERE, '..', 'wrangler.jsonc'), 'utf8');

describe('wrangler.jsonc carries what the handler reads (#1724)', () => {
  it('binds one dedicated Secrets Store entry per testnet chain, and only served chains', () => {
    const bindings = [...wrangler.matchAll(/"binding":\s*"([A-Z0-9_]+)",\s*"store_id":\s*"[0-9a-f]+",\s*"secret_name":\s*"([A-Z0-9_]+)"/g)];
    // Binding and secret carry the same name, so the config cannot quietly
    // point one chain's binding at another chain's (or the keeper's) key.
    for (const [, binding, secret] of bindings) expect(binding).toBe(secret);
    const bound = bindings.map((m) => m[1]);
    expect(new Set(bound).size).toBe(bound.length);
    // Every binding names a chain, or a relay route on one, the handler serves.
    for (const name of bound) expect([...Object.values(RPC_PROXY_CHAINS), ...RELAY_SECRETS]).toContain(name);
    // The testnets are bound. The mainnet entries join with their keys at
    // mainnet (Workers Paid, #1724); until then those chains answer 503.
    for (const id of TESTNET_CHAIN_IDS) expect(bound).toContain(RPC_PROXY_CHAINS[id]);
  });

  it('declares each limiter the handlers take slots from, each its own namespace', () => {
    expect(wrangler).toMatch(/"name":\s*"RPC_CALLER_RATELIMIT",\s*"type":\s*"ratelimit"/);
    expect(wrangler).toMatch(/"name":\s*"RPC_CALL_RATELIMIT",\s*"type":\s*"ratelimit"/);
    expect(wrangler).toMatch(/"name":\s*"PASSKEY_RELAY_RATELIMIT",\s*"type":\s*"ratelimit"/);
    const ids = [...wrangler.matchAll(/"namespace_id":\s*"(\d+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('keeps dashboard vars across a deploy and holds no D1 or other secret', () => {
    expect(wrangler).toMatch(/"keep_vars":\s*true/);
    expect(wrangler).not.toMatch(/"d1_databases"/);
    expect(wrangler).not.toMatch(/"secret_name":\s*"(?!RPC_PROXY_|PASSKEY_RELAY_)/);
  });

  it('lets only the passkey app’s own origins send a step (#4216)', () => {
    const origins = /"PASSKEY_RELAY_ORIGIN":\s*"([^"]+)"/.exec(wrangler)?.[1].split(',') ?? [];
    expect(origins).toEqual(['https://alpha05.vaipakam.com', 'https://vaipakam-alpha05.dawn-fire-139e.workers.dev']);
  });
});
