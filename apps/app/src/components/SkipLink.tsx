import type { MouseEvent, RefObject } from 'react';

/**
 * UX-031 — the first focusable element: a keyboard user can jump the nav and
 * land on the page content. Visually hidden until focused (see `.skip-link`).
 *
 * It moves focus itself instead of following its fragment. In the chain-only
 * copy the router lives in the URL fragment (HashRouter), so following
 * `#main-content` would replace the route and land on Not found (Codex #4630
 * r13). Focusing the landmark directly works the same in both builds; the
 * `href` stays so the link is still a link to assistive technology and works
 * with scripting off.
 */
export function SkipLink({ target, label }: { target: RefObject<HTMLElement | null>; label: string }) {
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    const main = target.current;
    if (!main) return;
    event.preventDefault();
    main.focus();
    main.scrollIntoView?.();
  };
  return (
    <a className="skip-link" href="#main-content" onClick={onClick}>
      {label}
    </a>
  );
}
