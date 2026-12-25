import { describe, expect, it } from 'vitest';
import { gaps } from '@vaipakam/lib/servicePaths';
import { SERVICE_SECTIONS, sectionServed, type ServiceSectionName } from './serviceGaps';

const gap = (issue: number, app = 'alpha05') => ({ app, path: '/x', issue });

describe('sectionServed', () => {
  it('hides a section while one of its routes is still to come', () => {
    expect(sectionServed('goals', [gap(SERVICE_SECTIONS.goals)], undefined)).toBe(false);
  });
  it('shows it once no route of its own is missing', () => {
    expect(sectionServed('goals', [], undefined)).toBe(true);
    expect(sectionServed('goals', [gap(SERVICE_SECTIONS.unrecognised)], undefined)).toBe(true);
  });
  it('reads only this app\'s gaps', () => {
    expect(sectionServed('goals', [gap(SERVICE_SECTIONS.goals, 'alpha06')], undefined)).toBe(true);
  });
  it('shows every section where a stand-in answers every route', () => {
    expect(sectionServed('goals', [gap(SERVICE_SECTIONS.goals)], '1')).toBe(true);
    expect(sectionServed('goals', [gap(SERVICE_SECTIONS.goals)], '0')).toBe(false);
  });
  it('covers every gap of this app, so none is left showing a section with no service', () => {
    const covered = new Set<number>(Object.values(SERVICE_SECTIONS));
    expect(gaps.filter((g) => g.app === 'alpha05' && !covered.has(g.issue))).toEqual([]);
  });
  it('follows the shared list as it stands', () => {
    for (const s of Object.keys(SERVICE_SECTIONS) as ServiceSectionName[])
      expect(sectionServed(s, gaps, undefined)).toBe(!gaps.some((g) => g.app === 'alpha05' && g.issue === SERVICE_SECTIONS[s]));
  });
});
