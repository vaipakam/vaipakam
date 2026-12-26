import type { ReactNode } from 'react';
import { sectionServed, type ServiceSectionName } from './serviceGaps';

/**
 * The one way a page shows a section that rests on a service route of its own:
 * its content once the route is served (`serviceGaps.ts`), else `instead`, or
 * nothing. `serviceSectionMounts.test.ts` refuses a page that shows such a
 * section outside it.
 */
export function ServiceSection({ of, instead = null, children }: { of: ServiceSectionName; instead?: ReactNode; children: ReactNode }) {
  return <>{sectionServed(of) ? children : instead}</>;
}
