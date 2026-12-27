/**
 * `vaipakam-mesh-watcher` — VPFI recycling mesh invariant watcher.
 *
 * #1222 M3 B4-c. Reads the per-chain recycled ledger on every reward
 * chain and alerts when an accounting identity that cannot legitimately
 * break has broken. See README.md for the full check list and the
 * critical-vs-advisory split.
 *
 * Internal ops surface: ops Telegram bot, own D1, no user-facing output.
 */

import { isAuthorized } from './auth';
import { statusFor } from './health';
import { parseChainId, resolveEnv, type Env } from './env';
import { runTick } from './runner';

export default {
  /** Cron entry point. */
  async scheduled(
    event: ScheduledController,
    env: Env,
    ctx: ExecutionContext,
  ): Promise<void> {
    ctx.waitUntil(
      resolveEnv(env)
        .then((resolved) =>
          // The slot comes from the SCHEDULED time, not the wall clock, so
          // a tick that starts a few seconds late still observes its own
          // chain. The step comes from the firing's own cron string, so it
          // cannot drift from the schedule (#3144) — see `rotation.ts`.
          runTick(resolved, {
            scope: { kind: 'cron', cron: event.cron, scheduledTimeMs: event.scheduledTime },
          }),
        )
        .then((summary) => {
          console.log(`mesh-watcher tick: ${JSON.stringify(summary)}`);
        }),
    );
  },

  /**
   * Manual trigger + health probe.
   *
   * `POST /run` executes a tick synchronously and returns its summary —
   * how an operator verifies configuration after a deploy without waiting
   * for the cron. `GET /` is an unauthenticated identity banner and
   * nothing more.
   *
   * **`/run` is authenticated and fail-closed** (Codex #1443 r1). A
   * `workers.dev` URL is public, and a tick is not a read-only probe: it
   * performs the whole RPC fan-out, advances the D1 streak counters, and
   * sends Telegram. An unauthenticated caller could drain the dedicated
   * RPC quota, or fire six rapid requests while ordinary commitments were
   * outstanding to manufacture a `stuck-settlement` advisory that is
   * supposed to represent an hour and a half of cron observations —
   * forging the very evidence the operator acts on. So a missing or
   * mismatched token is rejected, and a MISSING `WATCHER_RUN_TOKEN`
   * closes the endpoint rather than opening it.
   */
  async fetch(request: Request, rawEnv: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/run') {
      if (request.method !== 'POST') {
        return Response.json(
          { error: 'method not allowed — use POST /run' },
          { status: 405, headers: { allow: 'POST' } },
        );
      }
      // Authenticate BEFORE resolving the store bindings. The run token is
      // a plain per-Worker secret that `resolveEnv` never touches, so the
      // raw env already holds it; resolving first would turn every
      // unauthenticated request on this public URL into five Secrets
      // Store reads, and make the 401 depend on the store being up.
      if (!isAuthorized(request, rawEnv)) {
        return Response.json(
          { error: 'unauthorized' },
          { status: 401, headers: { 'www-authenticate': 'Bearer' } },
        );
      }
      // `?chain=<id>` observes that chain; without it, the chain the
      // rotation is on now. One chain per request — reading the whole mesh
      // in one invocation is exactly what did not fit (see `rotation.ts`),
      // so verifying a deploy means one request per chain.
      // Nothing, or exactly one chain: a mistyped or doubled parameter must
      // not quietly observe the rotation's chain instead.
      const params = [...url.searchParams];
      const chainId =
        params.length === 1 && params[0]![0] === 'chain' ? parseChainId(params[0]![1]) : null;
      if (params.length > 0 && chainId === null) {
        return Response.json(
          { error: 'use POST /run, or POST /run?chain=<id> with one positive EVM chain id, e.g. ?chain=84532' },
          { status: 400 },
        );
      }
      const env = await resolveEnv(rawEnv);
      // Probe delivery on the manual path: this is the documented
      // post-deploy verification, and certifying a pager without ever
      // exercising it is how a silent pager ships.
      const summary = await runTick(env, {
        probeDelivery: true,
        // Read the windowed state, never advance it: those windows are
        // denominated in CRON observations.
        persistState: false,
        ...(chainId !== null
          ? { scope: { kind: 'chain' as const, chainId } }
          : {}),
      });
      // Derived from health, never restated — see `health.ts`.
      return Response.json(summary, {
        status: statusFor(
          { ok: summary.ok, failing: summary.unhealthyBecause },
          summary.error !== undefined,
        ),
      });
    }

    return Response.json({
      worker: 'vaipakam-mesh-watcher',
      purpose: 'VPFI recycling mesh ledger invariants (#1222 M3 B4-c)',
      endpoints: {
        run: 'POST /run[?chain=<id>] — execute one tick for one chain (default: the chain the rotation is on now) and return its summary (requires Authorization: Bearer <WATCHER_RUN_TOKEN>)',
      },
    });
  },
} satisfies ExportedHandler<Env>;
