import { useEffect, useRef, type ReactNode } from 'react';
import { useLocation } from 'react-router-dom';

/** Keep a linked heading in view as earlier sections load, until the reader interacts. */
export function SectionHeading({ id, children, as: Heading = 'h2' }: { id: string; children: ReactNode; as?: 'h2' | 'h3' }) {
  const { hash } = useLocation();
  const ref = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    const heading = ref.current;
    if (!heading || hash !== `#${id}`) return;

    heading.focus({ preventScroll: true });
    heading.scrollIntoView({ block: 'center' });

    const page = heading.closest('main');
    if (!page) return;
    const resize = new ResizeObserver(() => {
      if (document.activeElement !== heading) return;
      const { top, bottom } = heading.getBoundingClientRect();
      if (top < 0 || bottom > window.innerHeight) heading.scrollIntoView({ block: 'center' });
    });
    resize.observe(page);
    const stop = () => {
      resize.disconnect();
      window.removeEventListener('pointerdown', stop, true);
      window.removeEventListener('keydown', stop, true);
      window.removeEventListener('wheel', stop, true);
      heading.removeEventListener('blur', stop);
    };
    window.addEventListener('pointerdown', stop, { capture: true, passive: true });
    window.addEventListener('keydown', stop, true);
    window.addEventListener('wheel', stop, { capture: true, passive: true });
    heading.addEventListener('blur', stop);
    return stop;
  }, [hash, id]);

  return <Heading id={id} tabIndex={-1} ref={ref}>{children}</Heading>;
}
