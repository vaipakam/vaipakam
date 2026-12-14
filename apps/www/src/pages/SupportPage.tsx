import { L as Link } from '../components/L';
import Navbar from '../components/Navbar';
import Footer from '../components/Footer';
import { EnglishOnlyNotice } from '../components/EnglishOnlyNotice';
import { usePageMeta } from '../lib/usePageMeta';
import {
  APP_URL,
  DISCORD_SHORT_PATH,
  SECURITY_EMAIL,
  SITE_URL,
  SUPPORT_EMAIL,
  X_URL,
} from '../lib/officialContacts';
import './LegalPage.css';

/**
 * `/support` (#4324): the one support channel and the official contacts.
 *
 * The facts are the owner's (2026-12-13): email is the single support
 * channel, answered by the Vaipakam team with no stated hours and no
 * deadline ("we aim to respond"); security reports go to their own address;
 * we never write first and never ask for a recovery phrase or a key; support
 * cannot reverse, pause or move funds. The contact list comes from
 * `officialContacts.ts`, which the footer reads too.
 */
export default function SupportPage() {
  usePageMeta({
    titleKey: 'pageMeta.support.title',
    descriptionKey: 'pageMeta.support.description',
  });
  return (
    <>
      <Navbar />
      <main className="container legal-page">
        <EnglishOnlyNotice variant="guide" />
        <header>
          <h1>Support and official contacts</h1>
        </header>

        <section>
          <h2>How to get help</h2>
          <p>
            Email <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>.
            It is the one support channel, and the Vaipakam team reads it.
            We aim to respond, but we do not promise a time.
          </p>
          <p>It helps to include:</p>
          <ul>
            <li>the network you used;</li>
            <li>your wallet address (it is public, so sharing it is safe);</li>
            <li>the transaction hash, or the loan or offer number, if there is one;</li>
            <li>what you expected and what happened instead.</li>
          </ul>
          <p>
            <strong>Never send your recovery phrase or a private key</strong>,
            to us or to anyone. Nobody needs either to help you, and
            anyone who has them can take everything in your wallet.
          </p>
        </section>

        <section>
          <h2>What support can and cannot do</h2>
          <p>
            Support can explain how the platform works, look into what
            happened in a transaction, and fix problems in the site and
            the app.
          </p>
          <p>
            Support <strong>cannot</strong> reverse a transaction, pause
            the platform, or move, freeze or return anyone&apos;s funds.
            Your assets sit in your own vault and every step is carried
            out by the contracts, so no one on the team can do any of
            these for you, and anyone who offers to is not us.
          </p>
        </section>

        <section>
          <h2>Security reports</h2>
          <p>
            If you have found a security problem, email{' '}
            <a href={`mailto:${SECURITY_EMAIL}`}>{SECURITY_EMAIL}</a>{' '}
            instead of posting it in public.
          </p>
        </section>

        <section>
          <h2>Official contacts</h2>
          <p>These are the only official Vaipakam contacts:</p>
          <ul>
            <li>
              Website: <a href={SITE_URL}>vaipakam.com</a>
            </li>
            <li>
              App: <a href={APP_URL}>app.vaipakam.com</a>
            </li>
            <li>
              X:{' '}
              <a href={X_URL} target="_blank" rel="noreferrer">
                @vaipakam
              </a>
            </li>
            <li>
              Discord: through{' '}
              <Link to={DISCORD_SHORT_PATH}>vaipakam.com/discord</Link>
            </li>
            <li>
              Email: <a href={`mailto:${SUPPORT_EMAIL}`}>{SUPPORT_EMAIL}</a>{' '}
              for support and{' '}
              <a href={`mailto:${SECURITY_EMAIL}`}>{SECURITY_EMAIL}</a> for
              security reports
            </li>
          </ul>
          <p>Whatever the message says:</p>
          <ul>
            <li>
              <strong>We never write to you first</strong>, by direct
              message, email or any other way. A message that opens a
              conversation with you is not from us.
            </li>
            <li>
              <strong>We never ask for your recovery phrase or a private
              key.</strong>
            </li>
            <li>
              Any other site, account, address or app using our name is not
              ours. Check the address in your browser before you connect a
              wallet.
            </li>
          </ul>
          <p>
            During an incident, see the{' '}
            <Link to="/incidents">incident page</Link> for where updates
            appear and what still works.
          </p>
        </section>
      </main>
      <Footer />
    </>
  );
}
