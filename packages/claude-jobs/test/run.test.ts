import { describe, expect, it } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import { SpendLedger, BudgetExceededError } from '../src/ledger.ts';
import { paramsFor, runJobs, type BatchResultLine, type ClaudeClient } from '../src/run.ts';

const message = (text: string, stop: string = 'end_turn'): Anthropic.Message =>
  ({
    id: 'm',
    type: 'message',
    role: 'assistant',
    model: 'claude-sonnet-5-5',
    content: [{ type: 'text', text, citations: null }],
    stop_reason: stop,
    stop_sequence: null,
    usage: { input_tokens: 100, output_tokens: 50 },
  }) as unknown as Anthropic.Message;

function fakeClient(reply: (prompt: string) => Anthropic.Message | Error) {
  const sent: Anthropic.MessageCreateParamsNonStreaming[] = [];
  let batchReqs: Array<{ custom_id: string; params: Anthropic.MessageCreateParamsNonStreaming }> = [];
  const client: ClaudeClient = {
    messages: {
      stream(params) {
        sent.push(params);
        const prompt = (params.messages[0].content as string);
        return {
          finalMessage: async () => {
            const r = reply(prompt);
            if (r instanceof Error) throw r;
            return r;
          },
        };
      },
      batches: {
        async create(p) {
          batchReqs = p.requests;
          return { id: 'b1' };
        },
        async retrieve() {
          return { id: 'b1', processing_status: 'ended' };
        },
        async cancel() {
          return {};
        },
        async results() {
          const lines: BatchResultLine[] = batchReqs.map((r) => {
            const out = reply(r.params.messages[0].content as string);
            return out instanceof Error
              ? { custom_id: r.custom_id, result: { type: 'errored', error: { error: { type: 'api_error' } } } }
              : { custom_id: r.custom_id, result: { type: 'succeeded', message: out } };
          });
          return (async function* () {
            yield* lines;
          })();
        },
      },
    },
  };
  return { client, sent, batchReqs: () => batchReqs };
}

describe('paramsFor', () => {
  it('turns thinking off the way each model accepts and asks for low effort', () => {
    const req = { id: 'a', prompt: 'p', maxTokens: 100 };
    expect(paramsFor('claude-sonnet-5-5', req, 'low')).toMatchObject({
      thinking: { type: 'between_tools' },
      output_config: { effort: 'low' },
    });
    expect(paramsFor('claude-haiku-5-5', req, 'low')).toMatchObject({ thinking: { type: 'disabled' } });
    expect(paramsFor('claude-opus-5-5', req, 'low')).not.toHaveProperty('thinking');
  });
});

describe('runJobs', () => {
  it('sends each request, settles its real cost and returns its text', async () => {
    const { client, sent } = fakeClient((p) => message(`T:${p}`));
    const ledger = new SpendLedger({ capUsd: 5, job: 't' });
    const out = await runJobs(
      [
        { id: 'a', prompt: 'one', maxTokens: 1000 },
        { id: 'b', prompt: 'two', maxTokens: 1000 },
      ],
      { model: 'claude-sonnet-5-5', ledger, client, log: () => {} },
    );
    expect(sent).toHaveLength(2);
    expect(out.get('a')).toEqual({ id: 'a', ok: true, text: 'T:one' });
    expect(ledger.ownEntries()).toHaveLength(2);
    expect(ledger.spentUsd()).toBeCloseTo(2 * (100 * 2 + 50 * 10) / 1e6);
    expect(ledger.remainingUsd()).toBeCloseTo(5 - ledger.spentUsd());
  });

  it('refuses the whole job when its worst case passes the cap, sending nothing', async () => {
    const { client, sent } = fakeClient(() => message('x'));
    const ledger = new SpendLedger({ capUsd: 0.5, job: 't' });
    await expect(
      runJobs(
        [
          { id: 'a', prompt: 'p', maxTokens: 30_000 },
          { id: 'b', prompt: 'p', maxTokens: 30_000 },
        ],
        { model: 'claude-sonnet-5-5', ledger, client, log: () => {} },
      ),
    ).rejects.toBeInstanceOf(BudgetExceededError);
    expect(sent).toHaveLength(0);
    expect(ledger.remainingUsd()).toBeCloseTo(0.5);
  });

  it('reports a refusal or a cut-off reply as a failure but still logs its cost', async () => {
    const { client } = fakeClient((p) => message('x', p === 'r' ? 'refusal' : 'max_tokens'));
    const ledger = new SpendLedger({ capUsd: 5, job: 't' });
    const out = await runJobs(
      [
        { id: 'r', prompt: 'r', maxTokens: 100 },
        { id: 'm', prompt: 'm', maxTokens: 100 },
      ],
      { model: 'claude-sonnet-5-5', ledger, client, log: () => {} },
    );
    expect(out.get('r')).toMatchObject({ ok: false, error: expect.stringMatching(/declined/) });
    expect(out.get('m')).toMatchObject({ ok: false, error: expect.stringMatching(/max_tokens/) });
    expect(ledger.ownEntries()).toHaveLength(2);
  });

  it('releases the reservation of a request that failed to send', async () => {
    const { client } = fakeClient(() => new Error('network'));
    const ledger = new SpendLedger({ capUsd: 5, job: 't' });
    const out = await runJobs([{ id: 'a', prompt: 'p', maxTokens: 100 }], {
      model: 'claude-sonnet-5-5', ledger, client, log: () => {},
    });
    expect(out.get('a')).toMatchObject({ ok: false, error: expect.stringContaining('network') });
    expect(ledger.spentUsd()).toBe(0);
    expect(ledger.remainingUsd()).toBe(5);
  });

  it('runs a batch at half price and maps results by id', async () => {
    const { client, batchReqs } = fakeClient((p) => (p === 'bad' ? new Error('x') : message(`T:${p}`)));
    const ledger = new SpendLedger({ capUsd: 5, job: 't' });
    const out = await runJobs(
      [
        { id: 'a', prompt: 'one', maxTokens: 100 },
        { id: 'b', prompt: 'bad', maxTokens: 100 },
      ],
      { model: 'claude-sonnet-5-5', ledger, client, batch: true, pollMs: 1, log: () => {} },
    );
    expect(batchReqs().map((r) => r.custom_id)).toEqual(['a', 'b']);
    expect(out.get('a')).toEqual({ id: 'a', ok: true, text: 'T:one' });
    expect(out.get('b')).toMatchObject({ ok: false });
    expect(ledger.spentUsd()).toBeCloseTo((100 * 2 + 50 * 10) / 1e6 / 2);
    expect(ledger.ownEntries()[0].batch).toBe(true);
  });

  it('refuses a bad or repeated id', async () => {
    const ledger = new SpendLedger({ capUsd: 5, job: 't' });
    const { client } = fakeClient(() => message('x'));
    await expect(
      runJobs([{ id: 'a b', prompt: 'p', maxTokens: 1 }], { model: 'claude-sonnet-5-5', ledger, client }),
    ).rejects.toThrow(/not a valid/);
    await expect(
      runJobs(
        [
          { id: 'a', prompt: 'p', maxTokens: 1 },
          { id: 'a', prompt: 'p', maxTokens: 1 },
        ],
        { model: 'claude-sonnet-5-5', ledger, client },
      ),
    ).rejects.toThrow(/twice/);
  });
});
