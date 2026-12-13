/**
 * Signed safety steps (#4201): the agent's intake route for the relayer.
 *
 * Design: `docs/DesignsAndPlans/SignedSafetyStepDesign.md` §5. A position
 * holder signs one typed message for one step on one loan (repay, add
 * collateral, claim into the vault); the relayer, a separate unit on the
 * keeper machine with its own key, may pay the network fee to send it. The
 * relayer never serves HTTP, so the message reaches it through this route and
 * a queue table in the shared database.
 *
 *   POST /safety-step          admit one message and queue it
 *   GET  /safety-step/status   the relayer's address, balance, today's spend
 *                              and limits per network (its display copy)
 *   GET  /safety-step/<digest> where a queued message stands
 *
 * Before the queue write the route checks the shape, recomputes the digest,
 * checks the signature (a contract wallet's through a read call), the
 * deadline and that the nonce is unused, through the one admission rule the
 * relayer applies again (`@vaipakam/lib/safetyStepAdmission`). It is metered
 * per address of origin at the router (`SAFETY_STEP_RATELIMIT`), before any
 * check, and per signer here (`SAFETY_STEP_SIGNER_RATELIMIT`), only after the
 * signature has authenticated the signer. It stores the message, the
 * signature and the time; it stores no address of origin.
 *
 * It refuses, rather than queues, when the relayer has not reported itself
 * armed on the message's network recently: a row nobody will send would only
 * tell the holder something false. The app then offers "send it yourself";
 * the entries are open to anyone.
 */
import type { Address } from 'viem';
import { readJsonBody } from '@vaipakam/lib/requestBody';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { parseSafetyStep, safetyStepWire, type SafetyStep } from '@vaipakam/lib/safetyStep';
import {
  admitSafetyStep,
  describeSafetyRefusal,
  rpcSafetyStepReader,
  type SafetyStepReader,
} from '@vaipakam/lib/safetyStepAdmission';
import { getChainConfigs, type Env } from './env';
import { slotRefusalStatus, takeSlot } from './rateLimit';

/** A message is under 1 KB, its signature at most 4 KB of hex. */
const MAX_BODY_BYTES = 16 * 1024;

/** How old the relayer's report may be for the route to count it as running.
 *  It reports every run, once a minute when armed. */
export const RELAYER_REPORT_FRESH_SEC = 10 * 60;

/** Where a queued row stands. Written by this route (`queued`) and by the
 *  relayer (every other value). Mirrors the migration's comment. */
export const SAFETY_STEP_STATUSES = ['queued', 'sending', 'landed', 'refused', 'expired', 'failed', 'unknown'] as const;

export interface SafetyStepIntakeDeps {
  nowSec(): bigint;
  /** The reader for one network; the real one reads over the Worker's RPC. */
  readerFor(chainId: number, rpcUrl: string): SafetyStepReader;
}

const realDeps: SafetyStepIntakeDeps = {
  nowSec: () => BigInt(Math.floor(Date.now() / 1000)),
  // The nonce read is bound once SafetyStepFacet exists (its ABI comes from
  // the compiled facet, never typed by hand); until then the reader says the
  // read is unavailable and the route admits nothing.
  readerFor: (chainId, rpcUrl) => rpcSafetyStepReader(rpcUrl, chainId),
};

function json(data: unknown, status: number, corsOrigin: string): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': corsOrigin },
  });
}

/** The relayer's report for one network, or null when it has none. */
async function relayerReport(env: Env, chainId: number): Promise<{ armed: boolean; updatedAt: number } | null> {
  const row = await env.DB.prepare('SELECT armed, updated_at FROM safety_relayer_status WHERE chain_id = ?')
    .bind(chainId)
    .first<{ armed: number; updated_at: number }>();
  return row ? { armed: row.armed === 1, updatedAt: row.updated_at } : null;
}

/** POST /safety-step. */
export async function handleSafetyStepPost(
  req: Request,
  env: Env,
  corsOrigin: string,
  deps: SafetyStepIntakeDeps = realDeps,
): Promise<Response> {
  const body = await readJsonBody(req, MAX_BODY_BYTES);
  if (!body.ok) return json({ error: body.error }, body.status, corsOrigin);
  const parsed = parseSafetyStep(body.value);
  if ('refused' in parsed) {
    return json({ error: 'bad-shape', field: parsed.refused.field, problem: parsed.refused.problem }, 400, corsOrigin);
  }
  const step = parsed.step;
  const { signer, nonce } = step.message;

  const chain = getChainConfigs(env).find((c) => c.id === step.chainId);
  if (!chain) {
    return json({ error: 'unknown-network', message: `no Vaipakam Diamond is served on network ${step.chainId}` }, 422, corsOrigin);
  }

  const now = deps.nowSec();
  let report: Awaited<ReturnType<typeof relayerReport>>;
  try {
    report = await relayerReport(env, step.chainId);
  } catch (err) {
    console.error('[safety-step] relayer report read failed', redactedError(err));
    return json({ error: 'store-unavailable' }, 503, corsOrigin);
  }
  if (!report || !report.armed || Number(now) - report.updatedAt > RELAYER_REPORT_FRESH_SEC) {
    return json(
      {
        error: 'sponsorship-unavailable',
        message: 'the fee relayer is not running on this network now; the step can be sent by the holder directly',
      },
      503,
      corsOrigin,
    );
  }

  const admission = await admitSafetyStep(step, {
    nowSec: now,
    diamondFor: (id) => (id === chain.id ? (chain.diamond as Address) : undefined),
    reader: deps.readerFor(chain.id, chain.rpc),
  });
  if (!admission.ok) {
    const r = admission.refused;
    const status = r.code === 'unavailable' ? 503 : r.code === 'limited' ? 429 : 422;
    return json({ error: r.code, message: describeSafetyRefusal(r) }, status, corsOrigin);
  }

  // Per signer, only once the signature is checked (Codex #4260 r4): the
  // slot is the authenticated holder's, so nobody can spend a holder's quota
  // with messages the holder never signed. Unverified traffic is metered per
  // address of origin at the router (`SAFETY_STEP_RATELIMIT`), before any
  // read. One holder's messages still cannot crowd out another's.
  const signerSlot = await takeSlot(env.SAFETY_STEP_SIGNER_RATELIMIT, `signer:${step.chainId}:${signer.toLowerCase()}`);
  const signerRefusal = slotRefusalStatus(signerSlot);
  if (signerRefusal) return json({ error: signerRefusal.error }, signerRefusal.status, corsOrigin);

  // The row keeps the signature the entry will check: for an EIP-6492
  // wrapped signature, the inner one (the entry takes EIP-1271 only, and
  // admission has confirmed the account already has code).
  return queueStep(env, { ...step, signature: admission.signature }, admission.digest, now, corsOrigin);
}

async function queueStep(env: Env, step: SafetyStep, digest: string, now: bigint, corsOrigin: string): Promise<Response> {
  const m = step.message;
  const diamond = step.diamond.toLowerCase();
  const signer = m.signer.toLowerCase();
  const nonce = m.nonce.toString();
  try {
    const ins = await env.DB.prepare(
      `INSERT INTO safety_step_queue
         (chain_id, diamond, kind, signer, loan_id, nonce, deadline, digest, wire, received_at, status, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?)
       ON CONFLICT (chain_id, diamond, signer, nonce) DO NOTHING`,
    )
      .bind(step.chainId, diamond, step.kind, signer, m.loanId.toString(), nonce, Number(m.deadline), digest, safetyStepWire(step), Number(now), Number(now))
      .run();
    if ((ins.meta?.changes ?? 0) > 0) return json({ status: 'queued', digest }, 202, corsOrigin);

    // The nonce already has a row: the same message again is answered with
    // where it stands; a different message on the same nonce can never run
    // as well, so it is refused by name.
    const row = await env.DB.prepare(
      'SELECT digest, status FROM safety_step_queue WHERE chain_id = ? AND diamond = ? AND signer = ? AND nonce = ?',
    )
      .bind(step.chainId, diamond, signer, nonce)
      .first<{ digest: string; status: string }>();
    if (row && row.digest === digest) return json({ status: row.status, digest }, 200, corsOrigin);
    return json(
      { error: 'nonce-already-queued', message: `nonce ${nonce} of ${m.signer} already carries another queued message; sign with a fresh nonce` },
      409,
      corsOrigin,
    );
  } catch (err) {
    console.error('[safety-step] queue write failed', redactedError(err));
    return json({ error: 'store-unavailable' }, 503, corsOrigin);
  }
}

/** GET /safety-step/<digest>: where one message stands. */
export async function handleSafetyStepRead(env: Env, digest: string, corsOrigin: string): Promise<Response> {
  if (!/^0x[0-9a-f]{64}$/.test(digest)) return json({ error: 'bad-digest' }, 400, corsOrigin);
  try {
    const row = await env.DB.prepare(
      `SELECT chain_id, kind, status, reason, tx_hash, received_at, updated_at
         FROM safety_step_queue WHERE digest = ? ORDER BY id DESC LIMIT 1`,
    )
      .bind(digest)
      .first<{
        chain_id: number;
        kind: string;
        status: string;
        reason: string | null;
        tx_hash: string | null;
        received_at: number;
        updated_at: number;
      }>();
    if (!row) return json({ error: 'not-queued' }, 404, corsOrigin);
    return json(
      {
        chainId: row.chain_id,
        kind: row.kind,
        status: row.status,
        reason: row.reason,
        txHash: row.tx_hash,
        receivedAt: row.received_at,
        updatedAt: row.updated_at,
      },
      200,
      corsOrigin,
    );
  } catch (err) {
    console.error('[safety-step] row read failed', redactedError(err));
    return json({ error: 'store-unavailable' }, 503, corsOrigin);
  }
}

/** GET /safety-step/status: the relayer's display copy, per network. The
 *  figures are what the relayer last reported, with the time it did; the
 *  route adds whether that report is recent enough to count. */
export async function handleSafetyRelayerStatus(env: Env, corsOrigin: string, nowSec: number = Math.floor(Date.now() / 1000)): Promise<Response> {
  try {
    const { results } = await env.DB.prepare(
      `SELECT chain_id, relayer, armed, balance_wei, spent_today_wei, spend_day, limits_json, note, updated_at
         FROM safety_relayer_status ORDER BY chain_id`,
    ).all<{
      chain_id: number;
      relayer: string;
      armed: number;
      balance_wei: string | null;
      spent_today_wei: string;
      spend_day: string;
      limits_json: string;
      note: string | null;
      updated_at: number;
    }>();
    const networks = (results ?? []).map((r) => {
      let limits: unknown = null;
      try {
        limits = JSON.parse(r.limits_json);
      } catch {
        limits = null;
      }
      const fresh = nowSec - r.updated_at <= RELAYER_REPORT_FRESH_SEC;
      return {
        chainId: r.chain_id,
        relayer: r.relayer,
        armed: r.armed === 1,
        running: r.armed === 1 && fresh,
        balanceWei: r.balance_wei,
        spentTodayWei: r.spent_today_wei,
        spendDay: r.spend_day,
        limits,
        note: r.note,
        reportedAt: r.updated_at,
      };
    });
    return json({ networks, freshWithinSec: RELAYER_REPORT_FRESH_SEC }, 200, corsOrigin);
  } catch (err) {
    console.error('[safety-step] status read failed', redactedError(err));
    return json({ error: 'store-unavailable' }, 503, corsOrigin);
  }
}
