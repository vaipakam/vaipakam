import type { ReactNode } from 'react';

/** A titled card with native keyboard and touch disclosure behavior. */
export function DisclosureCard({
  title,
  id,
  testId,
  defaultOpen,
  as: Heading = 'h2',
  children,
}: {
  title: ReactNode;
  id?: string;
  testId?: string;
  defaultOpen?: boolean;
  as?: 'h2' | 'h3';
  children: ReactNode;
}) {
  return (
    <details className="disclosure-card" open={defaultOpen} data-testid={testId ?? id}>
      <summary id={id}><Heading>{title}</Heading></summary>
      <div className="disclosure-card-body">{children}</div>
    </details>
  );
}
