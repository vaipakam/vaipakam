/**
 * Test setup: Node's SQLite refuses what the hosted SQLite refuses.
 *
 * Every test database of a service that runs on D1 or Durable Object
 * storage is a `DatabaseSync`, whichever adapter a test wraps it in, so the
 * limit is put on `DatabaseSync.prototype.prepare` and no adapter has to
 * remember it. A service lists this file in its vitest `setupFiles`.
 */
import { DatabaseSync } from 'node:sqlite';
import { assertCompoundTerms } from '../src/d1Limits';

const stock = DatabaseSync.prototype.prepare;
DatabaseSync.prototype.prepare = function prepare(this: DatabaseSync, ...args: Parameters<typeof stock>) {
  assertCompoundTerms(args[0]);
  return stock.apply(this, args);
};
