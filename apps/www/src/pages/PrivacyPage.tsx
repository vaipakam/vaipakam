import { L as Link } from '../components/L';
import Navbar from '../components/Navbar';
import Footer from '../components/Footer';
import { EnglishOnlyNotice } from '../components/EnglishOnlyNotice';
import { openConsentBanner } from '../lib/consent';
import { usePageMeta } from '../lib/usePageMeta';
import { SUPPORT_EMAIL } from '@vaipakam/lib/contacts';
import './LegalPage.css';

/**
 * Public Privacy Policy page — mirrors `docs/Terms/PrivacyPolicy.md`.
 * Unlike the Terms page, this content is NOT on-chain-hashed;
 * governance can update it without a protocol tx. The Privacy Policy's
 * version bump is tracked in the `.md` file's header, not on-chain.
 *
 * The mirror is maintained BY HAND — no guard compares this page with
 * the canonical Markdown (unlike the Terms pages, which are frozen
 * byte-copies checked by `check-terms-canonical-hash`). Edit both, in
 * the same commit, and keep the version/effective line in step with
 * the `.md` header.
 */
export default function PrivacyPage() {
  usePageMeta({
    titleKey: 'pageMeta.privacy.title',
    descriptionKey: 'pageMeta.privacy.description',
  });
  return (
    <>
      <Navbar />
      <main className="container legal-page">
        <EnglishOnlyNotice />
        <header>
          <h1>Vaipakam Privacy Policy</h1>
          <div className="legal-meta">
            <span>Version 6</span>
            <span>·</span>
            <span>Effective 2026-12-09</span>
          </div>
        </header>

        <section>
          <h2>What we collect</h2>
          <p>
            Vaipakam is non-custodial and has no accounts, no sign-ups,
            and no off-chain identity system. Given that, the data we
            observe about you falls into seven narrow categories.
          </p>

          <p>
            <strong>On-chain activity.</strong> Your wallet address and
            the transactions it sends are public by design — every
            action you take on the protocol is visible on-chain to
            everyone. Nothing we can do (or not do) changes that. We do
            not store a separate copy of this data.
          </p>

          <p>
            <strong>Diagnostics — on your device only.</strong> Two
            kinds of failure are recorded: a screen that crashes, and a
            write action that fails. The second is broader than sent
            transactions — signing and posting a gasless offer is
            recorded the same way, including when it fails before
            anything reaches the chain. Ordinary read, network and
            validation failures are not recorded. For the failures that
            are, the app keeps a record of the most recent one — the
            error message, the component trace where it has one, the
            page you were on, and a timestamp — in your browser's
            session storage. It is a single slot, not a running log of
            your activity, it is not keyed to your wallet, and it is
            discarded when you close the tab. It never leaves your
            device on its own. (One edge case, for completeness: the
            app holds the newest record in memory as well, so that a
            browser refusing to write to session storage — a full
            quota, a locked-down profile — still has it for a support
            report. If a write fails while an older record is already
            stored, that older one stays until the tab closes, and a
            data export would show both.)
          </p>

          <p>
            The Diagnostics drawer can build a support report: a GitHub
            issue, pre-filled and opened in a new tab.{' '}
            <strong>Opening it sends the report to GitHub.</strong> It
            travels inside the link, so it reaches GitHub at the moment
            the form opens — whether or not you go on to submit the
            issue, and whether or not you close the tab. What you
            control is whether an issue is filed, not whether GitHub
            receives it.
          </p>

          <p>
            The report is more than the stored error, and it is sent
            even when there is no stored error at all. It always
            carries: the page you are on, the network, your wallet
            address (shortened to <code>0x1234…abcd</code> — the report
            is passed through an address shortener as it is built,
            covering the wallet field and any address appearing in the
            page address or error text), your
            blockchain-connection status, your market-data cache
            status, and the app build. When a stored error exists, its
            time, page, message and — where there is one — component
            trace are appended.
          </p>

          <p>
            Because the whole report has to fit in a link, a long one is
            trimmed to fit: the component trace is dropped first, and if
            it is still too long the error block goes too, leaving the
            always-carried fields above. Even then the issue's title
            still contains the first 60 characters of the error
            message, which is where it is put when the report is built.
            So the report GitHub receives can contain <em>less</em> of
            the error than "Copy details" shows you — but never nothing
            of it, and never more.
          </p>

          <p>
            If you want to see it all first, do it before opening the
            link — not after, since by then it has been sent. The
            drawer's own summary is partial: it shows the first 300
            characters of the error message and no component trace,
            while the report carries up to 1,200 characters of error
            text and up to 1,000 characters of trace. The drawer's
            "Copy details" button gives you the full text the report is
            built from, and copying is local — it sends nothing. It
            does depend on your browser allowing clipboard access:
            where that is blocked or unavailable the copy simply does
            not happen, and in that browser there is no way to see the
            full text without opening the report — which, as above,
            sends it. Any wallet address is shortened to{' '}
            <code>0x1234…abcd</code> first. We do NOT send your IP,
            user-agent, or browsing history.
          </p>

          <p>
            <strong>
              Error records on our servers — no automatic capture.
            </strong>{' '}
            An earlier version of the app sent a record of each UI
            error to a Cloudflare Worker endpoint automatically,
            without your involvement.{' '}
            <strong>The current app does not.</strong> Simply using the
            app creates no error record on our servers.
          </p>

          <p>
            Two things that does not mean. It does not mean no
            diagnostics ever reach us: if you send a support ticket and
            tick the attach box, the same redacted block described
            above travels with that ticket and is stored alongside it —
            see "Support tickets", which governs it. That path is
            deliberate and requires your action each time. And it does
            not make the description below obsolete: it governs records
            captured while automatic capture was running, and it must
            be accurate again before automatic capture is ever
            reinstated. Where such a record exists it carries: a
            per-event identifier (a random UUID, which support can use
            to look the record up — it is stored with the record but is
            not put into any GitHub report), the redacted wallet (
            <code>0x…abcd</code>), the
            error type / name / selector and the technical error
            message (truncated, and free of anything you typed), which
            screen / flow / step you were in, your chain id, interface
            locale, theme, viewport size, and the app version.{' '}
            <strong>Not</strong> recorded: full wallet address, browser
            user-agent string, IP address (beyond transient
            rate-limiting), localStorage contents, cookies, or any
            free-form text you typed. Records are pruned after 90 days,
            except a record the law requires us to keep, which is kept for
            as long as that requirement lasts.
            The legal basis is "legitimate interest" (security, fraud
            prevention, and improving service reliability) under GDPR
            Art 6(1)(f). Your erasure control is live regardless of the
            pause: you can have the error-diagnostics records
            associated with your wallet erased at any time, directly
            and without a support ticket, by signing an erasure request
            with that wallet in the app. One qualification, for
            smart-account (contract) wallets: such a signature is
            verified on one network at a time, so a single request
            covers the records captured on the network that verified
            it. To cover the others, repeat the request on each, or
            email {SUPPORT_EMAIL} and we will process it for your
            wallet everywhere. An ordinary wallet's signature is not
            network-bound and needs no repetition. To make this
            possible a one-way keyed hash of your wallet address is
            stored alongside each record; your full address is used
            only momentarily to compute that hash and is never stored. In
            rare cases where the law requires us to retain specific
            records, automated erasure will skip them; where the law
            permits, we will tell you so.
          </p>

          <p>
            <strong>Support tickets — only when you send one.</strong>{' '}
            If you use the in-app "Contact support" form, we store what
            you submit on Vaipakam's support service: your message
            exactly as you typed it, the reply email address if you
            chose to give one (it is optional — a ticket works without
            it), the app page the report was sent from (with any wallet
            addresses shortened), your chain id, and — only if you
            ticked the attach box — the same redacted connection-health
            details the form showed you. Wallet addresses in the page
            field and the health details are shortened on our server as
            well, whatever the sending app did. Each ticket gets a
            reference number, shown to you. Our operators are notified
            via Telegram (our operations alert channel) that a ticket
            arrived; that notification carries only the ticket number
            and context flags (page, network, whether a reply address
            and health details were included) — never your message text
            or email address — so Telegram processes only that
            metadata. Support tickets are deleted automatically no
            later than 12 months after submission; write to{' '}
            {SUPPORT_EMAIL} to have a
            ticket's contents erased earlier (we may keep the bare
            ticket number where the law requires). Like our other
            off-chain operational records, tickets are included in
            encrypted nightly backups (see "Data transfer"); backup
            copies live only in the short-cycle nightly tier (kept 30
            days), never in the long-lived monthly or yearly
            archives, so they persist at most 30 days beyond the
            ticket's deletion. The legal basis is GDPR Art 6(1)(b) —
            handling the support request you asked us to handle.
          </p>

          <p>
            <strong>Alert subscriptions — only if you link them.</strong>{' '}
            If you connect Telegram or Push alerts in the app, we
            store your wallet address, your alert preferences, your
            Telegram chat id (for Telegram), and a small per-alert
            delivery record (which loan, which level, when) so you
            are never messaged twice about the same event. Alert
            messages you subscribe to are delivered through the
            channel you chose — Telegram processes those messages for
            Telegram alerts. Unlinking removes the Telegram chat
            connection; your alert preferences and the delivery
            dedupe records (no Telegram identity in either) stay, so
            re-linking restores your setup — erasable on request via{' '}
            {SUPPORT_EMAIL}.
          </p>

          <p>
            <strong>
              Google Analytics — on vaipakam.com only, and only with consent.
            </strong>{' '}
            The marketing site (vaipakam.com) can use Google Analytics to
            count which pages are read. The app does not load it. Until
            you turn Analytics on in the{' '}
            <button
              type="button"
              onClick={openConsentBanner}
              style={{
                background: 'none',
                border: 'none',
                padding: 0,
                color: 'var(--brand)',
                cursor: 'pointer',
                textDecoration: 'underline',
                font: 'inherit',
              }}
            >
              consent banner
            </button>
            , no Google script is loaded on the site and nothing is sent
            to Google; rejecting or closing the banner sends nothing. With
            your consent, Google receives the address of each page you
            open on the site without anything after a &ldquo;?&rdquo; or
            &ldquo;#&rdquo; (so no search terms, campaign tags or ad-click
            identifiers), the site that referred you (its domain only),
            and what Google Analytics records about a visit by itself,
            such as your browser, device type, approximate location and
            time on page. It also records a few actions on the page:
            which outside links you click (the link&rsquo;s address, for
            example our GitHub or a social network), how far down a page
            you scroll, which files you download (the file&rsquo;s
            address), that you used a help search box (which form it
            was), and the words typed in the help search, with addresses
            and long numbers removed, and whether it found anything. The
            &ldquo;Search the web&rdquo; link on the search page opens
            Google itself; what you typed goes to Google only because you
            chose to search there, and is not recorded by our analytics.
            We send no user id and no wallet address, and
            Google signals and ad personalisation are off; the site shows
            no ads. Analytics sets its own cookies (<code>_ga</code>) on
            vaipakam.com only. You can turn it off at any time via the
            &ldquo;Cookie settings&rdquo; link in the footer; the site
            then stops sending and deletes those cookies.
          </p>

          <p>
            <strong>Essential cookies.</strong> Session state, theme
            preference (light/dark), chain selection, and similar UI
            housekeeping. Always on; required for the app to work.
          </p>
        </section>

        <section>
          <h2>What we do NOT collect</h2>
          <ul>
            <li>
              No KYC documents, no selfies, no passport scans.
              Vaipakam's on-chain KYC tier system records only a tier
              number (0, 1, or 2) and a country code, set by
              authorized ops — not any underlying document.
            </li>
            <li>
              No email, no phone, no social-media handle, unless you
              voluntarily type it into a public channel we don't
              operate — or voluntarily give an optional reply email
              with an in-app support ticket (see "Support tickets"
              above; it is never required).
            </li>
            <li>No tracking pixels beyond Google Analytics (and only with consent).</li>
            <li>No advertising identifiers.</li>
          </ul>
        </section>

        <section>
          <h2>Who we share it with</h2>
          <ul>
            <li>
              <strong>Google.</strong> Only if you turn on Analytics on
              vaipakam.com, and only the page visits described under
              &ldquo;Google Analytics&rdquo; above — never a wallet
              address or anything you typed.
            </li>
            <li>
              <strong>Telegram.</strong> Two opt-in uses. If you link
              Telegram alerts, your chat id is stored and the alert
              messages you configured (loan, alert level, timing) are
              delivered through Telegram. If you send a support
              ticket, our operators are alerted through Telegram with
              the ticket number and context flags described above —
              never your message text or email address.
            </li>
            <li>
              <strong>Backblaze.</strong> Our off-chain operational
              records (server-side error records, alert subscriptions,
              support tickets) are backed up nightly to Backblaze B2.
              Archives are encrypted on our side before upload —
              Backblaze holds ciphertext only, and cannot read any of
              it.
            </li>
            <li>
              <strong>
                GitHub — only when you open a support report.
              </strong>{' '}
              The Diagnostics drawer's report is a GitHub issue opened
              through a pre-filled link, so opening it sends GitHub the
              report described under "Diagnostics": page, network, your
              shortened wallet address, connection and cache status,
              app build, and the stored error if there is one. This
              happens when the form opens, not when an issue is
              submitted, and it happens only because you chose to open
              it. GitHub is a public issue tracker — anything you then
              submit is public.
            </li>
            <li>
              <strong>Nobody else by default.</strong> We do not sell
              or rent any data.
            </li>
            <li>
              <strong>Legal compliance exception.</strong> If a
              subpoena or equivalent legal order compels disclosure in
              a jurisdiction we operate in, we will comply with the
              narrowest possible scope.
            </li>
          </ul>
        </section>

        <section>
          <h2>Your rights (GDPR, UK GDPR, CCPA)</h2>
          <p>
            The following rights apply regardless of your jurisdiction;
            several are only meaningful to the extent we hold data
            about you.
          </p>
          <ul>
            <li>
              <strong>Right to access.</strong> Use the "Download my
              data" control on the app's Data Rights page. It exports
              the app's storage for that site plus the small amount of
              data belonging to the tab you run it from — a little is
              per-tab, so download from each open tab if you want the
              complete picture. It deliberately leaves out your
              wallet-connection state, which the wallet libraries keep
              under names of their own: an export is a file you can
              keep and forward, and wallet session material does not
              belong in one. So a connected user's export does not
              contain it, even though the erasure below does reach it.
              What it exports is browser storage — we assemble no profile of
              you on our side. Be aware though that where you have
              saved per-wallet settings, such as alert preferences or
              which notifications you have seen, your full wallet
              address appears in the stored key names, so the file does
              link that address to those settings. The file says so on
              its face as well. Note
              before you share the file: it is not purely a copy of
              storage. It also records when it was made, the site it
              was made on, and your browser's user-agent string, which
              identifies your browser and operating system. That is
              generated at export time, is never sent to us, and is
              included so the file is self-describing — but it does
              travel with the file if you pass it on.
            </li>
            <li>
              <strong>Right to erasure.</strong> Use the "Delete my
              data" control on the same page. It clears the app's local
              storage for that site, the session storage in the tab you
              run it from, and the shared <code>vaipakam.com</code>{' '}
              preference cookies (language and theme), which are not
              per-origin. It also asks any other open tabs to clear
              their own session storage; a tab that cannot hear that
              request — an older build, or a browser without the
              messaging feature it uses — keeps its session data until
              you close it. It DOES clear the records the wallet
              libraries keep in ordinary browser storage — which wallet
              you last used, and, for a Coinbase session started by
              scanning a code, that session&rsquo;s own details. It does
              NOT end a connection: the app stays connected until you
              reload, and a wallet that still treats this site as
              authorised — a browser extension, or a Safe the app is
              opened inside — reconnects afterwards, because that
              authorisation is held outside this site&rsquo;s storage.
              Nor does it reach a WalletConnect or Coinbase
              smart-wallet session, which those libraries keep in a
              separate browser database. Disconnect in the app, or
              clear site data in your browser, if ending the session is
              what you wanted. Three further
              limits, stated plainly because a control that overstates
              itself is worse than none. First, on-chain transactions
              are public and immutable — we have no power to erase
              them, and that is a wallet / chain-level question rather
              than a data-processor one. Second, the app's own local
              and session storage IS per-origin, so clearing it does
              not reset the marketing site: that site keeps its own
              copies of your language and theme and will recreate the
              shared cookies on your next visit there. Third, erasing
              the error-diagnostics records held on our servers is a
              separate, signed request — see "Error records on our
              servers".
            </li>
            <li>
              <strong>Right to object.</strong> You can revoke
              analytics consent at any moment via the Cookie settings
              footer link; no further analytics data will be collected
              from that point on.
            </li>
            <li>
              <strong>Right to portability.</strong> The export from
              "Download my data" is plain JSON, intentionally portable.
            </li>
          </ul>
        </section>

        <section>
          <h2>Data transfer</h2>
          <p>
            The frontend is hosted on Cloudflare Pages, and our
            off-chain operational records live in Cloudflare's database
            service. Analytics (if consented) are processed by Google.
            Alert messages you opt into and support-ticket alert
            metadata (never ticket contents) pass through Telegram. If
            you open a support report from the Diagnostics drawer, that
            report goes to GitHub, whose services are US-based.
            Encrypted backups of the off-chain
            records are stored with Backblaze B2 — encrypted before
            upload, so Backblaze holds only ciphertext; nightly backup
            archives are kept 30 days and monthly archives 12 months,
            after which they age out automatically (one archive per
            calendar year is retained longer for legal-audit
            durability — support tickets are excluded from the
            monthly and yearly archives, so a ticket's backup copies
            live only in the 30-day nightly tier). All of these
            providers transfer data across borders as part of their
            standard operation. We do not transfer any additional data
            beyond what these tools inherently handle.
          </p>
        </section>

        <section>
          <h2>Data retention</h2>
          <ul>
            <li>
              Device diagnostics: the most recent error is kept in
              your browser's session storage and is discarded when you
              close the tab. It leaves your browser only by an action
              you take — opening the pre-filled GitHub report the
              Diagnostics drawer builds (which sends it to GitHub at
              that moment), or sending a support ticket with the attach
              box ticked.
            </li>
            <li>
              Server-side error records: the shipping app creates none
              — it sends no error records at all (see "Error records on
              our servers"). Any record that does exist, whether
              captured while automatic capture ran or by our own
              operators exercising the endpoint's health check, is
              pruned 90 days after its capture, unless the law requires us
              to keep it (then it is kept, and neither the prune nor an
              erasure request removes it, until that requirement ends). A
              signed erasure
              request reaches the records tied to your wallet; a record
              captured with no wallet connected — including the
              operators' own health check — is not tied to anyone and
              waits for that 90-day prune.
            </li>
            <li>
              Alert subscriptions: unlinking removes the Telegram
              chat connection immediately; alert preferences and
              delivery dedupe records (which carry no Telegram
              identity) are kept so re-linking restores your setup,
              and can be erased on request via {SUPPORT_EMAIL}.
            </li>
            <li>
              Support tickets: deleted automatically no later than 12
              months after submission (earlier on request — see
              "Support tickets" above). Backup copies age out on the
              backup rotation schedule described under "Data
              transfer".
            </li>
            <li>
              Consent choice: kept in your browser's local storage
              indefinitely until you revoke or clear.
            </li>
            <li>
              Google Analytics (with consent): kept by Google for 2
              months, the shortest retention the Analytics property
              offers.
            </li>
          </ul>
        </section>

        <section>
          <h2>Changes to this Policy</h2>
          <p>
            We publish updates by bumping the version at the top of
            this document and announcing via the protocol's Discord
            and X channels. We do not require on-chain acceptance of
            Privacy Policy changes — the{' '}
            <Link to="/terms">Terms of Service</Link> is the
            on-chain-signed agreement, and this Policy is a companion.
          </p>
        </section>

        <section>
          <h2>Contact</h2>
          <p>
            Privacy-specific questions: via the public Discord link
            in the footer. Support tickets — including early-erasure
            requests for a ticket's contents: {SUPPORT_EMAIL}.
          </p>
        </section>
      </main>
      <Footer />
      
    </>
  );
}
