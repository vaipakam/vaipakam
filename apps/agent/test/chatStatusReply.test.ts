/**
 * What the bot answers to `start`, `help` and `stop`, through the Worker's
 * own entry point: whether this chat is linked, and where that is changed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index';
import type { WorkerEnv } from '../src/env';
import { webhookSecret } from '../src/telegram';

const TOKEN = 'test-bot-token';
const WALLET = '0x1111111111111111111111111111111111112222';

function setUp(linksOfChat: () => Promise<{ wallet: string; chainId: number }[]>, locale: string | null = null) {
  const sent: { chat_id: string; text: string }[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(init.body as string));
    return new Response('{"ok":true}');
  }));
  const env = {
    TG_BOT_TOKEN: { get: async () => TOKEN },
    TG_STATE: { idFromName: () => 'id', get: () => ({ linksOfChat, phraseMarksOf: async (items: unknown[]) => items.map(() => null) }) },
    DB: { prepare: () => ({ bind: () => ({ first: async () => ({ locale }) }) }) },
  } as unknown as WorkerEnv;
  const post = async (text: string, type = 'private', secret?: string) =>
    worker.fetch(
      new Request('https://agent.example/tg/webhook', {
        method: 'POST',
        headers: { 'X-Telegram-Bot-Api-Secret-Token': secret ?? (await webhookSecret(TOKEN)) },
        body: JSON.stringify({ update_id: 1, message: { chat: { id: 42, type }, text } }),
      }),
      env,
      { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as unknown as ExecutionContext,
    );
  return { sent, post };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the answer to a plain start', () => {
  it('names the linked wallet and network', async () => {
    const { sent, post } = setUp(async () => [{ wallet: WALLET, chainId: 84532 }]);
    expect((await post('/start')).status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.chat_id).toBe('42');
    expect(sent[0]!.text).toContain('This chat is linked to wallet 0x111111…112222 on Base Sepolia.');
  });

  it("uses the owner's language", async () => {
    const { sent, post } = setUp(async () => [{ wallet: WALLET, chainId: 84532 }], 'de');
    await post('Stop');
    expect(sent[0]!.text).toContain('Dieser Chat ist verknüpft mit');
  });

  it('says how to link a chat that is not linked', async () => {
    const { sent, post } = setUp(async () => []);
    await post('Start');
    expect(sent[0]!.text).toMatch(/not linked to any wallet.*link Telegram there/);
  });

  it('never calls a chat unlinked when the links cannot be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { sent, post } = setUp(async () => Promise.reject(new Error('unreachable')));
    expect((await post('/start')).status).toBe(200);
    expect(sent[0]!.text).toContain('could not be checked');
    expect(sent[0]!.text).not.toContain('not linked');
  });

  it('answers nothing in a group, to other chat, or to a caller that is not Telegram', async () => {
    const { sent, post } = setUp(async () => [{ wallet: WALLET, chainId: 84532 }]);
    expect((await post('/start', 'group')).status).toBe(200);
    expect((await post('hello')).status).toBe(200);
    expect((await post('/start', 'private', 'wrong')).status).toBe(401);
    expect(sent).toEqual([]);
  });
});
