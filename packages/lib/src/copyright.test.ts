// SPDX-License-Identifier: BUSL-1.1
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { COPYRIGHT_HOLDER, copyrightLine, copyrightYears } from './copyright';

describe('copyright', () => {
  it('names the holder the license map names', () => {
    const map = JSON.parse(readFileSync(fileURLToPath(new URL('../../../licensing.json', import.meta.url)), 'utf8'));
    expect(map.copyright).toBe(`Copyright (c) 2026 ${COPYRIGHT_HOLDER}`);
  });

  it('shows one year in the first year and a range after it', () => {
    expect(copyrightYears(new Date('2026-12-31T23:59:59Z'))).toBe('2026');
    expect(copyrightYears(new Date('2028-01-01T00:00:00Z'))).toBe('2026–2028');
    expect(copyrightLine(new Date('2027-06-01T00:00:00Z'))).toBe('© 2026–2027 Rajasekar S P (proprietor of Vaipakam)');
  });
});
