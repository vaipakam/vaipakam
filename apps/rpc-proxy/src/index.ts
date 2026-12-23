/**
 * Vaipakam RPC proxy Worker. Two routes, each with its own rules:
 *   - `/rpc/<chainId>`: chain reads (#1724), `proxy.ts`, what it forwards in
 *     `@vaipakam/lib/rpcProxyPolicy`;
 *   - `/bundler/<route>/<chainId>`: a passkey account's signed step to a
 *     relay service (#4216), `relay.ts` and `@vaipakam/lib/passkeyRelayPolicy`.
 */
import type { Env } from './env';
import { handle } from './proxy';
import { handleRelay, isRelayPath } from './relay';

export default {
  fetch(req: Request, env: Env): Promise<Response> {
    return isRelayPath(new URL(req.url).pathname) ? handleRelay(req, env) : handle(req, env);
  },
} satisfies ExportedHandler<Env>;
