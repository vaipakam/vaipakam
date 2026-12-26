/**
 * What a reorg rebuild does with each chain-scoped table is decided table by
 * table (`src/reorgRebuildDecisions.json`), and a table with no decision is
 * refused.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createSqliteD1 } from './helpers/sqliteD1';
import { KEEP_ON_DIAMOND_CHANGE, REBUILD_DECISIONS, listChainScopedTables } from '../src/deploymentEpoch';
import { chainScopedTables, rebuildDecisionProblems } from '../scripts/lib/rebuild-decisions.mjs';

const DIR = new URL('../migrations/', import.meta.url);
const migrations = readdirSync(DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()
  .map((f) => readFileSync(new URL(f, DIR), 'utf8'));

const check = (decisions: unknown, chainScoped: string[] = ['queue', 'record', 'mine']) =>
  rebuildDecisionProblems({
    chainScoped,
    recordTable: 'record',
    keptOnDiamondChange: { mine: 'the user’s' },
    decisions,
    classOf: (t: string) => ({ born: 'born-off-chain', mixed: 'hybrid' })[t] ?? 'replay-derived',
    projectionOf: (t: string) => (t === 'mixed' ? { status: 'active' } : null),
  });

describe('every chain-scoped table is decided', () => {
  it('reads the same tables from the migrations as the migrated schema holds', async () => {
    const live = await listChainScopedTables(createSqliteD1(migrations).d1);
    expect([...chainScopedTables(migrations)].sort()).toEqual(live);
    const decided = live.filter((t) => Object.hasOwn(REBUILD_DECISIONS, t) || Object.hasOwn(KEEP_ON_DIAMOND_CHANGE, t));
    expect(live.filter((t) => !decided.includes(t))).toEqual(['indexer_deployment']);
  });

  it('refuses a table with no decision, whatever its restore class', () => {
    expect(check({ queue: { do: 'keep', reason: 'live work' } })).toEqual([]);
    expect(check({}).join()).toContain('queue has no decision for a rebuild');
    expect(check(undefined)).toHaveLength(1);
  });

  it('refuses a decision that names nothing, says nothing, or contradicts what the rows are', () => {
    const ok = { queue: { do: 'clear', reason: 'read again' } };
    expect(check({ ...ok, gone: { do: 'clear', reason: 'x' } }).join()).toContain('gone: no such table');
    expect(check({ ...ok, mine: { do: 'clear', reason: 'x' } }).join()).toContain('mine: already kept');
    expect(check({ ...ok, record: { do: 'clear', reason: 'x' } }).join()).toContain('record: the epoch record');
    expect(check({ queue: { do: 'clear', reason: ' ' } }).join()).toContain('needs a reason');
    expect(check({ queue: { do: 'wipe', reason: 'x' } }).join()).toContain('"do" must be one of');
    expect(check({ queue: { do: 'clear', reason: 'x', set: { a: 1 } } }).join()).toContain('"set" means nothing for clear');
    expect(check({ queue: { do: 'clear', reason: 'x', keepWhereNull: 'a; b' } }).join()).toContain('must name one column');
    expect(check({ queue: { do: 'restart', reason: 'x' } }).join()).toContain('needs a non-empty set');
    expect(check({ born: { do: 'clear', reason: 'x' } }, ['born']).join()).toContain('must keep them');
    expect(check({ mixed: { do: 'keep', reason: 'x' } }, ['mixed']).join()).toContain('project is for the hybrid tables');
    const project = { do: 'project', reason: 'x', set: { status: 'filled' }, pendingThrough: 'p', touch: 't' };
    expect(check({ mixed: project }, ['mixed']).join()).toContain("must equal the restore converter's");
    expect(check({ mixed: { ...project, set: { status: 'active' } } }, ['mixed'])).toEqual([]);
  });
});
