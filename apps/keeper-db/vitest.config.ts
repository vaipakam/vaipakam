import { defineConfig } from 'vitest/config';

/** apps/keeper-db unit tests. The handler uses only `Request`, `Response` and
 *  `crypto.subtle`, and the databases are real SQLite in memory. */
export default defineConfig({
  test: { environment: 'node', include: ['test/**/*.test.ts'] },
});
