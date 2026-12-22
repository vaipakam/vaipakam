import type { ReactNode } from 'react';

const shapes = {
  display: 'M3 4h18v12H3z M8 20h8 M12 16v4',
  mode: 'M4 6h16 M4 12h16 M4 18h16 M8 4v4 M16 10v4 M10 16v4',
  theme: 'M20.9 13.3A9 9 0 0 1 10.7 3.1a9 9 0 1 0 10.2 10.2Z',
  language: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z M3 12h18 M12 3c-5 5-5 13 0 18 5-5 5-13 0-18Z',
  wallet: 'M4 6h15v14H4a1 1 0 0 1-1-1V6a2 2 0 0 1 2-2h12 M15 10h6v6h-6a3 3 0 0 1 0-6Z M16 13h.01',
  risk: 'M12 22s7-3 7-9V5l-7-3-7 3v8c0 6 7 9 7 9Z M12 8v4 M12 16h.01',
  approvals: 'M6 3h9l3 3v15H6z M14 3v4h4 M9 14l2 2 4-4',
  passkeys: 'M14 3a5 5 0 0 0-5 7l-6 6v4h4v-3h3v-3l2-2a5 5 0 1 0 2-9Z M15 8h.01',
  fees: 'M5 19 19 5 M9 7a2 2 0 1 0-4 0 2 2 0 0 0 4 0Z M19 17a2 2 0 1 0-4 0 2 2 0 0 0 4 0Z',
  terms: 'M5 3h10l4 4v14H5z M14 3v5h5 M8 12h8 M8 16h8',
  alerts: 'M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9 M10 21h4',
  privacy: 'M5 10h14v11H5z M8 10V7a4 4 0 1 1 8 0v3 M12 14v3',
  data: 'M20 6c0 2-3.6 4-8 4s-8-2-8-4 3.6-4 8-4 8 2 8 4Z M4 6v12c0 2 3.6 4 8 4s8-2 8-4V6 M4 12c0 2 3.6 4 8 4s8-2 8-4',
  automation: 'M3 12a9 9 0 0 1 15-7l3 3 M21 3v5h-5 M21 12a9 9 0 0 1-15 7l-3-3 M3 21v-5h5',
  keepers: 'M13 2 4 14h7l-1 8 10-12h-7z',
  sharing: 'M10 13a4 4 0 0 0 6 0l4-4a4 4 0 0 0-6-6l-2 2 M14 11a4 4 0 0 0-6 0l-4 4a4 4 0 0 0 6 6l2-2',
  contacts: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z M22 21v-2a4 4 0 0 0-3-3.9 M16 3.1a4 4 0 0 1 0 7.8',
  install: 'M12 3v12 M7 10l5 5 5-5 M4 16v5h16v-5',
};

type Topic = keyof typeof shapes;

/** Settings destinations and fields are always identified by their text. */
export function SettingsTopic({ icon, children, hint }: { icon: Topic; children: ReactNode; hint?: string }) {
  return (
    <span className="settings-topic">
      <svg aria-hidden="true" focusable="false" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <path d={shapes[icon]} />
      </svg>
      <span>{children}{hint && <small>{hint}</small>}</span>
    </span>
  );
}
