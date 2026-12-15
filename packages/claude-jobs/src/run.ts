/**
 * Send a job's requests, one by one or as one Message Batch, under the
 * ledger's cap.
 *
 * The WHOLE job is priced before anything is sent: each request's worst
 * case is reserved up front, so a job that could pass the cap is refused
 * whole rather than stopped half-way with some files translated and some
 * not. A request that fails is reported in its result; the caller decides
 * what a failure means for its files.
 */
import Anthropic from '@anthropic-ai/sdk';
import { redactedError } from '@vaipakam/lib/errorDescription';
import { estimateInputTokens, profileFor, worstCaseCost } from './pricing.ts';
import type { Reservation, SpendLedger } from './ledger.ts';

export interface JobRequest {
  /** Unique within the job; the batch's `custom_id` (letters, digits, `_`, `-`, at most 64). */
  readonly id: string;
  readonly system?: string;
  readonly prompt: string;
  readonly maxTokens: number;
}

export type JobResult =
  | { readonly id: string; readonly ok: true; readonly text: string }
  | { readonly id: string; readonly ok: false; readonly error: string };

export type Effort = 'low' | 'medium' | 'high';

export interface RunOptions {
  readonly model: string;
  readonly ledger: SpendLedger;
  /** Default `low`: these jobs translate and summarise. */
  readonly effort?: Effort;
  /** Use the Message Batches API: half price, minutes to an hour. */
  readonly batch?: boolean;
  /** Requests in flight at once when not batching. Default 4. */
  readonly concurrency?: number;
  /** Batch status poll interval. Default 30 s. */
  readonly pollMs?: number;
  /** How long to wait for a batch before cancelling it. Default 55 min. */
  readonly batchTimeoutMs?: number;
  /** The client; defaults to one reading ANTHROPIC_API_KEY from the environment. */
  readonly client?: ClaudeClient;
  readonly log?: (line: string) => void;
}

/**
 * The part of the SDK client these jobs use, so tests can stand in for it.
 * The default is the real `Anthropic` client.
 */
export interface ClaudeClient {
  messages: {
    stream(params: Anthropic.MessageCreateParamsNonStreaming): { finalMessage(): Promise<Anthropic.Message> };
    batches: {
      create(params: { requests: Array<{ custom_id: string; params: Anthropic.MessageCreateParamsNonStreaming }> }): Promise<{ id: string }>;
      retrieve(id: string): Promise<{ id: string; processing_status: string }>;
      cancel(id: string): Promise<unknown>;
      results(id: string): Promise<AsyncIterable<BatchResultLine>>;
    };
  };
}

export interface BatchResultLine {
  custom_id: string;
  result:
    | { type: 'succeeded'; message: Anthropic.Message }
    | { type: 'errored'; error: { error?: { type?: string; message?: string } } | unknown }
    | { type: 'canceled' }
    | { type: 'expired' };
}

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

/** The request body for one job request on `model`. */
export function paramsFor(
  model: string,
  req: JobRequest,
  effort: Effort,
): Anthropic.MessageCreateParamsNonStreaming {
  const profile = profileFor(model);
  const params: Record<string, unknown> = {
    model,
    max_tokens: req.maxTokens,
    messages: [{ role: 'user', content: req.prompt }],
  };
  if (req.system) params.system = req.system;
  if (profile.effort) params.output_config = { effort };
  if (profile.thinkingOff !== 'omit') params.thinking = { type: profile.thinkingOff };
  return params as unknown as Anthropic.MessageCreateParamsNonStreaming;
}

/** The text of a finished reply, or why it cannot be used. */
export function readReply(message: Anthropic.Message): { ok: true; text: string } | { ok: false; error: string } {
  if (message.stop_reason === 'refusal') {
    return { ok: false, error: 'the model declined this request (stop reason: refusal)' };
  }
  if (message.stop_reason === 'max_tokens') {
    return { ok: false, error: 'the reply was cut off at max_tokens' };
  }
  const text = message.content
    .filter((b): b is Anthropic.TextBlock => b.type === 'text')
    .map((b) => b.text)
    .join('')
    .trim();
  if (text === '') return { ok: false, error: 'the reply held no text' };
  return { ok: true, text };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function runJobs(
  requests: readonly JobRequest[],
  opts: RunOptions,
): Promise<Map<string, JobResult>> {
  const results = new Map<string, JobResult>();
  if (requests.length === 0) return results;
  const log = opts.log ?? ((line: string) => console.log(line));
  const effort = opts.effort ?? 'low';
  const batch = opts.batch ?? false;
  const seen = new Set<string>();
  for (const r of requests) {
    if (!ID_RE.test(r.id)) throw new Error(`Request id "${r.id}" is not a valid batch id.`);
    if (seen.has(r.id)) throw new Error(`Request id "${r.id}" is used twice.`);
    seen.add(r.id);
  }

  // Price the whole job first; refuse it whole.
  const reservations = new Map<string, Reservation>();
  const worst = requests.map((r) =>
    worstCaseCost(
      opts.model,
      estimateInputTokens((r.system ?? '') + r.prompt),
      r.maxTokens,
      batch,
    ),
  );
  const total = worst.reduce((a, b) => a + b, 0);
  // Throws BudgetExceededError when the whole job does not fit.
  opts.ledger.release(opts.ledger.reserve(total));
  requests.forEach((r, i) => reservations.set(r.id, opts.ledger.reserve(worst[i])));
  log(
    `${opts.ledger.job}: ${requests.length} request(s) to ${opts.model}` +
      `${batch ? ' as one batch' : ''}, worst case $${total.toFixed(4)}, ` +
      `$${opts.ledger.remainingUsd().toFixed(4)} left under the cap after holding it.`,
  );

  const client = opts.client ?? (new Anthropic() as unknown as ClaudeClient);
  const settle = (id: string, message: Anthropic.Message) => {
    opts.ledger.settle(reservations.get(id)!, {
      id,
      model: opts.model,
      batch,
      usage: message.usage,
    });
    const reply = readReply(message);
    results.set(id, reply.ok ? { id, ok: true, text: reply.text } : { id, ok: false, error: reply.error });
  };
  // A request is SENT once it may have reached the API. From then on, a
  // failure releases its reservation only when the API said it was not
  // billed; any other failure holds its worst case as spent (`unknown`).
  const sent = new Set<string>();
  const fail = (id: string, error: string, billing: Billing = 'unknown') => {
    const r = reservations.get(id)!;
    if (billing === 'unbilled' || !sent.has(id)) {
      opts.ledger.release(r);
      results.set(id, { id, ok: false, error });
    } else {
      opts.ledger.holdUnknown(r, { id, model: opts.model, batch });
      results.set(id, {
        id,
        ok: false,
        error: `${error} (cost unknown: its worst case, $${r.usd.toFixed(4)}, is counted as spent)`,
      });
    }
  };

  try {
    if (batch) {
      await runBatch(client, requests, opts, effort, settle, fail, sent, log);
    } else {
      await runDirect(client, requests, opts, effort, settle, fail, sent);
    }
  } finally {
    // Anything not answered: released if it was never sent, else held.
    for (const r of requests) {
      if (!results.has(r.id)) fail(r.id, 'no result');
    }
  }
  return results;
}

async function runDirect(
  client: ClaudeClient,
  requests: readonly JobRequest[],
  opts: RunOptions,
  effort: Effort,
  settle: (id: string, m: Anthropic.Message) => void,
  fail: (id: string, error: string, billing?: Billing) => void,
  sent: Set<string>,
): Promise<void> {
  const queue = [...requests];
  const worker = async () => {
    for (let r = queue.shift(); r; r = queue.shift()) {
      sent.add(r.id);
      try {
        // Streamed so a long reply cannot trip the client's request timeout.
        const message = await client.messages.stream(paramsFor(opts.model, r, effort)).finalMessage();
        settle(r.id, message);
      } catch (err) {
        // An HTTP error answer (it carries a status) means the request was
        // refused, not run. Anything else (a dropped connection, an error
        // mid-stream) may have been billed.
        fail(r.id, errorText(err), refusedByApi(err) ? 'unbilled' : 'unknown');
      }
    }
  };
  const n = Math.max(1, Math.min(opts.concurrency ?? 4, requests.length));
  await Promise.all(Array.from({ length: n }, worker));
}

async function runBatch(
  client: ClaudeClient,
  requests: readonly JobRequest[],
  opts: RunOptions,
  effort: Effort,
  settle: (id: string, m: Anthropic.Message) => void,
  fail: (id: string, error: string, billing?: Billing) => void,
  sent: Set<string>,
  log: (line: string) => void,
): Promise<void> {
  // Counted as sent before the call: a create whose answer is lost may
  // still have made the batch.
  for (const r of requests) sent.add(r.id);
  let created: Awaited<ReturnType<ClaudeClient['messages']['batches']['create']>>;
  try {
    created = await client.messages.batches.create({
      requests: requests.map((r) => ({ custom_id: r.id, params: paramsFor(opts.model, r, effort) })),
    });
  } catch (err) {
    // An HTTP error answer means no batch was made.
    if (!refusedByApi(err)) throw err;
    for (const r of requests) fail(r.id, errorText(err), 'unbilled');
    return;
  }
  log(`${opts.ledger.job}: batch ${created.id} created.`);
  const pollMs = opts.pollMs ?? 30_000;
  const deadline = Date.now() + (opts.batchTimeoutMs ?? 55 * 60_000);
  let status = await client.messages.batches.retrieve(created.id);
  while (status.processing_status !== 'ended') {
    if (Date.now() > deadline) {
      log(`${opts.ledger.job}: batch ${created.id} not finished in time; cancelling it.`);
      await client.messages.batches.cancel(created.id);
      // Requests that finished before the cancel were billed: wait for the
      // batch to end and read them.
      const cancelDeadline = Date.now() + 10 * 60_000;
      do {
        await sleep(pollMs);
        status = await client.messages.batches.retrieve(created.id);
      } while (status.processing_status !== 'ended' && Date.now() < cancelDeadline);
      if (status.processing_status !== 'ended') {
        throw new Error(
          `Batch ${created.id} did not end after cancelling; its spend is not in the log. ` +
            'Check it in the Console before running again.',
        );
      }
      break;
    }
    await sleep(pollMs);
    status = await client.messages.batches.retrieve(created.id);
  }
  for await (const line of await client.messages.batches.results(created.id)) {
    const id = line.custom_id;
    switch (line.result.type) {
      case 'succeeded':
        settle(id, line.result.message);
        break;
      // Errored, expired and canceled batch requests are not billed.
      case 'errored':
        fail(id, `errored: ${JSON.stringify(line.result.error).slice(0, 300)}`, 'unbilled');
        break;
      default:
        fail(id, line.result.type, 'unbilled');
    }
  }
}

/** Whether a request ended with an HTTP error answer, so it never ran. */
function refusedByApi(err: unknown): boolean {
  return err instanceof Anthropic.APIError && typeof err.status === 'number';
}

/** Whether a failed request is known to be unbilled. */
type Billing = 'unbilled' | 'unknown';

/** A failed request as text, through the repository's redacting formatter (#2759). */
function errorText(err: unknown): string {
  const text = redactedError(err, { stack: false });
  return err instanceof Anthropic.APIError ? `API ${err.status ?? ''} ${text}` : text;
}
