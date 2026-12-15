import { useCopy, type CopyKey } from '../../shared/copy/useCopy';
import { LOAN_STATUS_FALLBACK_PENDING, loanStatusName } from '../../shared/positions/model';
import type { Role } from '../../shared/positions/loanView';
import { WhyLink } from '../../shared/help/WhyLink';

/** The loan's status, as one line. */
export function StatusLine({ status }: { status: number }) {
  const { text, format } = useCopy();
  const name = loanStatusName(status);
  const KEYS: Record<string, CopyKey> = {
    active: 'position.statusActive',
    fallback: 'position.statusFallback',
    repaid: 'positions.statusRepaid',
    defaulted: 'positions.statusDefaulted',
    settled: 'positions.statusSettled',
    matched: 'position.statusMatchedOpen',
  };
  const adverse = status === LOAN_STATUS_FALLBACK_PENDING || name === 'defaulted';
  const key = KEYS[name];
  return (
    <p className={adverse ? 'tier-a stage' : 'tier-b'} data-status={name} data-testid="position-status">
      {key ? text(key) : format('positions.statusUnknown', { number: String(status) })}
    </p>
  );
}

/** The reader's role on the loan: the sides their wallet holds now. */
export function RoleLine({ role }: { role: Role | null }) {
  const key: CopyKey =
    role === null
      ? 'position.roleConfirming'
      : role.lender && role.borrower
        ? 'position.roleBoth'
        : role.lender
          ? 'position.roleLender'
          : role.borrower
            ? 'position.roleBorrower'
            : 'position.roleNone';
  return (
    <div
      data-testid="position-role"
      data-role={role === null ? 'confirming' : role.lender && role.borrower ? 'both' : role.lender ? 'lender' : role.borrower ? 'borrower' : 'none'}
    >
      <WhyLink summaryKey={key} detailKey="position.roleWhy" />
    </div>
  );
}
