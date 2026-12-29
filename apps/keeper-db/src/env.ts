import type { KeeperDbCaller } from '@vaipakam/lib/keeperDbPolicy';

/** The bindings and secrets. Every field is optional on purpose: what a
 *  deployment lacks must read as "not configured", never as a crash. */
export interface Env {
  /** The database shared with the indexer and the agent. */
  DB?: D1Database;
  /** The keeper's private database. */
  KEEPER_DB?: D1Database;
  /** One token per program, set with `wrangler secret put`. */
  KEEPER_TOKEN?: string;
  AUTO_PAUSE_TOKEN?: string;
  SAFETY_RELAYER_TOKEN?: string;
}

/** The secret that holds each program's token. */
export const TOKEN_OF: Readonly<Record<KeeperDbCaller, 'KEEPER_TOKEN' | 'AUTO_PAUSE_TOKEN' | 'SAFETY_RELAYER_TOKEN'>> = {
  keeper: 'KEEPER_TOKEN',
  'auto-pause': 'AUTO_PAUSE_TOKEN',
  'safety-relayer': 'SAFETY_RELAYER_TOKEN',
};
