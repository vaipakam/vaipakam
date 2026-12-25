/**
 * Whether a section's service is in place. A section that rests on a route of
 * the indexer or the agent is shown only once that route is served in the same
 * tree. The one list of routes still to come is the `gaps` of
 * `packages/lib/scripts/service-paths.json`, which `check-service-paths.mjs`
 * keeps true: the change that adds a route must remove its gap, and that alone
 * brings the section back. So there is no second switch to remember.
 */
import { gaps } from '@vaipakam/lib/servicePaths';

export interface ServiceGap {
  app: string;
  path: string;
  issue: number;
}

/** The sections that rest on a service of their own, by the issue that asks
 *  for its routes. */
export const SERVICE_SECTIONS = { watchLoan: 3769, goals: 3771, unrecognised: 3435 } as const;
export type ServiceSectionName = keyof typeof SERVICE_SECTIONS;

/** Whether every route `section` asks for is served. `answered` is the
 *  browser tests' setting: their stand-in service answers every route. */
export function sectionServed(
  section: ServiceSectionName,
  list: readonly ServiceGap[] = gaps,
  answered: string | undefined = import.meta.env.VITE_SERVICE_GAPS_ANSWERED,
): boolean {
  return answered === '1' || !list.some((g) => g.app === 'alpha05' && g.issue === SERVICE_SECTIONS[section]);
}
