import { useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';

// BrowserRouter can defer navigation. Reflect each keystroke immediately,
// then use the URL again once navigation (including Back) commits.
export function useFilters() {
  const location = useLocation();
  const [params, navigate] = useSearchParams();
  const [pending, setPending] = useState<{ key: string; next: URLSearchParams } | null>(null);
  const q = pending?.key === location.key ? pending.next : params;
  if (pending && pending.key !== location.key) setPending(null);
  const change = (key: string, value: string) => {
    const next = new URLSearchParams(q);
    if (value) next.set(key, value); else next.delete(key);
    setPending({ key: location.key, next });
    navigate(next, { replace: true });
  };
  return { q, change, navigate };
}
