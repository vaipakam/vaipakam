/**
 * Claims, for the accounts this wallet manages: when a wallet is replaced,
 * its account keeps its positions and its vault, and the wallet that replaced
 * it acts for it. Each such account is listed with its loan payouts, its
 * borrowing reserves and the offer money set apart for it, read as the account's own, through the same cards and
 * flows as the wallet's own. Everything is paid into that account's vault;
 * none of it is counted in the wallet's totals or in Claim everything.
 *
 * A claim or a withdrawal still in progress keeps its account drawn, also
 * when the list of accounts cannot be read.
 */
import type { OwnStateClient } from '../../chain/ownRail';
import type { SupportedChain } from '../../chain/chains';
import { readLoanClaimRows } from '../../shared/claims/loanClaimRows';
import { KeptAmounts, useManagedKeptAccounts } from '../../shared/claims/KeptAmounts';
import { useManagedReserveAccounts, Reserves } from '../../shared/claims/Reserves';
import { useCopy } from '../../shared/copy/useCopy';
import { readPositionBook } from '../../shared/positions/reads';
import { readRetiredAccountsOf, retiredAccountsKey } from '../../shared/protection/manager';
import { useTokenMeta } from '../../shared/reads/tokens';
import { useOwnRead } from '../../shared/reads/useOwnRead';
import type { FrozenState } from '../../shared/sanctions/posture';
import { reviewIdentity } from '../../shared/ui/ActionFlow';
import { shortAddress } from '../../shared/ui/format';
import { OwnStamp } from '../../shared/ui/OwnStamp';
import { ClaimCard, HeldClaimCard, useHeldClaims } from './ClaimCards';

type Hex = `0x${string}`;

interface ManagedProps {
  own: OwnStateClient;
  chain: SupportedChain;
  /** The connected wallet's standing with the screen: it is the caller. */
  frozen: FrozenState | undefined;
}

export function ManagedAccounts({ own, chain, frozen }: ManagedProps) {
  const { format } = useCopy();
  const diamond = chain.diamondAddress;
  const list = useOwnRead(retiredAccountsKey(diamond, own.account), (c) => readRetiredAccountsOf(c, diamond, own.account));
  const identity = reviewIdentity(own);
  const heldClaims = useHeldClaims(identity).flatMap((h) => (h.managed === null ? [] : [h.managed]));
  const heldReserves = useManagedReserveAccounts(identity);
  const heldKept = useManagedKeptAccounts(identity);
  const accounts = [...new Map([...(list.data ?? []), ...heldClaims, ...heldReserves, ...heldKept].map((a) => [a.toLowerCase(), a])).values()];
  return (
    <>
      {list.error !== null && (
        <p className="tier-a" data-testid="claims-managed-unread">
          {format('claims.managedUnread', { reason: list.error })}
        </p>
      )}
      {accounts.map((a) => (
        <ManagedAccount key={a.toLowerCase()} account={a} own={own} chain={chain} frozen={frozen} />
      ))}
    </>
  );
}

function ManagedAccount({ account, own, chain, frozen }: ManagedProps & { account: Hex }) {
  const { text, format } = useCopy();
  const diamond = chain.diamondAddress;
  const id = account.toLowerCase();
  const claims = useOwnRead(['claims', 'managed', diamond, id], async (c) => readLoanClaimRows(c, diamond, (await readPositionBook(c, diamond, account)).payouts));
  const rows = claims.data?.rows ?? [];
  const live = new Set(rows.map((r) => `${r.side}:${r.loanId}`));
  const held = useHeldClaims(reviewIdentity(own)).filter((h) => h.managed?.toLowerCase() === id && !live.has(`${h.side}:${h.loanId}`));
  const assets: Hex[] = rows.flatMap((r) => [...r.lanes.map((l) => l.asset), ...(r.loan ? [r.loan.principalAsset, r.loan.collateralAsset] : [])]);
  const meta = useTokenMeta(assets).data;
  const settled = claims.data !== null && claims.error === null && claims.data.complete;
  return (
    <section className="home-section" aria-labelledby={`claims-managed-${id}`} data-testid={`claims-managed-${id}`}>
      <h2 id={`claims-managed-${id}`}>{format('claims.managedHead', { address: shortAddress(account) })}</h2>
      <p className="tier-a">{text('claims.managedNote')}</p>
      <h3>{text('claims.managedLoans')}</h3>
      <OwnStamp reads={[claims]} />
      {claims.data === null && claims.state !== 'failed' && <p className="tier-b">{text('claims.managedReading')}</p>}
      {claims.state === 'failed' && <p className="tier-a">{format('claims.managedFailed', { reason: claims.error ?? '' })}</p>}
      {settled && rows.length + held.length === 0 && <p className="tier-b home-empty">{text('claims.managedEmpty')}</p>}
      {rows.length + held.length > 0 && (
        <ul className="rows">
          {rows.map((r) => (
            <ClaimCard key={`${r.side}:${r.loanId}`} row={r} paused={claims.data?.paused ?? null} frozen={frozen} own={own} chain={chain} meta={meta} />
          ))}
          {held.map((h) => (
            <HeldClaimCard key={`${h.side}:${h.loanId}`} loanId={h.loanId} side={h.side} own={own} chain={chain} meta={meta} />
          ))}
        </ul>
      )}
      {claims.data !== null && !claims.data.complete && <p className="tier-a">{text('claims.managedIncomplete')}</p>}
      <Reserves own={own} chain={chain} frozen={frozen} account={account} />
      <KeptAmounts own={own} chain={chain} frozen={frozen} account={account} />
    </section>
  );
}
