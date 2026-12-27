/**
 * A tick on a final step is given for what the step shows: an address, a fee,
 * a share. It is stored as WHAT it was given for, never as a bare yes, so it
 * stands only while the step still shows exactly that. When the reader or a
 * refresh changes it, the tick comes off by itself and is asked again.
 */
export type ConsentSubject = string;

/** What a tick covers, as one key. Null while any part is not known: nothing
 *  can be ticked for a figure that is not there. */
export function consentSubject(...parts: readonly (string | number | bigint | null | undefined)[]): ConsentSubject | null {
  return parts.some((p) => p === null || p === undefined || p === '') ? null : parts.map((p) => String(p).toLowerCase()).join(':');
}

/** Whether a tick given for `givenFor` still covers what the step shows. */
export function consentStands(givenFor: ConsentSubject | null | undefined, now: ConsentSubject | null): boolean {
  return now !== null && givenFor === now;
}
