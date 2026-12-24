import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { signedUnexpiredSql } from './offerTermSql';
import { signedOfferEndsAt, signedOfferUnexpired } from './signedOfferEnd';

describe('when a signed order ends (#4944 r6)', () => {
  it('ends at its expiry, and after its signature deadline', () => {
    expect(signedOfferEndsAt(0, 0)).toBeNull();
    expect(signedOfferEndsAt(100, 0)).toBe(100);
    expect(signedOfferEndsAt(0, 100)).toBe(101);
    expect(signedOfferEndsAt(100, 100)).toBe(100);
    expect(signedOfferEndsAt(101, 100)).toBe(101);
    expect(signedOfferEndsAt(102, 100)).toBe(101);
  });

  it('reads the same in SQL at every boundary', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE s (expires_at INTEGER, deadline INTEGER)');
    for (const expiresAt of [0, 99, 100, 101]) {
      for (const deadline of [0, 99, 100, 101]) {
        db.exec('DELETE FROM s');
        db.prepare('INSERT INTO s VALUES (?, ?)').run(expiresAt, deadline);
        for (const at of [98, 99, 100, 101, 102]) {
          const row = db.prepare(`SELECT ${signedUnexpiredSql('', '?1')} AS open FROM s`).get(at) as { open: number };
          expect(row.open === 1, `${expiresAt}/${deadline} at ${at}`).toBe(signedOfferUnexpired(expiresAt, deadline, at));
        }
      }
    }
  });
});
