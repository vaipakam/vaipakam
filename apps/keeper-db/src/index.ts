/** The keeper programs' own way to their databases; see `service.ts`. */
import type { Env } from './env';
import { handleRequest } from './service';

export default {
  fetch: (req, env) => handleRequest(req, env),
} satisfies ExportedHandler<Env>;
