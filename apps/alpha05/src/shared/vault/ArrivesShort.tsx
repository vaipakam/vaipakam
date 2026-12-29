import { useCopy } from '../copy/useCopy';
import { Notice } from '../ui/Notice';

/** Says that less than the whole amount would arrive, and lets the owner
 *  agree to exactly that figure. Nothing is agreed without the press. */
export function ArrivesShort({ arrives, exact, onAccept }: { arrives: bigint; exact: (v: bigint) => string; onAccept: (least: bigint) => void }) {
  const { text, format } = useCopy();
  if (arrives === 0n) return null;
  return (
    <Notice tone="warn" tier="B">
      {text('arrives.why')}{' '}
      <button type="button" className="btn" onClick={() => onAccept(arrives)} data-testid="arrives-accept">
        {format('arrives.accept', { arrives: exact(arrives) })}
      </button>
    </Notice>
  );
}
