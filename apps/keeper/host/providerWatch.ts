/**
 * A service's watch over its networks' providers (#4921): posts the notices
 * `src/providerNotices.ts` finds due, and keeps this machine's own record of
 * which provider answered last on each network.
 *
 * It uses no database, so it says the same in chain-only mode (#4850) and with
 * either database down: the health is this process's own, the notices go
 * straight to the operator chat, and what was already said is kept in
 * `providers.json` in the service's own state directory, so a restart does not
 * say it again. It asks the providers nothing and holds back no tick.
 */
import type { WorkerEnv } from '../src/env';
import { postToTelegram } from '../src/opsAlert';
import { parseNoticeMemory, providerNotices, servingText, type NoticeMemory } from '../src/providerNotices';
import { networkHealth, type NetworkHealth } from '../src/providers';
import { ChainOnlyStore, DEFAULT_STATE_DIR } from './chainOnlyStore';

export const PROVIDERS_FILE = 'providers.json';

type Store = Pick<ChainOnlyStore, 'readJson' | 'writeJson'>;

export interface ProviderWatchDeps {
  log: (line: string) => void;
  /** Who the notices speak for; the keeper unless given. */
  service?: string;
  /** Injected for tests. */
  store?: Store;
  /** Injected for tests; defaults to a Telegram post with the ops bot. Answers whether Telegram accepted it. */
  post?: (token: string, chatId: string, line: string) => Promise<boolean>;
  health?: () => NetworkHealth[];
  now?: () => number;
}

const storeOf = (env: { CHAIN_ONLY_STATE_DIR?: string }): Store => new ChainOnlyStore(env.CHAIN_ONLY_STATE_DIR?.trim() || DEFAULT_STATE_DIR);

/** One look per call; a call made while the last one still posts does nothing. */
export function createProviderWatch(deps: ProviderWatchDeps) {
  const now = deps.now ?? Date.now;
  const health = deps.health ?? networkHealth;
  const post = deps.post ?? postToTelegram;
  let memory: NoticeMemory | null = null;
  let written = '';
  let busy = false;

  return async (env: Pick<WorkerEnv, 'TG_OPS_BOT_TOKEN' | 'TG_OPS_CHAT_ID' | 'CHAIN_ONLY_STATE_DIR'>): Promise<void> => {
    if (busy) return;
    busy = true;
    try {
      const store = deps.store ?? storeOf(env);
      if (memory === null) {
        const read = store.readJson(PROVIDERS_FILE);
        if (read.state === 'unreadable') deps.log(`provider notices already sent are not known: ${read.reason}`);
        memory = parseNoticeMemory(read.state === 'read' ? (read.value as { said?: unknown } | null)?.said : null);
      }
      const nets = health();
      const token = env.TG_OPS_BOT_TOKEN?.trim();
      const chat = env.TG_OPS_CHAT_ID?.trim();
      for (const n of providerNotices(nets, memory, now(), deps.service)) {
        deps.log(n.text);
        // With no chat configured the log is where it is said. A post that is
        // not accepted stays due, so the next tick tries it again.
        if (token && chat && !(await post(token, chat, n.text).catch(() => false))) {
          deps.log('provider notice not accepted by Telegram; tried again next tick');
          continue;
        }
        const { [n.key]: _said, ...rest } = memory;
        memory = n.then === null ? rest : { ...rest, [n.key]: n.then };
      }
      if (nets.length === 0) return;
      const serving = servingText(nets);
      const record = JSON.stringify([serving, memory]);
      // Written only when it changed; `at` is when it last did.
      if (record === written) return;
      store.writeJson(PROVIDERS_FILE, { at: now(), serving, said: memory });
      written = record;
    } catch (err) {
      deps.log(`provider record not kept (${(err as NodeJS.ErrnoException)?.code ?? 'error'})`);
    } finally {
      busy = false;
    }
  };
}

/** This machine's own record, for `--status`; null when there is none to read. */
export function readServing(env: { CHAIN_ONLY_STATE_DIR?: string }, store: Store = storeOf(env)): { serving: string; atMs: number } | null {
  const read = store.readJson(PROVIDERS_FILE);
  if (read.state !== 'read') return null;
  const v = read.value as { serving?: unknown; at?: unknown } | null;
  return typeof v?.serving === 'string' && typeof v.at === 'number' ? { serving: v.serving, atMs: v.at } : null;
}
