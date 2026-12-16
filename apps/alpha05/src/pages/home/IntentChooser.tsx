import { Link } from 'react-router-dom';
import { useCopy, type CopyKey } from '../../shared/copy/useCopy';
import { PlaceIcon } from '../../shared/ui/Icon';

interface Intent {
  id: string;
  to: string;
  title: CopyKey;
  line?: CopyKey;
}

/** ACC-05 and OFF-44's entry: the first choice is a job, never a protocol
 *  term. Each card opens the guided page for that job; renting covers both
 *  sides of an NFT rental, so the owner's card carries its side. */
const INTENTS: readonly Intent[] = [
  { id: 'borrow', to: '/borrow', title: 'home.intentBorrow', line: 'home.intentBorrowB' },
  { id: 'lend', to: '/lend', title: 'home.intentLend', line: 'home.intentLendB' },
  { id: 'rent', to: '/rent', title: 'home.intentRent' },
  { id: 'rent-out', to: '/rent?side=owner', title: 'home.intentRentOut' },
  { id: 'manage', to: '/positions', title: 'home.intentManage' },
];

export function IntentChooser({ showHeading = true }: { showHeading?: boolean }) {
  const { text } = useCopy();
  return (
    <section className="home-section" aria-labelledby="home-intent">
      <h2 id="home-intent" className={showHeading ? undefined : 'sr-only'}>{text('home.intentTitle')}</h2>
      <ul className="intents">
        {INTENTS.map((i) => (
          <li key={i.id}>
            <Link className="intent" to={i.to} data-intent={i.id}>
              <span className="intent-icon"><PlaceIcon place={i.to.split('?')[0]!} /></span>
              <span className="intent-title">{text(i.title)}</span>
              {i.line && <span className="intent-line">{text(i.line)}</span>}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
