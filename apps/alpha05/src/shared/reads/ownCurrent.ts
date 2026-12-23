/**
 * An own read's answer while its latest read succeeded, else null.
 * `useOwnRead` keeps the last answer behind a failed re-read, and a list that
 * shows it says so with its stamp. A line or an action with no stamp of its
 * own takes this instead, so what it shows is never an earlier answer that
 * could not be read again.
 */
export function currentAnswer<T>(read: { data: T | null; error: string | null }): T | null {
  return read.error === null ? read.data : null;
}
