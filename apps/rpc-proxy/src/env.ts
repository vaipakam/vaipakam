/**
 * The bindings `wrangler.jsonc` declares, typed. Every field is optional on
 * purpose: a binding a deployment lacks must read as "not configured", never
 * as a crash, and the handler says which one is missing.
 */
import type { RateLimitBinding } from '@vaipakam/lib/rateLimit';

/** A Secrets Store binding: the value is read per request, never at load. */
export interface SecretBinding {
  get(): Promise<string>;
}

export interface Env {
  /** CSV of exact origins whose pages may call the proxy. */
  FRONTEND_ORIGIN?: string;
  /** CSV of exact origins whose pages may send a passkey step (#4216). */
  PASSKEY_RELAY_ORIGIN?: string;
  /** The per-caller budget (one slot per HTTP request). */
  RPC_CALLER_RATELIMIT?: RateLimitBinding;
  /** The per-caller call budget, charged by the weight of the calls a
   *  request forwards (#1283). */
  RPC_CALL_RATELIMIT?: RateLimitBinding;
  /** The per-caller budget of the passkey relay route (#4216). */
  PASSKEY_RELAY_RATELIMIT?: RateLimitBinding;
  /** One upstream URL per served chain, named by `RPC_PROXY_CHAINS`. */
  [secret: `RPC_PROXY_${string}`]: SecretBinding | undefined;
  /** One relay service URL per route and chain, named by
   *  `passkeyRelaySecret`. Absent means the route is off on that chain. */
  [secret: `PASSKEY_RELAY_${'ONE' | 'TWO'}_${string}`]: SecretBinding | undefined;
}
