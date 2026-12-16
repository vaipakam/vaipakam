import { useCallback, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';

/** Land on a linked section when its route or wallet data finishes loading. */
export function SectionHeading({ id, children }: { id: string; children: ReactNode }) {
  const { hash } = useLocation();
  const focusOnArrival = useCallback((heading: HTMLHeadingElement | null) => {
    if (heading && hash === `#${id}`) heading.focus();
  }, [hash, id]);
  return <h2 id={id} tabIndex={-1} ref={focusOnArrival}>{children}</h2>;
}
