// SPDX-License-Identifier: BUSL-1.1
/**
 * The copyright line the apps show (#4447). It is the one copy in app code of
 * the holder named in licensing.json, and check-licenses refuses a tree where
 * the two differ, so a change of holder is one edit to the map and one here.
 *
 * The year range runs from the first year of the repository's history to the
 * year the page is shown. The holder is a name, so it is never translated.
 */

/** The copyright holder, exactly as licensing.json and the LICENSE files name it. */
export const COPYRIGHT_HOLDER = 'Rajasekar S P (proprietor of Vaipakam)';

/** The first year of the repository's history. */
export const COPYRIGHT_FIRST_YEAR = 2026;

/** "2026" in the first year, "2026–2027" after it. */
export function copyrightYears(now: Date = new Date()): string {
  const year = now.getUTCFullYear();
  return year > COPYRIGHT_FIRST_YEAR ? `${COPYRIGHT_FIRST_YEAR}–${year}` : String(COPYRIGHT_FIRST_YEAR);
}

/** "© 2026 Rajasekar S P (proprietor of Vaipakam)". */
export function copyrightLine(now: Date = new Date()): string {
  return `© ${copyrightYears(now)} ${COPYRIGHT_HOLDER}`;
}

/** Where the licenses are explained. */
export const LICENSING_URL = 'https://github.com/vaipakam/vaipakam/blob/main/LICENSING.md';
