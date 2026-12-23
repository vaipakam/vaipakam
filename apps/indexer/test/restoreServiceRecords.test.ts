/**
 * #4944 r4 — the service error record and the build history as their one shared
 * writer stores them are what the off-chain restore accepts. (The other
 * archived tables with a restore rule are checked in their writers' suites.)
 */
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { BUILD_HISTORY_SERVICES, buildValue, noteServiceBuild } from '@vaipakam/lib/buildHistory';
import { recordServiceError, routePattern } from '@vaipakam/lib/serviceErrors';
import { newRequestReference } from '@vaipakam/lib/requestReference';
import indexerWords from '../src/routeWords.json';
import agentWords from '../../agent/src/routeWords.json';
import { createSqliteD1 } from './helpers/sqliteD1';
import { restoreOf } from './helpers/restorable';

it('every route, reference and build the services record is restored', async () => {
  const h = createSqliteD1(
    ['0126_service_build_history.sql', '0131_service_errors.sql'].map((f) => readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8')),
  );
  const words = new Set<string>([...indexerWords, ...agentWords]);
  const paths = ['/', '//', '/12/0xabc/zz', ...[...words].map((w) => `/${w}/7/`), `/${[...words].slice(0, 40).join('/')}`];
  const builds = [buildValue('abcdef012345'), buildValue('abcdef012345-dirty'), buildValue(undefined), buildValue('junk')];
  for (const [i, p] of paths.entries()) {
    await recordServiceError(h.d1 as never, {
      service: 'indexer', method: 'GET', route: routePattern(p, words), status: 500, reference: newRequestReference(),
      referenceSource: 'service', build: builds[i % builds.length], versionId: null, at: 1_800_000_000 + i * 90_000,
    });
  }
  expect(restoreOf(h.db, 'service_errors').imported).toBe(paths.length);
  for (const [i, build] of builds.entries()) {
    await noteServiceBuild(h.d1 as never, { service: BUILD_HISTORY_SERVICES[i], build, versionId: null, source: 'self', at: 1_800_000_000 });
  }
  expect(restoreOf(h.db, 'service_build_history').imported).toBe(builds.length);
});
