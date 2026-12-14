import { L as Link } from '../components/L';
import Navbar from '../components/Navbar';
import Footer from '../components/Footer';
import { EnglishOnlyNotice } from '../components/EnglishOnlyNotice';
import { usePageMeta } from '../lib/usePageMeta';
import { isProtocolConsolePublic } from '../lib/protocolConsoleVisibility';
import { APP_URL, DISCORD_SHORT_PATH, SITE_URL, X_URL } from '../lib/officialContacts';
import './LegalPage.css';

/**
 * `/incidents` (#4324): the public incident page. Rules and facts only, no
 * promise of safety, and nothing from the operators' private runbook.
 *
 * What a pause stops and keeps open follows the canonical platform
 * statements (PLT-040 to PLT-043, PLT-050/051) and the vault's escape
 * withdrawal (VLT-091, escape period PRM-001). How a pause ends follows the
 * contracts: the automatic pause ends at the end of its window (at most two
 * hours), and any other pause is lifted only by the unpause role, which the
 * timelock holds, after its restart delay (at least 48 hours on main
 * networks). On today's test networks the admin can restart at once, and
 * the page says so (disclosure rule: a deployment's own configuration that
 * changes what a user may rely on is stated, never implied).
 * Who places a pause is not stated here: the canonical statement for it is
 * still owed, so the page says only what a user can see and rely on.
 */
export default function IncidentsPage() {
  usePageMeta({
    titleKey: 'pageMeta.incidents.title',
    descriptionKey: 'pageMeta.incidents.description',
  });
  return (
    <>
      <Navbar />
      <main className="container legal-page">
        <EnglishOnlyNotice variant="guide" />
        <header>
          <h1>Incidents</h1>
        </header>

        <section>
          <p>
            This page says what happens on Vaipakam during an incident:
            where to read about it, what a pause stops and what stays open,
            how a pause ends, and how to tell a real message from a fake
            one. It states the rules the contracts follow. It is not a
            promise that nothing will go wrong.
          </p>
        </section>

        <section>
          <h2>Where updates appear</h2>
          <ul>
            <li>this page;</li>
            <li>
              our X account,{' '}
              <a href={X_URL} target="_blank" rel="noreferrer">
                @vaipakam
              </a>
              ;
            </li>
            <li>
              our Discord, reached through{' '}
              <Link to={DISCORD_SHORT_PATH}>vaipakam.com/discord</Link>.
            </li>
          </ul>
          <p>
            Whether the platform is paused is also public on chain: anyone
            can read the platform contract&apos;s <code>paused</code> value
            on each network&apos;s block explorer, with no wallet needed.
            {isProtocolConsolePublic() && (
              <>
                {' '}The app&apos;s{' '}
                <a href={`${APP_URL}/protocol-console`}>protocol console</a>{' '}
                reads the same value and shows it for each network.
              </>
            )}{' '}
            If a post and the chain disagree, the chain is right.
          </p>
        </section>

        <section>
          <h2>What a pause stops</h2>
          <p>
            While the platform is paused on a network, new positions,
            claims, withdrawals, liquidations, defaults and the steps the
            platform&apos;s own services run on your behalf all stop.
          </p>
        </section>

        <section>
          <h2>What stays open</h2>
          <ul>
            <li>
              <strong>Repaying.</strong> A borrower can repay a loan in
              full from their own funds, or in part where the loan&apos;s
              terms allow part repayment.
            </li>
            <li>
              <strong>Adding collateral.</strong> A borrower can add
              collateral to a loan.
            </li>
            <li>
              <strong>Time is given back.</strong> The paused time is added
              to every open loan&apos;s due date and grace period. No loan
              falls due, defaults or is liquidated during a pause, and no
              late fee is charged for the time paused; a late fee a loan
              already owed before the pause is still owed. A liquidation
              that became possible waits until the pause ends.
            </li>
            <li>
              <strong>The escape withdrawal.</strong> Once a pause has lasted
              the escape period (7 days by default), you can
              withdraw your free assets, the ones no loan or offer is
              using, from your own vault to your own wallet. If a recovery
              address is in force for your vault, the escape withdrawal pays
              that recovery address instead.
            </li>
          </ul>
          <p>Two things do not change during a pause:</p>
          <ul>
            <li>interest keeps accruing on open loans;</li>
            <li>
              the end of an NFT rental, and the expiry of an offer, a
              listing or an order, stay on their original dates.
            </li>
          </ul>
          <p>
            A single asset can also be paused. That stops new positions
            in the asset; repaying, adding collateral and closing out
            positions that already use it stay open.
          </p>
        </section>

        <section>
          <h2>How a pause ends</h2>
          <ul>
            <li>
              <strong>An automatic pause</strong> ends by itself at the end
              of its window, which is at most two hours. Another automatic
              pause can start only after a cooldown.
            </li>
            <li>
              <strong>Any other pause</strong> is lifted only through the
              platform&apos;s timelock, after its restart delay, at least
              48 hours on main networks. The waiting restart is public on
              chain for the whole delay before it can take effect. On test
              networks the admin can restart at once.
            </li>
          </ul>
        </section>

        <section>
          <h2>How to check that a message is official</h2>
          <ul>
            <li>
              It comes from one of the{' '}
              <Link to="/support">official contacts</Link>, and links only
              to <a href={SITE_URL}>vaipakam.com</a> or{' '}
              <a href={APP_URL}>app.vaipakam.com</a>. Check the address in
              your browser before you connect a wallet.
            </li>
            <li>We never write to you first.</li>
            <li>
              We never ask for your recovery phrase or a private key.
            </li>
            <li>
              What a message says about a pause can be checked on chain, as
              above.
            </li>
          </ul>
        </section>

        <section>
          <h2>After an incident</h2>
          <p>
            A written report of each incident, saying what happened and what
            was changed, is published on this page once the incident has
            ended.
          </p>
          <h3>Past incidents</h3>
          <p>None.</p>
        </section>
      </main>
      <Footer />
    </>
  );
}
