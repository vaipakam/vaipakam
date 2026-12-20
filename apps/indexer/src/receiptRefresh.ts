import { createPublicClient, http, type Hex } from 'viem';
import { getDeployment } from '@vaipakam/contracts/deployments';
import { takeCallerSlot, takeSlot, slotRefusalStatus } from '@vaipakam/lib/rateLimit';
import { isDoIngestEnabled, readSecret, type WorkerEnv } from './env';

const chainId = 84532;
const origin = 'https://alpha06.vaipakam.com';
async function verify(url: string, hash: Hex) {
  const client = createPublicClient({ transport: http(url, { retryCount: 0, timeout: 5000 }) });
  const receipt = await client.getTransactionReceipt({ hash });
  const diamond = getDeployment(chainId)?.diamond.toLowerCase();
  if (
    !diamond ||
    receipt.status !== 'success' ||
    receipt.transactionHash.toLowerCase() !== hash ||
    !receipt.logs.some((log) => log.address.toLowerCase() === diamond)
  )
    return;
  const [network, block] = await Promise.all([
    client.getChainId(),
    client.getBlock({ blockNumber: receipt.blockNumber }),
  ]);
  if (network !== chainId || block.hash !== receipt.blockHash) return;
  return { number: block.number, timestamp: block.timestamp };
}

// Hints never write index rows. Only the normal scanner advances the safe cursor.
export async function requestRefresh(req: Request, env: WorkerEnv, lookup = verify) {
  const reply = (status: number) =>
    new Response(null, {
      status,
      headers: {
        'Access-Control-Allow-Origin': origin,
        'Cache-Control': 'no-store',
      },
    });
  const hash = /^\/refresh\/84532\/(0x[0-9a-f]{64})$/i.exec(new URL(req.url).pathname)?.[1].toLowerCase() as
    Hex | undefined;
  if (!hash || req.method !== 'POST' || req.headers.get('Origin') !== origin) return reply(400);
  const ns = env.CHAIN_INGEST_DO;
  if (!ns || !isDoIngestEnabled(env)) return reply(503);
  try {
    const caller = slotRefusalStatus(await takeCallerSlot(req, env.RECEIPT_RATELIMIT));
    if (caller) return reply(caller.status);
    const total = slotRefusalStatus(await takeSlot(env.RECEIPT_RATELIMIT, 'refresh-total'));
    if (total) return reply(total.status);
    const url = await readSecret('RPC_BASE_SEPOLIA', env.RPC_BASE_SEPOLIA);
    if (!url) return reply(503);
    const block = await lookup(url, hash);
    if (!block) return reply(400);
    const age = BigInt(Math.floor(Date.now() / 1000)) - block.timestamp;
    if (age < -5n || age > 180n) return reply(400);
    const replay = slotRefusalStatus(await takeSlot(env.RECEIPT_REPLAY, hash));
    if (replay) return reply(replay.status);
    const stub = ns.get(ns.idFromName(String(chainId)));
    const queued = await stub.fetch('https://chain-ingest-do/trigger', {
      method: 'POST',
      body: JSON.stringify({ chainId, targetBlock: String(block.number) }),
    });
    return reply(queued.ok ? 202 : 503);
  } catch {
    return reply(503);
  }
}
