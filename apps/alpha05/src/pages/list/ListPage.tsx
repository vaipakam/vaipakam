import { useQuery } from '@tanstack/react-query';
import { Link, useLocation } from 'react-router-dom';
import { parseListFragment } from '../../shared/contacts/sharedList';
import { ListReview, listProblemText } from '../../shared/contacts/ListReview';
import { useCopy } from '../../shared/copy/useCopy';
import { Notice } from '../../shared/ui/Notice';

/**
 * #4811 — the page a shared list link opens. It reads the signed list from
 * the link's fragment, which the browser never sends to a server, and shows
 * the review before anything is imported (`ListReview`). Needs no wallet:
 * importing a list only adds wallets to this device's contacts.
 */
export function ListPage() {
  const copy = useCopy();
  const { text } = copy;
  const location = useLocation();
  const read = useQuery({ queryKey: ['sharedListLink', location.hash], queryFn: () => parseListFragment(location.hash), staleTime: Infinity, retry: false });

  return (
    <main className="page shared-list" data-testid="list-page" data-state={read.data === undefined ? 'reading' : 'problem' in read.data ? 'refused' : 'ready'}>
      <h1>{text('sharedList.pageTitle')}</h1>
      {read.data === undefined && <p className="tier-b">{text(read.isError ? 'sharedList.refusedMalformed' : 'sharedList.reading')}</p>}
      {read.data !== undefined && 'problem' in read.data && (
        <div data-testid="list-refused" data-problem={read.data.problem}>
          <Notice tone="warn" tier="A">
            {listProblemText(read.data.problem, copy)}
          </Notice>
        </div>
      )}
      {read.data !== undefined && !('problem' in read.data) && <ListReview signed={read.data} copy={copy} />}
      <p>
        <Link to="/">{text('sharedList.home')}</Link>
      </p>
    </main>
  );
}
