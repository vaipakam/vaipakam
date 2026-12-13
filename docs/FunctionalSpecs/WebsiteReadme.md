# Vaipakam Website UI/UX Readme

## Purpose

This document defines the website and product experience for Vaipakam.
It consolidates the release notes from 2026-08-13 through 2026-12-03,
inclusive, while retaining later recorded intent decisions.
It is separate from the repository root `README.md`, which is a product-facing overview. Protocol and workflow detail lives in `apps/www/src/content/whitepaper/Whitepaper.en.md` and the other `docs/FunctionalSpecs/` documents.

The goal of this file is to guide the design and development of:

- the public marketing website
- the connected app experience
- user flows for lenders, borrowers, and NFT renters
- mobile and desktop UX behavior
- light theme and dark theme behavior
- basic and advanced product interaction modes
- visual design system decisions

<a id="functional-consolidation-through-november-22-2026"></a>

## Functional consolidation through December 3, 2026

This website spec includes the November 4–December 3 release decisions. The
[alpha05 spec](Alpha05ConnectedApp.md) defines the new connected app, including
its own Home, Rewards, Rate Desk, rental, and Protection pages. Existing-app
route descriptions below retain that scope until parity and explicit cutover;
a new app feature is not evidence that the current app was replaced.

- Marketing and alpha05 use indigo in both themes, retaining the navy-and-green
  logo, with readable controls and text at a 4.5:1 contrast ratio.
- Public copy explains fixed agreed rates, own-vault credits, withdrawal
  protection, and the extension and handover exceptions. It offers no bounty
  programme or promised yield. Existing frozen Terms are not rewritten. The published version 2 contains
  the approved new risk and legal clauses, version 3 rewords one risk line
  and version 4 extends the lending risk line (both below); wallets accept a
  version only once it is configured on their network.
- Position verification distinguishes live rights, retired receipt tokens,
  and never-minted identifiers. Retired tokens remain visible as receipts
  with their final position record, and convey no right to claim again.
- Governance changes are readable without a wallet. The queue uses the
  timelock's operation identities and times, validates reconstructed calls,
  and retains unknown calls with exact targets and data. A ready operation
  has no expiry; only cancellation or execution removes it.
- Every six hours the served-build monitor compares the recorded source
  commit's app assets and security headers on both domains. Missing stamps,
  dirty builds, unexpected traffic splits, non-main sources, or unread evidence
  cannot pass. A changing deployment is deferred rather than falsely approved.
  Marketing checks compare bundles, since its pre-rendered figures can change.
- Mainnet promotion requires verification of the exact zero-traffic preview
  and a signed human approval before that version receives traffic. The
  approval gate is built but remains off on the recorded testnets. Unapproved
  direct deployments or rollback are alerted, not silently trusted.
- DNSSEC, restrictive certificate-authority authorization, and strict HTTPS
  policy are part of the recorded domain posture. These controls do not
  prove the application build safe. Foreign service workers are removed when
  genuine page code runs, but a page wholly controlled by a hostile worker
  cannot be assumed to run that cleanup.

- The public [data and diagnostics specification](PublicDataAndDiagnostics.md)
  governs versioned feeds, address repayment records, rental rights, issuer
  evidence, history coverage, and build provenance. Public data is no credit
  score, benchmark rate, executable offer, safety endorsement, or advice.
- Position imagery is served from the platform website's position-image URL,
  with a permanent content-addressed backing copy, one-day cache, and public
  cross-origin access. It is branding, not a statement of live financial
  terms. An existing deployment changes its image only through its authorized
  update route, not because the website publishes a new file.
- Public copy states that funds lent cannot be withdrawn from a running loan;
  a sale needs a willing buyer and does not promise a date of return. A reward
  is credited to the user's own vault and later withdrawal follows protection.
  Until holding discounts launch, fee copy says no holding discount, while
  retaining any substantiated referral or other reduction in the actual quote.
- The [November 15–22 source map](README.md#release-note-consolidation-november-15-through-november-22-2026)
  preserves earlier consolidation and records this continuation. Published
  Terms remain frozen; publication alone does not activate network acceptance.
  Alpha05's connection and consent journey remains defined in its own spec.

- Offer money is described as set aside or locked in its funding vault,
  with rights and returns following the current offer token holder. An NFT
  sale's net reaches the entitled vault. A vault is not called a custodian;
  a statement that funds really occupy another contract for a step stays exact.
- The product does not guide borrowing against borrowed funds or offer a button
  for it. User copy avoids the prohibited borrowing-promotion vocabulary,
  including unrelated uses of the same words. The named support error quote
  and the reward cycle metric retain their explicit wording exceptions.
- Initial mainnet lending has no platform token, reward transport, or rate
  reference installed. Public copy uses the launch declaration and live
  evidence, keeps unknown separate from not installed, and never promises a
  holding discount or reward phase is active merely because it is designed.
  Floating-rate loans are not adopted for now; fixed agreed loan rates and
  market-linked admission limits are distinct.
- Governance pages show the seven-day standard wait and forty-eight-hour
  restart or separately approved urgent path, with independent component waits
  retained. Closed and Closing networks and their remaining self-service
  exits are stated as described in the [platform specification](ProjectDetailsREADME.md).
- Both apps' optional first-deposit protection offer and later one-time value
  reminder explain Ready, Protected balance, delay, and recovery proof.
  Deposits and account safety settings never require Terms acceptance, in
  either direction. New exposure and standing commitments retain their gate.
- Statement exports, lender waiting facts, market shares, and depth read from
  their [functional domains](ActivityStatements.md), with incomplete evidence
  explicit and no forecast or safety verdict. Passkey sign-in and private
  links remain scoped to [alpha05](Alpha05ConnectedApp.md), with no claim of
  platform custody, recovery, or endorsement of a private counterparty.

## Website Goals

The Vaipakam website should:

- explain the protocol clearly to first-time users
- help users understand lending, borrowing, renting, collateral, repayment, and claims
- make complex DeFi actions feel understandable and trustworthy
- surface risk, liquidation, collateral, and claim rules clearly before users commit
- provide a smooth path from landing page to connected app actions
- feel intuitive to users familiar with DEX and DeFi product patterns
- support both beginner-friendly guidance and advanced-user efficiency
- include a clear frontend disclaimer that reads: `Vaipakam is a decentralized, non-custodial protocol. No KYC is required. Users are responsible for their own regulatory compliance.`

### Product positioning wording (owner decision 2026-11-08)

The website, the connected app and the whitepaper describe the product as **non-custodial, vault-to-vault lending and borrowing at a fixed rate and term that the lender and borrower agree, with no pool and no middleman**. The rules behind that wording:

- **Vault-to-vault, not peer-to-peer.** Public copy does not call the product a "peer-to-peer (P2P) lending platform", which is a regulated category in several jurisdictions. It says what actually happens, and only that: a lender's offered funds wait in the lender's own vault and are credited from it to the borrower's own vault when the loan opens; the borrower's collateral stays locked in the borrower's own vault; repayment goes into the lender's vault. Copy distinguishes that vault credit from a later withdrawal to the owner's wallet, and names the documented swap-route exceptions rather than claiming every asset always stays in a vault. Search keywords may still include "p2p"; headings, titles, taglines and body copy do not.
- **"Vault" is always non-custodial.** Wherever the word could suggest that Vaipakam holds people's assets, it is paired with "non-custodial", "your own vault" or an equivalent, because custody is a regulated activity and Vaipakam does not perform it.
- **The rate is fixed, and the copy says who fixes it.** The rate and term are agreed by the lender and borrower when the loan opens and hold for the whole loan; no pool or utilization curve moves them. The copy must not say that every rate change needs both parties' agreement. Two things can change it: an extension near maturity, which both position holders agree to within limits each sets; and a handover to a replacement borrower, which the borrower starts alone and which needs no lender consent, the lender instead being paid any interest the new terms would cost them. A refinance replaces the loan rather than changing its rate.
- **No promised return.** Copy never says "earn a fixed yield", "start earning" or anything implying that Vaipakam promises or pays a return. Interest is what a borrower agreed to pay a lender; the protocol neither sets it nor lends its own money.
- Frozen Terms versions are not rewritten. Published version 2 adopts the approved new clauses. Published version 3 changes one risk line and nothing else: the software, price feed, token and network line no longer ends by calling this new technology, and says instead that these risks come with every blockchain system (owner decision 2026-11-18). Published version 4 changes the lending risk line and nothing else: it now opens by saying that lent funds stay in the loan until the borrower repays and cannot be withdrawn before that, and that the loan may be sold to another lender only if one accepts (owner decision 2026-11-19). The list of key risks stays at six. A published version becomes current only when configured on each network.

### Wallet and key-risk disclosure

- Before connection, explain that the user supplies a self-custody wallet,
  controls its keys, and loses access if those keys are lost. Brand-neutral
  wallet guidance is linked from connection, FAQ, guide, and footer.
- The public Key risks page and Terms prompt state uninsured irreversible
  loss, collateral loss, lender recovery risk, software, oracle, token and
  network failure, depegs, third-party transfers, and user responsibility for
  tax and local rules. Loan and rental reviews retain their side-specific
  consequence without requiring an extra signature.
- Approved Terms version 2 identifies the interface's non-party role and
  non-custody, eligibility, as-is service, indemnity, and the liability ceiling
  based on twelve months' fees bounded from $10 to $1,000. No governing law or
  dispute clause is invented. Publication and on-chain version activation
  are separate, and existing-loan rescue actions retain their Terms exemptions.
- Public Analytics and Console follow the alpha05 specification's source,
  coverage, stale-data, current-code treasury, token-supply, and unknown-value
  rules. Their wallet-free availability does not open wallet-gated offer books.

## Search And AI Discoverability

The marketing site is the surface search engines and AI tools should
learn Vaipakam from, and it must be fully legible to both:

- Every marketing page, in every language that ships a finished
  translation, is served as complete pre-rendered HTML — a crawler
  that does not run JavaScript (most AI crawlers) still receives the
  full page content, correct language and text-direction attributes,
  the page's canonical address, and the list of its language
  variants. Pages must never be advertised in a language whose
  translation does not actually exist.
- Each page declares one canonical address rooted at the apex domain,
  so alternate hostnames or staging copies can never split search
  ranking.
- Shared links unfurl as proper cards (title, description, brand
  image) on social and chat platforms.
- Pages carry machine-readable structured data mirroring their
  visible content: the organisation and website identity, the FAQ as
  a question/answer set, and article metadata on the long-form docs.
  Structured data must never say something the visible page does not.
- The canonical documentation (overview, user guides, whitepaper) is
  additionally published as plain Markdown at stable public URLs, and
  a root-level `llms.txt` index tells AI tools what the site is,
  where those raw docs live, and where the protocol's public
  read-only data API is — so automated consumers use supported
  interfaces instead of scraping rendered pages.
- A sitemap and an open crawl policy are generated with every build
  and always agree with the set of pages that actually exist.
- A published prerendered page contains the page's own body and canonical
  declaration, including the longer translated guides. A mounted navigation
  shell or elapsed fixed delay is not proof that the content is ready. A page
  that cannot declare its identity within the bounded publication wait fails
  by name rather than shipping a shell or metadata for another route.

## Main Experience Areas

### 1. Public Website

This section will later define:

- homepage structure
- public analytics dashboard
- product explanation sections
- how Vaipakam differs from standard lending protocols
- educational sections for ERC-20 lending and NFT rental flows
- trust, safety, and risk communication
- FAQs
- public Terms of Service and Privacy Policy pages

Public-navigation requirements:

- cross-page hash-anchor navigation must work reliably from every public page and connected-app page that links back into the landing-page sections such as `Features`, `How it works`, `Security`, and `FAQ`
- when a user clicks one of those anchor links from pages like `VPFI`, `Analytics`, or any route inside the connected app, the frontend should route to the landing page and then scroll to the correct section rather than dropping the user at the top of the home page
- the implementation should tolerate route-change timing where the landing-page section may mount slightly after navigation, so hash-anchor scrolling should retry briefly until the target section exists
- a figure the documentation states about a protocol parameter must be
  the figure the protocol uses. A rate is written down once and
  referenced from every sentence and every translation that quotes it,
  rather than copied into each, so a retune updates one definition
  instead of ten. Every rendered page resolves that reference against
  the protocol's published configuration, so a documented rate follows a
  retune rather than a release, on the public pages as much as inside
  the app
- a page must still render when that configuration cannot be reached,
  and it renders the figure shipped with the build. That fallback is
  normal operation, not an error state — a reader arriving mid-redeploy
  gets a page, not a broken one — but it means a displayed figure has
  two possible provenances, and the page says which it is rather than
  presenting both identically. What it must never do is describe the
  fallback as a failure: for most of this site's life the tooltip said a
  chain read was "pending or unavailable" on pages where none was ever
  attempted, which told readers something was broken about a page
  working exactly as designed
- a figure presented as coming from the published configuration must name
  WHICH deployment's configuration, because every supported network runs
  its own independently tunable copy of the protocol and the site
  nominates one of them for its documented figures. An unqualified "the
  published configuration" reads as universal, and becomes wrong for a
  reader on any other network the moment two deployments are retuned
  apart. The name must be derived from the same setting that selects the
  deployment, never written beside it as a separate literal — two records
  of one fact drift, and a provenance label that names the wrong network
  is worse than none
- a figure the documentation COMPUTES from one of those rates must be
  derived from the same configuration, not written into the page as a
  fixed number beside it. A worked example that states what each party
  receives is arithmetic over the fee rates printed above it, and the
  two halves must not be able to disagree. Writing the result as a
  literal guarantees that they eventually will: the rate follows a
  retune and the sum does not, and because the rate carries a marker
  saying it came from the published configuration, a reader comparing
  them has every reason to trust the half that is now wrong. The
  narrative choices an example makes — its loan size, its rate, its
  term — are not configuration and stay as written; only the amounts
  computed from a tunable rate are derived
- a computed figure claims the published provenance only when EVERY
  input it was computed from was read live; if any input fell back to
  the value shipped with the build, the result is a fallback too. A
  figure must not inherit a confidence none of its parts had, and the
  marker defers to the least certain input rather than the most
- the machine-readable copies are the one surface with no runtime, so
  they resolve every reference when they are produced — a crawler must
  receive a number, never the embedding syntax
- **the machine-readable copies ARE produced by reading the published
  configuration at publication time** (superseding the rule below, by
  owner decision 2026-08-22). They must carry the same figures the
  rendered pages carry, so a consumer reading the published documents
  and a reader looking at the site are told the same thing. The intent
  that changed is which inconsistency is worse: an artefact that is
  behind by one deploy, or an artefact that never moves at all and so
  drifts without limit from the pages beside it. The second was judged
  worse
- publication must therefore state its own provenance, ON EVERY
  DOCUMENT and not only in the crawler index. The document is the unit
  of consumption — a crawler fetches one on its own and an assistant
  ingests one on its own — so a figure whose date lives in a different
  file is, to that reader, a figure with no date. That is the same
  defect this section exists to remove, moved from "wrong number" to
  "undated number", and an undated number is the one repeated with
  confidence. Each document says which chain its figures came from and
  when the snapshot was stamped, so a consumer can judge the age rather
  than assume currency. "Current as of its build" is a claim these artefacts may
  make ONLY in that form — naming the moment — and never as a bare
  assertion
- publication must FAIL rather than silently fall back. These artefacts
  are static until the next deploy and nothing re-reads them, so a
  publication that quietly used the shipped starting rates would emit
  figures that stop matching the pages after any retune with no signal
  anywhere. An operator may override that deliberately, and when they
  do the artefacts must say on their face that they carry build-time
  defaults, so the fallback is legible to the consumer and not only to
  whoever ran the build
- the superseded rule and its reasoning, kept because the trade-offs are
  real and a future reader should not have to rediscover them: it held
  that publication-time reads must NOT happen, on the grounds that they
  move staleness from release to publication, make publication depend on
  a service that can be unavailable, and let two publications of the
  same source produce different artefacts. The first is accepted — one
  deploy of lag is the improvement being bought. The second is answered
  by the fail-closed rule above. The third is no longer treated as a
  fault: after a retune, two publications of the same source SHOULD
  differ, because the configuration they describe did. A consumer that
  needs figures newer than the publication is still
  told where to read them: the crawler index must advertise the live
  configuration endpoint alongside the documents, name the chain it
  describes, and say what the documents themselves carry — which, under
  the superseding rule above, is the published configuration as of the
  moment the index names, not the compiled starting rates. It may
  describe them as starting rates only on the deliberate-override path,
  where that is what they actually are. Static documents plus a
  named live endpoint is the same division the site already publishes
  for offer and loan data, and it keeps the documentation surface free
  of the protocol-data dependencies that belong to the read API
- a failed or aged-out configuration read is retried when the reader
  gives the page a natural opportunity — visiting another page, or
  returning to a tab left in the background — rather than the session
  being pinned forever to the outcome of its first attempt. A fresh,
  accepted snapshot triggers no re-read: navigation must not turn into
  request traffic. A snapshot that ages past the freshness window while
  on display loses its published claim rather than keeping it
  indefinitely — the same rule that gates acceptance applies for as long
  as the figure is shown, and a stale hold that cannot be refreshed
  reverts to the bundled value, honestly labelled. Revalidation must not
  flicker: while a re-check is in flight the page keeps stating its
  previous conclusion, because it still has one
- copy that describes a charge applied to an ALREADY-CREATED position
  must not present the current rate as that position's rate. The
  protocol stamps its fee percentages on a loan at creation, so a later
  retune never re-prices an open loan — and a passage explaining what a
  reader's settling loan will pay must say the percentage was fixed at
  the loan's creation, presenting the live figure only as what loans
  created at the current rate carry. Forward-looking copy — what a
  reader accepting an offer now will get — correctly uses the live
  figure, because the loan created by that acceptance stamps it; the
  distinction is whether the reader is being told about a position that
  exists or one they are about to create
- the exception is a page documenting a governance knob's DEFAULT, which
  states a plain number rather than a reference. The two look identical
  on the page and are different claims: "the fee is X%" describes what
  the protocol charges today, while "the default is X%" describes where
  the knob starts before anyone tunes it. A reference resolves to the
  first, so using one for the second would silently rewrite the
  documented default every time the live figure moved — and an operator
  reading that page is trying to learn exactly what a retune would be
  departing from
- and a rate a reader is told applies to THEIR position is the rate that
  position was opened at, not the one the protocol charges today. The
  fee is snapshotted when a loan is created precisely so a later retune
  cannot change the economics of a loan already running, so a page that
  quotes the current rate to a holder of an older loan is telling them
  the wrong number. Documentation that names the fee in the context of
  an individual position must say that the rate is fixed at origination
- where such a figure offers a provenance affordance, that affordance
  must name the source it actually has. On a surface that makes no
  chain read, describing the figure as a fallback awaiting a read —
  "pending or unavailable" — is wrong twice over: nothing is pending,
  nothing has failed, and a reader is told a mechanism is broken when
  the number in front of them is the correct one. The three cases a
  reader can be in are distinct and must read differently: the figure
  came from the chain; a read was attempted and has not answered; no
  read is made on this surface at all
- a published figure that mirrors a protocol parameter must be
  checkable against that parameter without anyone remembering to look.
  Being right by maintenance is not a property the documentation has —
  it is a property of whoever last edited it. Publication must fail
  when the two disagree, and the check must fail just as loudly when it
  cannot locate the parameter it is comparing against, since a check
  that quietly compares nothing reports success
- a number that is DERIVED — a worked example computing a fee on a
  stated amount — cannot be referenced that way, so it is recomputed
  whenever the rate it depends on changes, in every language the
  example appears in. A worked example that disagrees with the rate
  printed two sentences above it is worse than either alone: a reader
  who spots the contradiction stops trusting the page, and one who
  does not carries away arithmetic the protocol will not honour
- and a worked example must be checkable, which means its figures are
  the ones the protocol actually produces — computed the way the
  protocol computes them, not by re-deriving a total from figures the
  page has already rounded for display. Where rounding to a displayed
  precision leaves the printed parts not adding up exactly, the example
  says so and gives the unrounded figures, rather than quietly showing
  a total a reader cannot reproduce
- long-form documentation pages (the user guides, whitepaper, overview) must support two kinds of section link at once, because they serve different readers. The page's own contents list links by a heading's wording; links arriving from outside — including the connected app, whose recovery declaration asks the user to attest they have read a named guide section — use the stable anchor the document author attached to that section. Both must land on the section, and the incoming one must keep working when the reader's language changes: a heading's wording is translated, the author's anchor is not
- consequently every translated edition of a document must carry the same set of author anchors as its English original. A link naming a section is written once and followed by readers in every language, so an anchor that exists in only some editions is a link that silently works for some readers and not others — and the ones it fails are the least likely to report it
- and every translated edition must carry the same chapters as its original. Matching anchors is not the same claim: a chapter contributes anchors only if it is present, so an edition missing a whole chapter can still agree anchor-for-anchor with its source while a reader of that language simply never learns the subject exists. Where a chapter has not been translated yet, that is a recorded gap rather than a decision that the chapter is unnecessary in that language
- where a translated section refers the reader to another chapter that does not yet exist in their language, it must say so. Naming a chapter the reader cannot find is worse than omitting the pointer: it reads as a broken document rather than an untranslated one
- every chapter a documentation page renders must be offered in that page's own contents list. A long-form guide is read by jumping, not by scrolling, so a chapter present in the body but absent from the contents list is one most readers will never find — and the absence is invisible from either the document or the contents list read on its own. This holds for the original as much as for a translation: it is a property of one edition, not a comparison between two
- a documentation deep link that names a section is only correct if it reaches that section. Landing on the right page at the wrong place is a failure, not a partial success — the reader was told the link goes to something specific, and a long document does not make that self-correcting
- and a link inside a published document must resolve for the reader on the site, not only for a contributor reading the same file in the repository. The same text is read from both places, so a link written as a path relative to the file satisfies only the second: on the site it is resolved against the page's address instead, asking for something that was never published. Where a document points at material that lives only in the repository, it must give an address that works from anywhere. This failure is silent in a way the anchor rules above are not — the site answers with a page rather than a missing-page error, so the reader sees the application where they expected a document and has no reason to think anything is broken
- the public VPFI education link from the home page and footer must resolve to `/vpfi`, which is a no-wallet marketing / education route for VPFI utility
- the connected app's VPFI page is the wallet-bearing `VPFI Vault` / discount surface for depositing externally acquired VPFI, withdrawing free vaulted VPFI, and inspecting fee-discount status; public CTAs should open that app route only when the user chooses to manage vault utility
- public navigation should stay informational and should not carry wallet UI, wallet-connected banners, or a VPFI action dropdown unless a later design intentionally restores it
- the public marketing surface should remain chain-free and wallet-free: no wallet context, active-chain state, per-user vault lookups, on-chain diagnostics, or address-book helpers should be loaded by marketing pages
- any marketing-page `Verify on chain` affordance should route users to the connected app's public transparency surface instead of performing chain reads inside the marketing app
- connected-app public-read shells such as `Analytics`, `NFT Verifier`, and `Protocol Console` should keep their top bar focused on app-context navigation. They should not mirror marketing-section dropdowns such as `Learn`; a single `Docs` / whitepaper-style link is acceptable when it points users back to canonical public documentation.
- protocol-console public documentation should live under the marketing apex at `https://vaipakam.com/protocol-console/docs`; the connected-app protocol console remains the interactive wallet / read surface. The old connected-app documentation URL should redirect through the shared external-redirect pattern rather than keeping a duplicate docs tree.
- the protocol console must report how old its published values are beside the values themselves, and must never present an age it cannot determine as though it were one. A snapshot with no capture time, one carrying the indexer's unknown-capture sentinel, and one whose capture time lies in the future beyond ordinary clock difference are all reported as an unknown age with the values marked unverified; the `more than a day old` warning is reserved for a capture time that is genuinely that old. The age stated in the provenance line and the warning shown above it must never disagree, which requires both to be decided from the same clock reading.
- the canonical marketing source package is `apps/www`, and the canonical public hostname is `https://vaipakam.com`; `https://www.vaipakam.com` should redirect to the apex while preserving path and query string
- legacy hostnames such as `labs.vaipakam.com` should not be emitted as canonical, sitemap, hreflang, or app-back-link origins
- public CTAs that open the connected app should use the label `Launch Vaipakam`, localized for every supported language, rather than the generic `Launch App`
- app-shell links to public-only experiences such as `NFT Verifier` should open in a new tab and use an external-link affordance so users understand they are leaving the connected-app shell
- public-shell pages that sit below the fixed Navbar, including `Analytics`, `NFT Verifier`, `VPFI`, `Terms`, and `Privacy`, must include enough top clearance that their headings never render under the Navbar
- public navigation must preserve the Vaipakam brand mark at its natural size across desktop widths; link spacing and right-cluster spacing should compress before the logo is allowed to shrink
- the footer should expose `Terms`, `Privacy`, and `Cookie settings`; no bug bounty programme is offered, so the footer carries no bounty link and no copy may imply one (owner, 2026-11-09)
- footer resource links that describe deployed contracts should land directly on the Analytics transparency section (`/analytics#transparency`) rather than a generic dashboard top
- landing-page security / trust cards should make high-level claims without repeating per-card `Verify on chain` links; the footer or transparency route remains the single verification path for contract artefacts

SEO and discoverability requirements:

- the marketing build should generate `robots.txt` and `sitemap.xml`
- every public marketing route should keep a copy in every supported locale, for visitors
- the sitemap and the `hreflang` alternates should advertise only the copies whose page body is actually in that language; a copy whose body falls back to English (a legal text, the whitepaper, a guide not yet translated) should canonicalise to the English page and be left out of both, and should join the index by itself once its translated body exists (owner decision 2026-10-28, #1314)
- a page indexed in English alone declares no `hreflang` alternates, and a page marked `noindex` declares none either
- every public marketing route should set a unique localized title, meta description, canonical URL, and locale alternate metadata on page mount
- canonical and `hreflang` URLs should be rooted at `https://vaipakam.com`, even if a visitor briefly arrives through `www` or a legacy hostname before redirect / routing settles
- response metadata, prerendered page content, sitemap membership, and language alternates must agree on the actual body language. A localized navigation shell around English content does not make a translated page. Language-specific addresses remain usable for navigation even while excluded from indexing

PWA requirements:

- the dApp should be installable on supported mobile browsers through the native `Add to Home Screen` / install prompt
- the web app manifest should include Vaipakam branding, app icons, theme color, and shortcuts for high-frequency destinations such as Offer Book, My Loans, VPFI Vault, and Alerts
- the production service worker may cache only the static app shell with a stale-while-revalidate strategy
- navigational HTML should prefer a network-first strategy so newly deployed app bundles replace stale PWA-controlled pages on the next load
- the strictest reading of network-first applies to the connected app: a page load is never answered from a service-worker cache, not even when the network is down. A stored page would run the build that was current when it was stored, with that build's contract addresses and interfaces, and the app has no way to tell it is old. An offline visitor sees the browser's own offline page instead of an old app that could build transactions against retired contracts
- a static shell file is cached only when it is one of this build's files (hashed build output, the manifest, its icons, the logo), and each build's files are kept under that build's own name; a new build removes earlier builds' files when it takes over. An HTML answer to a file request is the host's page fallback, not that file, and is never stored
- dynamic data including RPC responses, subgraph reads, `/quote/*` worker responses, and transaction-preview responses must bypass service-worker caching so on-chain state is never stale
- the service worker should register only in production builds and should fail safely on browsers that do not support service workers
- on every load, a production build of the connected app removes any service-worker registration on its origin that is not its own worker, so a worker left behind by a bad build or an injected script stops answering requests once the genuine app loads again. One registration that cannot be removed does not stop the others from being removed

Farcaster Frame requirements:

- Vaipakam may expose a public read-only Farcaster Frame at `/frames/active-loans`
- the Frame should let a user enter a wallet address and check active Vaipakam loans across supported chains without signing or connecting a wallet
- the result should show total active-loan count, lowest Health Factor, and per-chain breakdown where data is available
- the result should deep-link to the public NFT Verifier so users can inspect individual position NFTs after seeing the wallet summary
- Frame image responses should be stateless, branded, and suitable for common Farcaster clients
- Frame and worker results use the deployed protocol's current active-loan read surface. An obsolete or unsupported read is unavailable, not a zero-loan result.

Page integrity requirements:

- the public website runs only script it serves from its own address. The one script that must run inside the page before anything else loads (the theme, the language and reading direction) is allowed by its exact content, so any other script placed in the page is refused, including one an attacker manages to inject
- the public website never turns text into code at run time, and its content policy says so
- every page the website ships, including the pre-rendered page for each route and language, must carry only scripts its own content policy allows; a build that would ship a page whose policy blocks its own script must stop instead
- the public website connects no wallet and embeds no frame, and it must not be shown inside another site's frame
- the public website may send network requests only to its own address and to the indexer it reads published protocol figures from, as configured for that build, and may load images, fonts and media only from its own address (it embeds no frames). Any other destination is refused, so a script that got onto a page cannot use a request to send what it reads elsewhere. A content policy cannot stop a script from navigating the page itself away or from triggering a name lookup, and the site does not claim to. A build whose policy cannot name its own data source must stop instead of shipping
- the content policy names only what the website actually loads. A service the website does not use, such as an analytics loader or a web-font host, is not allowed in advance; it is added deliberately when it is introduced, through the consent pipeline where consent applies
- this narrows what an injected script can do on the website. It does not protect against a compromised deployment, which serves its own policy, or against software on the visitor's own device such as a browser extension, and the website does not claim otherwise

Privacy and consent requirements:

- the public website and connected app must include a cookie-consent banner that supports Google Consent Mode v2 and EU / GDPR expectations
- on a first visit, the banner should slide up from the bottom and present three equally prominent choices: `Reject all`, `Customize`, and `Accept all`
- essential cookies required for session handling and anti-abuse protections are always on
- theme and language sync cookies (`vaipakam_theme`, `vaipakam_lang`) are functionality cookies scoped to `.vaipakam.com`, so the public marketing site and connected app honor the same user preference without requiring analytics, personalization, or advertising consent
- when a sync cookie exists, it should be treated as the cross-subdomain source of truth and may overwrite stale origin-scoped localStorage on initialization; when no cookie exists, the first initialization should seed one from the browser / OS default so subsequent subdomain visits match
- analytics, personalization, and advertising categories must be off by default until the user explicitly opts in
- the `Customize` view must let users toggle analytics, personalization, and advertising independently
- consent choices must persist across visits
- the footer must include a `Cookie settings` link that re-opens the banner at any time so the user can change or revoke consent
- Google consent defaults must be set to denied before Google's tag loader fires, so tracking cookies are not created before the user makes a choice
- Google Analytics may load only through the consent-aware pipeline
- when analytics consent is granted, the integration should use Advanced Consent Mode defensive defaults, including `ads_data_redaction` and `url_passthrough`
- `ads_data_redaction` should ensure ad-click identifiers are redacted on outbound requests whenever advertising consent is denied
- `url_passthrough` should allow conversion attribution to flow through URL parameters instead of cookies where appropriate
- no non-essential tracking category may load before the user grants the corresponding consent
- this holds however the collector arrived. Analytics injected into responses by the hosting or CDN layer, rather than requested by the application, sits downstream of the consent pipeline and cannot be gated by it, so it must be switched off at the layer that injects it. The site's content policy should not name such a collector: refusing it is the correct behaviour, and adding it to silence the resulting console message would trade a visible symptom for an unconsented collector running on every page. Any analytics the product does want — the hosting provider's own included — should be loaded through the consent-aware pipeline like every other category
- the connected app's wallet-connection SDKs (e.g. the WalletConnect and Coinbase Wallet connectors) must have their own third-party analytics / telemetry beacons disabled, so usage data the user never consented to is not phoned home — and locked-down networks are not spammed with failed analytics requests. This is not confined to opening the connect modal: an app that restores a previous wallet session on start-up constructs every configured connector to check for one, which is where each SDK's reporting begins, so the exposure otherwise covers every visitor. The setting must be stated explicitly rather than left absent — at least one of these SDKs treats a missing option as a request for its default, and that default is on — and it applies to every wallet-connecting app the project ships, not only the flagship one

Legal and data-rights requirements:

- `/terms` and `/privacy` must be public routes that do not require wallet connection
- the Terms page must render the canonical Terms document itself — the exact
  bytes the published fingerprint covers — never a hand-maintained
  transcription of it, which can drift from the text it claims to mirror
- after the prelive reset to version one, every published Terms version must
  stay readable, unchanged forever, at its
  own permanent version-pinned address, with the latest published version
  also served at the unversioned Terms address; an older version identifies
  itself as having a newer published successor and points at it — phrased by
  publication order, not by which version is in force, since during a rollout
  the version being accepted lags the latest published one — and each version
  publishes a fingerprint of its canonical source so the text can be checked
  against the version-and-fingerprint pair the connected app's acceptance
  prompt shows
- a version-pinned Terms address for a version the site has not published
  must explain that honestly (naming the versions that are available, and
  telling a reader sent by the acceptance prompt not to accept text they
  cannot read) rather than showing an error page or, worse, a different
  version's text
- version-pinned archive addresses must not be advertised or indexed as
  independent pages — they duplicate the Terms content, and search results
  should carry the one unversioned address
- Terms, Privacy, Risk Disclosures, and User Guide pages should use locale-aware content where available and show a clear English-only notice when the legally binding or guide content is still available only in English for the active locale
- Risk Disclosures may show a translated helper panel beside the English source text, but the UI must identify the English text as the controlling version
- Risk Disclosures should stay compact and legally focused; detailed liquidation mechanics belong in the Advanced User Guide and FAQ, with a prominent "Learn how liquidation actually works" link from the disclosure surface
- the Advanced User Guide should include a dedicated "How Liquidation Actually Works" section that explains the four fallback branches in plain language: fair-value collateral split when oracle pricing is available and collateral covers the amount due, full collateral to the lender when oracle pricing is available but collateral is insufficient, full collateral to the lender when oracle quorum is unavailable, and full collateral in-kind when either side of the loan is illiquid
- that guide section should also explain why fallback settlement may be in-kind rather than converted to the lending asset, and how claim-time retry can still attempt a final safe recovery path before the lender receives fallback collateral
- the FAQ should include a concise fallback-mechanics entry that summarizes the same outcomes without duplicating the full Advanced User Guide detail
- before using `/app/*` routes, connected wallets may be required to sign or submit an on-chain acceptance of the current Terms version and content hash
- if the Terms version or content hash changes, the app should ask the user to accept again before reopening app routes
- while the app is checking the connected wallet's Terms acceptance, gated app routes should show a neutral verification state rather than rendering the protected content
- if the acceptance read fails, the app should keep gated routes closed and show a clear retry state; a read failure must not be treated as either accepted or gate-disabled
- a disabled Terms gate state should exist for testnet / pre-launch operation, so the code path can ship without forcing acceptance before governance activates it
- the Privacy page should explain what Vaipakam collects, what it deliberately does not collect, who receives consented analytics data, and how users can exercise GDPR / CCPA-style data rights
- the Privacy page should describe only collection that a shipping client actually performs. Describing a collection path that no client exercises is a defect even though it over-discloses rather than under-discloses: a reader deciding whether to connect a wallet is owed an accurate account, and a policy that already claims a behaviour will not be re-checked when that behaviour is genuinely introduced. Where a described collection path is paused rather than removed, the page should say plainly that it is not currently collecting, and should keep the description of what such a record would contain — that text still governs records captured earlier, and must be accurate again before capture resumes
- a data-subject control that is live should be described as live even while the collection it acts on is paused, since the control still reaches records captured earlier
- "we do not collect X" must be scoped to the mechanism that stopped, never stated absolutely, whenever a consented path can still send the same data. Pausing automatic capture does not make a user-initiated attachment of the same payload untrue, and an absolute denial beside a live consented path is a worse inaccuracy than the over-disclosure it replaced
- where the app previews data before the user sends it, the policy should not claim the preview is complete unless it is. A preview that truncates or omits part of the outgoing payload should be described as a preview, with the fuller extent of what is sent stated, so consent is informed by what leaves rather than by what was shown
- a described capture scope should name the failure classes actually recorded rather than implying all of them. "Whenever something fails" is broader than the client supports, but so is any wording limited to crashed screens and *submitted transactions*: the sink also receives failures from write flows that never reach a chain, including a rejected typed-data signature and a failed off-chain post. Describe it as crashed screens plus write-flow failures, pre-submit and off-chain ones included, so a later rewrite of the policy from this spec cannot narrow the disclosure back
- an export presented as a copy of stored data should disclose any field the export itself generates. Where the file records its own origin, timestamp and the browser's user-agent string, that is an added browser and OS fingerprint the user carries when they share the file, and it should be named rather than covered by a categorical "this is your browser storage"
- an erasure control should name the categories it does NOT reach, not only the ones it does. Third-party libraries persist under their own key namespaces — a wallet-connection library's stored session being the case that matters here, since leaving it lets a reload restore the connection the user believed they had removed
- scope claims should distinguish per-origin browser storage from parent-domain cookies shared across the site's subdomains, and per-origin storage from per-tab storage. An export that cannot reach other tabs should not be described as covering the whole browser, and an erasure that does clear shared cookies should say so rather than resting on a blanket "per-origin" characterisation
- where an erasure reaches other tabs on a best-effort announcement, the policy should say so rather than claiming a device-wide guarantee. A tab that cannot receive the announcement keeps its own per-tab data, and a data-rights control must not promise a completeness its delivery mechanism does not provide
- the moment data leaves the device is the moment the policy must name, and it is not always the moment the user thinks they are deciding. Where a report is handed to a third party by opening a pre-filled link, the details travel in that link and reach the third party when the form opens — not when the user submits it. The disclosure should state the recipient and that timing, and should be clear that the remaining choice is whether to file, not whether the recipient receives
- where the policy invites the user to inspect something before deciding, it must point at a control that exists and that does not itself perform the disclosure. Telling a reader to review a payload at its destination is not an inspection opportunity when arriving at the destination is the transmission; the review step has to be a local one, and the policy should name it
- an erasure whose authority is established by a signature should disclose the scope that signature carries. A contract-wallet signature is verified on one network at a time, so the request reaches only that network's records and the user must repeat it elsewhere or ask for an out-of-band sweep; an ordinary wallet signature is not network-bound. A policy that describes only the second case misleads holders of the first
- the published Privacy page and the canonical Privacy Policy document are a hand-maintained mirror with no automated equality guard (unlike Terms versions, which are frozen byte-copies pinned by fingerprint). Both should be edited together, and a substantive change to what the policy claims should bump the policy version and effective date
- the Privacy page is not the only surface that makes privacy claims. The Data Rights page carries its own legal footer from the locale bundle, in every translated language, so a claim corrected in the policy but left there produces two live pages telling the same user opposite things about what is collected. A change to what the platform collects should sweep every user-facing surface that describes collection — translations included — rather than the policy alone
- data-rights UI must live on a dedicated connected-app page at `/app/data-rights`, with action cards for exporting or deleting Vaipakam-namespaced browser storage and clear explanation that public on-chain state cannot be erased by frontend action
- data-rights UI should also provide a user-initiated erasure path for server-side diagnostic error records where that feature is enabled. The request should be authenticated by wallet signature, should use a privacy-preserving wallet identity rather than storing or exposing the raw wallet address, and should return the same user-facing response whether records were deleted, absent, or temporarily retained under a legal hold.
- legal-hold status and document handling should remain an admin-only compliance surface, with a secured private document vault and append-only audit history. User-facing erasure screens should not reveal whether a gagged legal hold exists.
- the issue-details drawer should stay scoped to support diagnostics: reporting, downloading / clearing the current in-memory journey log, and linking to `/app/data-rights` for broader browser-storage rights
- the Data Rights page should also expose a `Download journey log (this session)` card so a user can share the live session buffer even when the issue drawer is hidden by operator configuration
- Delete-my-data controls should use a deliberate confirmation step and should enumerate the concrete local effects before deleting, including consent reset, journey-log clearing, cached event-index removal, and theme / language / mode preference reset

### 2. Connected App

This section will later define:

- dashboard
- dashboard consolidation of user-owned state: active loans, active offers, fee-discount consent, VPFI discount tier, interaction-reward summary, and claimable terminal-state shortcuts
- VPFI token transparency, VPFI vault deposit / withdraw, and fee-discount surfaces in Phase 1, with broader governance UI reserved for Phase 2
- multi-network connected-app behavior for the separate Phase 1 Diamond deployments on `Base`, `Polygon`, `Arbitrum`, `Optimism`, and `Ethereum mainnet`
- testnet network behavior, including user-facing mirror testnets only after their oracle, liquidation-route, deployment-artifact, indexer, and wallet-switch metadata are complete enough for ordinary lending and risk flows
- create offer flows
- accept offer flows
- repayment and claim flows
- liquidation and warning states
- preclose, refinance, and lender early-withdrawal flows
- loan details timelines, claim readiness, and lifecycle-event breakdowns

Current connected-app surface expectations:

- `Dashboard` is the user's "your stuff" surface: it should include active loans with Role / Status filters, pagination, sortable columns, a most-recent-first default sort, the user's offers across active / filled / cancelled states, the shared VPFI fee-discount consent, a VPFI rewards summary, offer-posting and auto-extend settings where supported, and a green `Claim` CTA for terminal loans with unclaimed funds
- when a single offer has produced multiple loans through range matching or partial fills, Dashboard should show an offer-grouped summary before the ordinary loan table. The grouped card should show total filled principal, weighted-average rate, minimum active-child Health Factor, collateral grouped by asset, child status counts, a parent-offer link, and an expandable list of the child loans. Offers with only one child loan should not be duplicated in the grouped section.
- Dashboard should not include a shallow `Your Vault` / `Your Vault address` card when it only repeats the redacted vault address and explorer link; the dedicated `Your Vaipakam Vault` page is the canonical surface for vault address, asset balances, deposits, withdrawals, dust filtering, and protocol-tracked balance display
- `Your Vaipakam Vault` should surface protocol locks directly: rows for protocol-managed ERC-20s should show Total / Locked / Free, where Locked comes from the encumbrance aggregate and Free is the withdrawable balance after subtracting loan collateral liens, live-offer principal locks, live-offer collateral locks, standing-intent working capital, and VPFI reservations that protect deferred claims. When a balance is fully locked the row should say so plainly rather than implying the user can withdraw it.
- Dashboard's `Your Loans` table should prefer a single bundled read that returns all rows for the connected wallet already tagged by lender / borrower side, so the table first-paints as one complete payload rather than stair-stepping through one call per loan
- Dashboard copy that summarizes lender versus borrower exposure should describe the side where the connected user has more capital, not always frame the headline as lender stake
- Dashboard's active-loans section should expose a manual refresh action for connected wallets that refreshes indexed loans, wallet loan rows, claimability hints, and the user's offers together, while showing shared adaptive rescan cooldown chrome
- Dashboard should expose an auto-lifecycle settings card when the AutoLifecycle facet is readable. The card should use offer-posting language for auto-lend and refinance defaults, let users manage lender-offer posting consent and auto-set refinance offer terms on new liquid-collateral loans, show the relevant admin kill-switch state, disable new enablement while still allowing revocation when a feature is globally disabled, and hide cleanly on pre-T-092 deployments. Enabling either offer-posting setting should require a two-step acknowledgement and then keep a persistent inline warning that matching is best-effort, not guaranteed, and that the user remains responsible for monitoring and manual repayment.
- Dashboard should expose Auto-lend as a standing-intent workflow. The lender chooses a lending-asset and collateral-asset pair, maximum exposure, minimum fill, minimum rate floor, maximum initial LTV, and maximum term; the card preflights invalid assets, over-cap funding, and full keeper whitelists before writing consent or grants. VPFI is an accepted lending asset for an intent; because a VPFI loan does not auto-roll (its repaid proceeds are claimed normally), the card should say so when the lending asset is VPFI rather than offering auto-roll for it. Enabling must be resumable and ordered: record the auto-lend consent marker, delegate the protocol keeper where needed, register the intent, and fund working capital last. Pausing must cancel / de-list the standing intent so fills stop, while leaving un-lent reserved capital resumable or withdrawable; `Withdraw & stop` cancels first and then returns un-lent capital. When the deployment artifact does not publish a `keeperAddress` for the active chain, the card may still allow intent registration and funding, because auto-fill needs no delegation, but it must hide the auto-roll delegation step and explain that delegated rolling becomes available only after operators publish the production keeper signing address. The card should carry a persistent best-effort notice — visible at enablement and while enabled — that fills and auto-roll are not guaranteed, distinguishing the two: fills depend on matching borrower demand within the lender's bounds and require no protocol keeper for open intents (any solver may fill; a keeper is required only when the lender restricts fills to its delegated keeper), whereas auto-roll of repaid loans is the keeper-dependent part. Capital may sit idle, deploy, or stop rolling at any time, and the lender stays responsible for monitoring their positions. The card should also surface the live global delegated-keeper pause: while keepers are paused, auto-roll and any keeper-restricted fills are suspended (open intents stay fillable by any solver), resuming when governance lifts the pause.
- Dashboard, Offer Book, Activity, Claim Center, and Vaipakam Vault surfaces should share one refresh / rescan button component and one data-sync chip instead of per-page copy and state machines; the chip should say `Synced` when page data has reached the chain safe head within the accepted gap and `N blocks behind` when the page is still catching up
- public Analytics should not expose a spam-clickable manual refresh button; it should auto-refresh from the shared watermark / indexer signals and show only the data-sync chip
- the top-bar freshness badge should answer whether the current page data is live by comparing the chain safe head with the freshest block reached by either the central indexer or the page's own RPC tail scan, and it should distinguish `Live`, `Live updating`, `Catching up`, `Behind`, direct-RPC fallback, and local-dev states
- the freshness popover should stay user-facing and compact, while the issue / diagnostics drawer should carry the operator breakdown by mounted data lane, including indexer frontier, RPC tail-scan frontier, fetch-in-progress state, and the live-polled chain safe head
- the issue / diagnostics drawer should include a live-updates section that reports whether the app is using push delivery or polling fallback, the age of the last push signal, session reconnect count, the effective poll interval, whether that interval is push-backed, and the measured delay from push signal to refreshed data
- live-update diagnostics should reset on chain switch so reconnect counts, latency, and freshness state from the previous chain are never attributed to the newly selected chain
- when the realtime push channel is healthy, ordinary watermark polling should relax to a backstop interval; disconnects, fallbacks, and chain switches should immediately restore the normal page cadence. Push signals are invalidation hints only, and authoritative data still comes from the normal indexed or direct-chain reads.
- `Offer Book` should be wallet-gated inside the connected app; after connection it should keep market browsing filterable by side, asset, status, liquidity, duration, and per-side count; market-rate annotations should use a filter-scoped recent-acceptance anchor with signed deltas and a mobile-friendly explanatory tooltip
- `Offer Book` should include the market-rate shortcut widget once the user has selected a borrowing pair. The widget should accept a lending amount, estimate minimum collateral from live protocol risk parameters with a small safety buffer, show the current market-rate anchor when one exists, and route `Lend at market rate` / `Borrow at market rate` actions into `Create Offer` with pre-filled fields. It must never submit an offer directly or disable the deep link merely because collateral, price, or rate information is unavailable; in thin or unsupported markets it should deep-link with unset fields and let Create Offer show the caution banner.
- `Offer Book` status tabs should avoid row-count promises that require validating every offer on-chain; scalable scanned / hidden summaries are preferred over tab counts that would force full-market multicalls
- Basic mode should show newest-first market rows with plain language and minimal controls. Advanced mode may reveal side filters, asset filters, rate and duration sorting, exact rate, offer identity, expiry, range bounds, and partial-repay status. A filter that matches nothing should say that no row matches the filter, not imply the whole market is empty.
- offer rows should exclude self-authored offers from direct-accept pickers for the connected wallet, and accept review should always bind the signed terms to the specific visible offer and active chain before any approval or transaction is requested
- closed / filled offer rows should link to the loan they created when an acceptance record naming the offer, accepting account, and resulting loan event is available
- `Offer Book` and Dashboard offer tables should link offer IDs to `/app/offers/:offerId`; Activity, Loan Details, borrower preclose, refinance, and NFT Verifier surfaces should use the same offer-detail deep link wherever they render a concrete offer ID
- `/app/offers/:offerId` should mirror Loan Details' read discipline: indexer-first offer lookup, single direct `getOffer` fallback only when the worker is unavailable, creation transaction lookup from the indexed first-seen block, status/type/asset/rate/duration/creator display, contextual creator-only actions, and a `View loan #N` link for accepted offers
- `/app/offers/:offerId` should show proof of committed funds where applicable for materialized on-chain offers: lender offer details should show the locked-principal lien for the creator, borrower ERC-20 offers should show the locked-collateral lien, and refinance-tagged offers should show whether they are fresh-pledge or collateral carry-over. Unfilled signed off-chain offers have no on-chain offer id yet, so their detail, cancellation, nonce-invalidation, and replay-protection status should live on an order-hash / nonce keyed surface until fill materializes them into an ordinary on-chain offer.
- `/app/offers/:offerId` should list every loan produced by a range / partial-fill offer. A multi-fill offer gets a `Loans from this offer` section with total filled principal, amount-weighted average rate, status counts, collateral grouped by asset, and links to each child loan; the offer-side view may omit minimum Health Factor when it is not computed there. A single-fill offer may keep the compact `View loan` link, but a still-open partial-fill offer with one child and no header link must still make that child loan reachable. The list is based on indexed offer activity and must include both direct accepts and matcher-driven fills for either side of the match.
- offer-detail external links such as position NFTs, principal / collateral assets, first-seen block, and creation transaction should use consistent link styling, tooltips, and new-tab affordances where appropriate
- `Create Offer` should disable submit until full form validation passes, with typed validator error codes mapped through i18n, and should show token-identification trust blocks under address fields so users can distinguish canonical assets from unknown or suspicious contracts
- `Create Offer` should present canonical limit-order language from the user's role: lenders enter the maximum they are willing to lend, the minimum rate they will accept, and the collateral they require; borrowers enter the minimum they want to borrow, the maximum rate they will accept, and the collateral they are willing to lock. The UI should not make users reason about raw lower-bound and upper-bound field names during the ordinary flow.
- `Create Offer` may offer a gasless signed-offer mode for supported ERC-20 lender-principal and ERC-20-collateral borrower offers. The review should make clear that the user signs binding EIP-712 offer terms instead of submitting a transaction, that the act of signing records risk-and-terms consent, and that the offer becomes an ordinary on-chain offer only when a counterparty or keeper fills it. The UI must distinguish vault-backed offers from wallet-backed Permit2 offers, show expiry / nonce cancellation controls, and reject NFT-collateral or refinance-tagged signed offers until those shapes are explicitly supported. Wallet-backed signed offers must force all-or-nothing fill mode; partial signed fills are supported only for vault-backed offers.
- when a borrower creates an NFT-collateral offer with an ERC-20 principal, `Create Offer` may expose a `Borrow or sell` opt-in that marks the offer as eligible for a parallel marketplace sale of the NFT collateral. The opt-in itself only sets the eligibility flag on the offer; publishing the actual marketplace listing is a separate step performed against the diamond after the offer is live. The review copy should make this two-step nature explicit and explain that, once the listing is published, whichever happens first wins: lender acceptance creates the loan, while a marketplace buyer fill consumes the offer by sale.
- lender-facing offer cards and accept-review surfaces should visibly identify when an NFT-collateral offer has a live parallel sale listing, including the ask style, current ask where available, and the fact that a buyer fill can consume the offer before lender acceptance. Offer history surfaces, including My Offers, should render the sale-consumed terminal status distinctly rather than collapsing it into cancelled or filled.
- in Advanced mode, `Create Offer` should show an ERC-20 / ERC-20 risk-preview card that computes projected Health Factor, LTV, and liquidation-price cushion from live oracle and risk parameters; for canonical limit orders it should show the safest and riskiest relevant outcomes and warn clearly when the worst-case Health Factor falls below the initiation floor
- Create Offer and Offer Book accept-review should show a cross-chain thin-liquidity notice when the selected collateral is thin on the active chain but appears deeper on another supported chain. This notice is informational only; it must not redirect the user or override the active-chain oracle / liquidity decision.
- when depth-tiered LTV is enabled, Create Offer and accept-review risk previews should show the collateral's on-chain tier, effective tier after the keeper confidence floor, applicable tier max-init-LTV, whether that value came from a fresh peer-derived cache or the governance-configured per-tier max-init-LTV cap fallback (defaults `50%` / `60%` / `65%`), cache age, and whether the requested principal exceeds the active tier cap. While the master switch is disabled, the UI should continue to present the existing conservative LTV / Health Factor rules and may show tier data only as non-binding diagnostics.
- the primary Create Offer duration control should be a bucketed picker using the standard buckets `7 / 14 / 30 / 60 / 90 / 180 / 365 days`, defaulting to `30 days`; defensive validation should still reject out-of-range or non-bucket values if the form is hydrated from an external source
- Range Orders should default to the same one-input-per-role experience in Basic and Advanced modes, with advanced panels focused on risk detail, collateral availability, and explicit review copy rather than exposing raw protocol field names. When a chain has not enabled the canonical limit-order surface, the form should fall back to the single-value offer experience and explain that range matching is not active on that chain.
- Offer Book and accept-review surfaces should resolve ranged offers by role. A borrower accepting a lender's ranged offer should see the lender's maximum principal and floor rate as the direct-accept terms; a lender accepting a borrower's ranged offer should see the borrower's minimum principal and ceiling rate. If the borrower pre-vaulted more collateral than the direct-accept loan locks, the review should show that unused collateral will return to the borrower.
- The offer form explains when interest is paid: at repayment, monthly, quarterly, every six months, or yearly. Available choices and each refusal come from the protocol admission preview for the entered terms. When only payment at repayment is available, the form says why. In Basic mode a choice appears only when needed because payment at repayment is unavailable; Advanced mode exposes the available choices. A loading, failed, or unsupported preview is named and permits only payment at repayment. A selected schedule later refused by changed terms blocks continuing until the user chooses again.
- The review names the selected schedule and missed-checkpoint consequence. A loan over one year requires at least annual payments only while periodic settlement is enabled and both assets are liquid. Every loan opening, including a match, refinance, or offset acceptance, rechecks admission against the principal actually funded and current inputs; a lender-position sale inherits the existing schedule. The Rate Desk order ticket remains payable at repayment until its book can disclose schedules to takers.
- For borrower ERC-20 offers that are intended to refinance an existing active loan, `Create Offer` should expose an optional refinance-target loan id field. When present, the UI should force all-or-nothing fill mode, explain that per-loan refinance caps must already permit the terms, warn that tagging the offer does not guarantee a timely match, and pass the target loan id through the create-offer payload so the contract can enforce caps at both create and accept time. Standard offers should send an empty / zero target. Review copy should explain that accepting a refinance-tagged offer atomically creates the replacement loan and closes the old loan — every refinance completes that way (#3042).
- For borrower ERC-20 offers that opt into treasury backstop funding, `Create Offer` should expose the backstop deadline only when the backstop Role-A feature is readable and enabled for the selected market. The review should explain that the deadline must be after the configured minimum wait and before offer expiry, ordinary lenders retain priority until the deadline, and the backstop can fund only governance-approved liquid collateral within live capacity and oracle-coverage requirements.
- `Loan Details` should be wallet-gated inside the connected app; after connection it should show the live loan state, role-gated actions, a chronological on-chain timeline, claimable-state action bar, and precise event breakdowns for settlement splits, fallback collateral allocations, partial repayments, and swap retries
- Money-moving Loan Details actions must be gated by live on-chain loan status, not only the indexed row. If a loan has already moved to a terminal state while the indexer is still catching up, the page should suppress live actions such as Repay, update badges and receipts toward the more-settled state, and explain that the lists are catching up. The repay submit path should re-check status before approvals or wallet prompts and stop with a clear message when the loan is no longer repayable.
- for an active ERC-20 loan whose COLLATERAL settles in-kind (NFT collateral, or an illiquid / no-oracle collateral asset), `Loan Details` should keep the in-kind settlement risk visible for the life of the loan, not only at offer time: alongside the existing risk explainer it should show a prominent warning that on default the lender receives the raw collateral asset itself — not the lending asset, and regardless of market value — with no DEX swap and no LTV-based liquidation, so the downside is impossible to miss after the position is opened. The gate is collateral-driven (the default path routes on the collateral's liquidity), so an illiquid principal whose collateral is liquid does NOT trigger it
- NFT Verifier should show an active lending position's default settlement mode before a user buys or relies on the position NFT: liquid collateral should be labelled as liquid-settlement eligible, while NFT / illiquid / no-oracle collateral should show an in-kind default warning. The line should render only for active ERC-20-principal loans because NFT rentals use prepaid rental settlement rather than lender collateral-in-kind default.
- `Loan Details` should render a read-only collateral/proceeds proof card whenever lien or reservation data exists. For live loans, a `Collateral backing this loan` card should show the liened asset, amount, vault owner, and active/released status; lender-facing copy should present it as proof that collateral is locked, while borrower-facing copy should explain that direct withdrawals of the locked amount revert until repayment, refinance, default, or claim flow releases it. For terminal loans with deferred VPFI proceeds or surplus, the claim area should show that the balance is reserved from the withdraw path until the current position-NFT holder claims.
- `Loan Details` should offer a borrower-initiated `Swap collateral to repay` surface for ERC-20-on-ERC-20 loans, fusing the collateral-to-principal swap with the settlement waterfall into one atomic call so the borrower never has to manage the four-step withdraw / external swap / redeposit / repay flow themselves. Two modes should be surfaced: a `Full close` that drives the loan to Repaid and honours the loan's full-term-vs-pro-rata interest choice, and a `Partial reduction` that requires the offer's partial-repay opt-in and reduces principal by the swap proceeds after the lender / treasury haircut. The partial mode should reject swaps whose proceeds would retire the full principal and should direct the borrower to the full close instead so the position-NFT lifecycle and reward close fire properly.
- The borrower swap-to-repay surface should reuse the platform's existing 4-DEX swap-failover adapter set without adding new governance surface. Total swap failure (every adapter in the try-list reverts) should revert the whole transaction so the borrower can retry with better routing rather than silently fall back to a worse settlement.
- The borrower swap-to-repay surface should apply a tighter slippage cap than the HF-liquidation surface — by default 3% versus 6% — because the borrower picks the moment and is not on an adversarial clock; the cap should be an admin-tunable knob bounded by the same protocol-wide slippage ceiling that bounds the liquidation cap.
- The borrower swap-to-repay authority root should be the current borrower-side position-NFT owner, not the borrower of record on the loan struct, because claim rights travel with the NFT. The same lender-self-repay guard the regular repay surface uses should also block the swap-to-repay path so the lender or current lender-NFT holder cannot consume the loan's pledged collateral via this surface.
- After a successful swap-to-repay full close, any favourable-quote surplus principal should land in the current borrower-NFT holder's wallet directly rather than their vault, so they can spend or withdraw it immediately without an extra internal-withdraw step. The unused portion of the pledged collateral should record as a claim on the loan, recoverable through the Claim Center the same way it would on a standard full repay.
- `Loan Details` timelines and the `Activity` page should distinguish swap-to-repay repayments from canonical repayments. A full swap-to-repay should render as a terminal close with `success` accent; a partial swap-to-repay should render as an ongoing-loan event with `info` accent. Expanded swap-to-repay rows should format `Collateral swapped`, `Principal received`, and `Principal retired` amounts as token quantities rather than raw integers, and the row participant should be the borrower address that initiated the call (the current borrower-NFT owner) so wallet-filtered feeds catch the row.
- The frontend's near-realtime active-loans catch-up — the gap-filler between a fresh on-chain confirmation and the indexer worker's next scan — should treat a full swap-to-repay as a terminal close, equivalent to a standard `LoanRepaid`, so the active-loans surface filters the loan out the moment the transaction confirms. The fallback browser RPC log scanner used when the indexer worker is unreachable should also surface swap-to-repay rows so worker-down users see the same activity as the indexer-up flow.
- for loans secured by supported NFT collateral, `Loan Details` should show a live marketplace-listing banner when the borrower has opted into pre-default collateral sale. The banner should show the current ask, listing mode, marketplace order identity, conduit / transfer-agent identity where useful, current borrower-position holder, and the time remaining before the listing stops being fillable.
- borrower-position holders should be able to post, update, or cancel an NFT-collateral listing from `Loan Details` only while the loan is still inside the allowed pre-default window. The action surface should show the live settlement floor, the minimum acceptable ask after the configured buffer and fee legs, and a deliberate confirmation before cancellation because cancellation releases the listing lock.
- `Loan Details` timelines should distinguish ordinary repayment, marketplace-sale repayment, borrower-side listing cancellation, listing expiry cleanup, offer consumed by sale, and default after an unfilled listing. A marketplace fill should be presented as a proper close rather than a default.
- when a marketplace listing is no longer fillable because the grace boundary has passed, the UI should show the listing as closed or cleanup-eligible and should not encourage buyers to attempt a stale fill.
- OpenSea-offer match controls for NFT collateral listings should describe the atomic match behavior: cancel, replacement, and bidder fill happen together or nothing changes. Collection-fee metadata and signed-zone fulfillment data should be treated as loading or unsupported states when unavailable; the app must not send a known-invalid Seaport match transaction merely because an off-chain proxy could not return the required fulfillment data.
- If a borrower's ordinary repay attempt races a marketplace fill and the loan has already moved to the marketplace-settled state, `Loan Details` should replace the generic transaction failure with a tailored message explaining that the loan was settled by the buyer fill, no repay funds moved, and any borrower remainder is available through claimables.
- A scheduled-interest loan shows its current period in both modes, with the protocol preview's block, chain time, deadline, grace end, expected interest at the current amount and rate, amount paid, and shortfall. A fully paid elapsed period can be recorded without moving funds. For a short period the page explains the permissionless collateral-sale settlement and that it cannot build that sale itself; paying what is owed first avoids the sale. A paused protocol or disabled settlement is disclosed in every phase without warning of a sale that cannot run, and an unread setting stays unknown. New blocks, returning tabs, repayments in any tab, and interaction after idling refresh the card.
- `Loan Details` should show an auto-lifecycle caps card when the AutoLifecycle facet is readable and the connected wallet currently holds the borrower or lender position NFT. Borrower-position holders may set refinance-offer posting caps and borrower-side auto-extend caps; lender-position holders may set lender-side auto-extend caps. The card should show cap staleness after NFT transfer, the admin kill-switch state, rate / expiry bounds, and clear copy that keepers can act only within the approved caps and ordinary keeper authorization gates.
- `Loan Details` auto-lifecycle caps editing should add friction when the user turns on refinance or extend caps: show a best-effort warning that stays visible the whole time a cap is enabled (not only during the enable transition), require deliberate confirmation, and explain that caps do not guarantee a compatible counterparty before grace ends. For NFT collateral, and for ERC-20 collateral known to be illiquid when that read is available, the card should warn that default or liquidation can transfer the full collateral in-kind and that default auto-refinance copying is off; explicit per-loan enablement is required.
- the auto-lifecycle caps card should also make the keeper kill-switch visible at the point of configuration for auto-extend. (Refinance caps are not keeper-executed: since #3042 a refinance completes only when a lender accepts, or the matcher fills, the borrower's refinance-tagged request, so no keeper switch gates it and the card must not warn that refinance caps are inert for keeper reasons.) Because auto-extend executes against the BORROWER side, the relevant hard gates are the borrower holder's master keeper switch AND the global delegated-keeper pause — when the borrower's switch is off, OR keeper automation is globally paused by governance, the card should warn that an enabled extend cap is inert until keeper automation can run again, since those actions are keeper-executed, so an enabled cap is never mistaken for active protection. The two gates have different audiences: the borrower master-switch case warns only the borrower holder (their switch gates the borrower-side execution of auto-extend), but the global-pause case warns BOTH the borrower and the lender holder — a global pause blocks every keeper call, so a lender's own enabled auto-extend cap is equally inert. The warning should state the full fix path (master switch on, a keeper approved with the right permissions, AND that keeper enabled for this specific loan via the per-loan toggles; and note that a global pause resumes only when governance lifts it), should NOT treat the lender's keeper switch as a blocker (the lender's extend-caps are only their consent surface), and should NOT infer inertness from the approved-keeper count (a non-zero count doesn't prove a capable, loan-enabled keeper). The finer per-keeper action-permission detail is surfaced by the per-keeper toggles on the same page.
- `Loan Details` should show a prominent pre-grace warning banner near the loan title when the connected wallet is the borrower, refinance caps are enabled, and the loan is within the final 24 hours before grace begins. The banner should state that auto-refinance is best-effort, show the time remaining until grace, explain that repayment is accepted until the grace period expires, and offer shortcuts to widen refinance caps and to repay when repayment is available. The caps card should also include an Alerts CTA for Telegram / Push delivery rails so borrowers can receive keeper-side pre-grace warnings even when they are not actively viewing the page.
- `Activity` rows that reference a loan should use a clickable `Loan #X` pill linking to that loan's full details page
- Activity must read as plain language, never raw protocol event names: each event is shown with a human label (acronyms like NFT preserved, spelling consistent), the many events of a single transaction collapse into one row labelled by the real outcome with a note of how many sub-events it represents, each row states what it concerns and when and links to its transaction on the block explorer, and the list paginates rather than rendering unbounded.
- The full activity history must be reachable by users who don't see it in the navigation (a link from Positions), and when the activity data source is unavailable the page directs users to the chain-authoritative Positions view rather than dead-ending.
- An empty activity feed must not overstate what it knows. Because the feed is scanned from the busy protocol-wide event stream, the scan legitimately stops before the feed's end whenever the network holds more events than one scan window; in that case the page cannot prove the wallet has no history, so it must not claim a definitive "no activity yet" (which would be false for a returning wallet whose only positions are closed or transferred and older than the scan window). Instead it states the page's recent-only scope — that it lists recent activity and anything older is not shown here — wording that is true whether or not the wallet has older history. A definitive "no activity yet" is shown only when the whole feed was scanned to its end. Every empty variant offers the same first-move Borrow / Lend calls to action.
- `Claim Center` is the home for loan claims and platform-interaction rewards; the former standalone in-app `Rewards` page should not be treated as a live route
- Claim Center should show interaction-reward waiting states when finalization, broadcast, or mirror-chain funding has not reached the specific day window included in the user's pending claim. The UI should not treat a prior chain-level remittance as proof that later claim days are funded, and should not invite the user to submit a reward claim that is expected to fail only because the relevant mirror-day VPFI budget has not arrived.
- Claim Center and Loan Details should treat internally matched loans as terminal claim-eligible loans. Borrowers should be able to claim any residual collateral left after a partial internal match, and timelines should distinguish internal matching from external swap liquidation.
- A loan that has reached any terminal state must never present a live obligation or a live risk warning: the Loan Details receipt states what WAS owed as settled per outcome (repaid in full / covered by the default / closed), and the consequence row answers "what happens next" for that outcome instead of warning about a default that can no longer happen.
- Claim Center cards state the concrete amount and asset each claim pays out, read from the protocol's own claim record — never an unquantified "+ interest" or a description of where the money might come from. Only a claim with no fungible amount (a pure in-kind NFT/collateral transfer) may fall back to a plain-language description of what transfers.
- Position-list rows must not present a reassuring time-based state on a loan whose collateral health is poor: for active priced loans, a worse live health state overrides the time badge, and a healthy reading never softens a past-due or otherwise worse time state.
- The positions list groups loans by what needs the user — confirmed unclaimed payouts first (marked explicitly, verified against the protocol's own claim record, never guessed), then live loans, then ended ones.
- No empty or failing state may dead-end: an empty vault, claim list, rental market, or a failing balance check each offer the concrete next step (on test networks, that includes the faucet), and a successful faucet mint offers the next hop into borrowing or lending. Empty states across the guided flows read consistently — the same icon-and-heading treatment, never bespoke bare text.
- An action's label states the money direction it commits the user to: taking a lender's offer is presented as borrowing, and taking a borrow request is presented as funding it — never a single direction-blind "use this offer" that hides which side of the loan the user ends up on.
- The wallet requirement is surfaced at the start of a guided flow, not only at the final review: a disconnected user is prompted to connect up front (without being blocked from browsing), so "connect a wallet" is never a last-step surprise. After successfully posting an offer, the user can start another without leaving the flow.
- On a position's detail page, while the app is still confirming whether the connected wallet holds the position, the action area shows a clearly disabled "confirming your role" placeholder rather than nothing, so the primary action never silently disappears mid-read.
- The Basic/Advanced mode switch is persistently available wherever the navigation is — never only inside Settings — and switching modes never navigates away. On phones, every destination without a tab of its own is reachable through a real "More" menu rather than an alias to Settings.
- A Basic-mode user who lands on a power surface (offer book, rate desk) by URL is told what the surface is, offered the guided equivalent, and offered the mode switch — dismissibly, and never shown to Advanced users.
- The connected app is keyboard- and screen-reader navigable: a "skip to content" affordance lets a keyboard user bypass the navigation to reach the page body, and moving between pages places focus on the newly loaded content rather than leaving it on the link that was clicked. Every full-page state — including a not-found page — carries a top-level heading.
- Because the order book, vault, and faucet are all per-network, a connected wallet on a supported network shows the current network's name persistently in the app chrome (not only inside the wallet's own modal); an unsupported network is called out with the existing switch-network prompt.
- The app must show signs of life immediately on a cold load, even on a slow connection: a lightweight branded loading state paints from the initial HTML before the application code runs, and is replaced once the app is ready — a blank white screen during startup is a defect. Screens beyond the common entry points may load on demand behind an in-shell loading state. The startup splash must not strand the user indefinitely when the application code fails to load at all (a dropped bundle chunk, a stalled network): after a bounded wait it stops implying progress and offers a plain-language "taking longer than expected — check your connection and reload" hint with a reload action. This pre-app fallback is distinct from the post-load recovery card, which can only appear once the application has already booted.
- Once a loan is past due, Loan Details must show the concrete deadline the borrower is racing: a prominent warning with the remaining grace window counted down in plain time units, switching to grace-expired wording (collateral can be taken / can be claimed, per role) once the window closes. Protocol jargon shown at high-stakes moments — grace period, liquidation, unpriced assets, health factor, loan-to-value — carries a one-clause plain-language definition where it appears, including the loan's actual grace length when the protocol configuration is readable.
- Claim Center and Loan Details should surface fallback-pending internal-match rescue when it is available. The user should see that a lender claim may first attempt a fresh safe route or a protocol-internal match before falling back to in-kind collateral, and any successful rescue should be reflected in the timeline and claim lanes.
- For fallback-pending loans where the backstop Role-B cash exit is enabled, `Loan Details` should let the current lender-position holder opt into the backstop buyout only as an additional exit choice. The UI should show the ordinary in-kind claim remains available, the backstop first attempts market rescue, the buyout can execute only within treasury capacity and oracle-coverage constraints, and borrower top-up cases route to ordinary claim handling instead.
- borrower-side Dashboard and Loan Details rows should show an amber near-match warning when current LTV approaches the loan's snapshotted internal-match liquidation threshold but has not crossed it yet. The warning should link to repayment and add-collateral actions rather than presenting itself as an immediate liquidation state.
- public `/vpfi` is the marketing / education surface for VPFI; connected `/app/vpfi-vault` is the wallet-gated home for depositing externally acquired VPFI, withdrawing free vaulted balance, viewing fee-discount status, and checking chain-level VPFI transparency
- user-facing connected-app copy should call the personal vault experience `Vaipakam Vaults` generally and `Your Vaipakam Vault` for the connected user's own balance surfaces. Solidity / TypeScript identifiers, code-fenced names, diagnostics, and existing route paths may continue to use `vault`.
- the existing `/app/vault` route may remain stable, but its visible sidebar / page label should be `Your Vaipakam Vault`
- Asset Viewer and vault balance surfaces should display the smaller of the raw token balance and the protocol-tracked balance so unsolicited direct transfers are hidden from ordinary balance and discount views
- Vault token discovery should be history-driven rather than based on a hardcoded deployment-token list: wallet-related indexed loans and offers should provide the ERC-20 token set, while live `balanceOf` and `protocolTrackedVaultBalance` reads remain direct RPC checks for each discovered token
- Vault balance rows with a clamped balance of zero should be hidden; tiny display dust below `1e-11` token units may be hidden behind a user toggle that defaults on, with header copy showing how many rows are hidden and low-decimal tokens exempted where the threshold would hide meaningful stablecoin units
- Vault rows should show token icons when available, fall back without layout jitter when unavailable, and use the shared asset-link behavior so token symbols open CoinGecko when indexed or the active chain explorer otherwise
- in the connected-app sidebar, `Claim Center` should sit with the core lending actions before `VPFI Vault`, while token and advanced utility destinations remain secondary to loan management
- the in-app logo should route to the connected app's dashboard index so connected users return to the dashboard shell; the public navbar logo should continue to route to the public landing page
- the app's issue drawer should be labelled as `Report Issue` / `Issue Details`, not `Diagnostics`, and should generate a redacted report suitable for GitHub issue filing
- the issue drawer should use one scroll region below its fixed header so expanded chain / indexer details do not crush or hide the journey log; localized labels and long URLs must wrap cleanly on phone-width drawers
- VPFI vault deposit / withdraw failures should be written into the in-memory journey log with enough chain and decoded-error context for the issue drawer to produce an actionable support report, rather than leaving the failure only as inline page state
- the connected app should have a route-level render error boundary that turns crashes into a recoverable card with `Reload page` and `Back to Dashboard`, records a redacted app-crash entry in the journey log, and decodes common minified React error codes into plain-language support context where possible
- shared tooltip / info-tip components must keep their layout-measurement effects identity-stable so parent rerenders cannot trigger infinite remeasure loops. If an app route crashes anyway, the error boundary should keep the rest of the shell usable and include the decoded React error and component stack in the issue report payload.

Transaction-safety and single-signature flows:

- review modals for Offer Book accept, Create Offer submit, Repay, and Add Collateral should support the Permit2-first pattern where the action uses Uniswap Permit2 when possible and falls back to the classic approve-plus-action path when Permit2 is unavailable or unsupported
- Permit2 should be presented as a convenience that reduces wallet popups for supported ERC-20 actions, not as a requirement to use Vaipakam
- Permit signatures should use the canonical Permit2 deployment at `0x000000000022D473030F116dDEE9F6B43aC78BA3`, expire after 30 minutes, and include clear review copy so users understand the asset and amount being authorized
- before the final confirmation on supported review modals, the app should show a transaction preview panel based on an in-app chain simulation of the pending transaction
- the transaction preview panel should distinguish `simulated OK`, `would revert` with a readable reason when available, and `preview unavailable`
- transaction preview is advisory only and must never block signing by itself; the wallet transaction and mined receipt remain the source of truth
- preview copy should avoid false-safe states before a real simulation result arrives, and known placeholder-signature cases such as Permit2 preview artefacts should be shown as unavailable rather than as genuine failures
- third-party risk scanners, if used later for token, NFT, address, approval, or counterparty risk, should be separate from Vaipakam's pre-sign transaction simulation and should not require a transaction-scan Worker proxy for ordinary Vaipakam contract calls

Wallet connection UX:

- BNB testnet may appear as a user-facing testnet only when its deployment metadata, indexer coverage, wallet-switch metadata, oracle numeraire, and liquidation-route configuration are complete. On BNB testnet, liquidation and liquidity previews should use the configured on-chain DEX route instead of assuming an aggregator backend exists.
- Chain-specific liquidity caveats should be presented as environment limitations, not generic app failure. For thin testnet markets, valid flows should remain available when the protocol can price and route the selected assets, while unsupported assets should fail conservatively.
- Testnet-only faucet access should be shown only when the active chain is a testnet and its deployment metadata publishes faucet assets. The faucet should let connected reviewers mint the configured test assets needed for demo flows: at least two oracle-priced (liquid) test tokens so a deal can carry a different liquid token on each side, and at least two unpriced (illiquid) test tokens so a deal where NEITHER side has a price is testable (dual-consent, no health factor, in-kind default hand-over), plus the rentable test NFTs. On mainnet routes, or on testnets without the required metadata, the surface should stay unavailable rather than exposing unrestricted mint controls.
- Tokens outside the curated list must pass an independent contract-security screen before a deal that carries them can be accepted, on EVERY accept surface — a direct accept, an NFT rental (its prepayment token; a listing that names collateral is refused), and a fill of a gasless signed offer alike, since signed offers are admitted without any asset screening of their own. The screen is enforced where the acceptance is signed, not by each surface separately, so a surface added later cannot leave it out: a token flagged as unsellable or booby-trapped (honeypot, sell restrictions, counterfeit of a well-known token, self-destruct capability, per-address tax control, owner blacklist-plus-pause, punitive buy/sell taxes, or any fee on plain transfers — the protocol's vault accounting cannot absorb fee-on-transfer tokens) blocks acceptance with a plain-language reason, and softer owner-power and structural findings (upgradeable proxy, hidden or reclaimable ownership, owner-modifiable taxes or limits, anti-whale limits, cooldowns, whitelists, minting, balance rewrites) are disclosed as warnings the user must knowingly proceed past. "Couldn't verify" is never treated as clean: an unverified contract source or an unevaluated honeypot check blocks acceptance, secondary trade checks or taxes the screen could not evaluate are disclosed as warnings rather than assumed clear, and a screening-service outage holds acceptance back while offering a working retry (the check re-probes on its own and the review exposes a manual retry). Consent given against disclosed warnings is re-collected whenever the disclosed content changes. The screen re-verifies at signing time: a flag or a previously undisclosed warning landing after review aborts before any signature, and the review then shows the new finding so consent is always given against current knowledge. Curated tokens are pre-vetted and exempt; networks the screen does not cover (test networks) show a notice instead of a block. Pasting an unknown token address surfaces the same screen's verdict at entry, and posting an offer is gated and re-verified at signing time the same way accepting one is — the creator's own deposit is exposed to the same token risks. On networks with market data, the paste entry additionally shows a market-listing SOFT signal beside the security verdict: a listed token's name, symbol, and market rank (identity confirmation against paste mistakes), a caution for listed tokens outside the top 200, and a verify-the-contract prompt for addresses the market doesn't know at all. The listing line never blocks or gates anything, stays silent when its own lookup fails, and is absent on test networks — where no test token has a listing and the line would train users to ignore it. The screen also warns while the user is still BROWSING: Offer Book rows and guided-match cards carry a compact badge when a non-curated token in the offer has a concrete finding (danger, caution, or could-not-be-screened), and the guided matcher withholds danger-flagged offers from its shortlist while stating how many it hid — a thinner list must never pass silently as the whole market. The browse tier is early warning only: the book never hides rows, a still-loading screen shows no badge rather than a false alarm, and enforcement stays at the accept review. Screening a page of offers happens as one batched lookup, and verdicts are shared between the browsing badges and the review gates so each token is screened once, whichever surface asked first.
- Users can opt into off-site alerts (Telegram, with a Push Protocol channel as an alternative rail) framed as plain-language outcomes — a message before an interest payment comes due, a message when a loan gets risky — with sensible fixed risk thresholds behind the toggles; raw threshold numbers are an advanced-mode control. Every offered toggle is a real control: an opt-out must be stored and honored by EVERY detector that delivers that outcome (the due-date opt-out covers both the interest-payment reminder and the pre-grace warning), a stored preference changes only when the user actually flips its control — a device without a server read-back must not overwrite stored preferences with its local defaults, and alert outcomes that have no working delivery path are not offered. Turning the risk toggle off still leaves a final pre-liquidation warning, and the surface says so. Starting a Telegram link, unlinking, sending a test alert, and switching a warning lane off (such as the due-date reminder opt-out) each require a free wallet signature proving ownership of the wallet — the alert service must refuse to issue a link code, clear a link, send a test message, or store an opt-out without it, so nobody can point another wallet's alert stream at their own chat, spam another wallet's chat, or silently switch off another wallet's warnings. A Telegram link is confirmed by a real delivery round-trip, not the user's word: after receiving the handshake code the user triggers a test alert, the alert service sends one actual "your alerts are working" message to the linked chat, and the surface treats the wallet as linked only once that send succeeds — a handshake that never reached the bot (no stored chat) is reported plainly and the wallet stays unlinked, rather than being marked linked and silently dropping every later alert. The setup states in one honest sentence what linking stores (wallet address, alert preferences, chat id, and a small per-alert delivery record — which loan, which level, when — kept so the same event is never delivered twice) and provides a working unlink, presented as a clearly-labelled control, that remains reachable even when the link was made on another device. Enabling Push delivery records the opt-in on the alert service in addition to linking out to the channel. In builds with no alerts backend configured, the surface says so and sends nothing rather than defaulting to another environment's backend. A borrower viewing an active loan is nudged, in one line, toward the alert setup.
- the website should expose the self-sovereign risk-access surface (see ProjectDetailsREADME "Progressive Risk Access") as a dedicated wallet-gated settings page reachable from Settings: it shows the vault's EFFECTIVE risk level (read-time re-locked) in plain language, lets the user choose among the three levels with honest per-level explanations of what each additionally allows (including that illiquid pairs settle in-kind on default), states truthfully whether the choice is currently enforced on the active network (the retail deploy's master switch is off — the page must say the choice is saved but not yet enforced, never imply active enforcement), distinguishes a held-but-not-yet-active level as cooling-down versus stale-after-a-terms-change ONLY from trustworthy on-chain reads (offering the one-click in-place re-affirm only for the stale case, since re-submitting a merely-cooling level restarts its cooldown; when either supporting read fails the page says it cannot tell and suggests the lower-then-re-raise fallback), never renders the level controls over a failed tier read (a wrong default could drive a cooldown-restarting write), and exposes the strict-mode state with the disable-linger note (a recent turn-off keeps the mid-tier acknowledgement requirement in force through the configured cooldown; a failed linger read says "couldn't check" rather than implying absence). A surface that cannot yet collect the per-deal mid-tier acknowledgement strict mode demands must NOT offer enabling strict mode (that would lock the user out of their own mid-tier deals once enforcement is on) — it explains why enabling is unavailable while always offering the disable as the recovery path for a vault that enabled strict mode on another surface — presented honestly as a risk-increasing change (it removes the extra per-pair acknowledgement requirement), whose disable-linger cooldown keeps that requirement in force for the configured window. Per-pair illiquid consent and the strict-mode mid-tier acknowledgement remain contextual in the create/accept flows — the page owns only the two global controls
- Operators can disable individual position-opening write flows (posting offers, accepting offers, listing NFTs, renting NFTs, depositing VPFI) via deploy configuration during an incident; a disabled flow explains itself in plain words and states that repayments, claims, and withdrawals are unaffected. Close-out flows are structurally outside the switch's reach — an operator precaution must never trap funds or cause missed deadlines (the same entry-closes/exit-stays-open tier principle the sanctions gate follows).
- Before asking the wallet to sign, the review step should rehearse the exact pending transaction as a free read-only dry run and surface the verdict in plain words — passed, would fail (with the reason and a statement that nothing was sent), or a benign note when the only blocker is an approval the submission grants first. The rehearsal is advisory only: it must never disable signing, must say so quietly when no verdict is available, and must not be shown for transactions whose content only exists at signing time (signed attestations, state written earlier in the same submission) — a preview that routinely cries wolf trains users to ignore real warnings.
- Before any multi-step signing sequence begins (posting an offer, accepting a deal), the review screen must state how many wallet confirmations the submission will take and what each one is for — including when a token approval needs an extra reset confirmation — and while the sequence runs, the submit control must show which step the user is on rather than a single undifferentiated waiting state. The count must reflect live state: an approval already in place drops out of the list.
- A page that fails to render must never leave the user on a blank screen: the app shows a recovery card in place of the failed page — stating plainly that the fault is display-side, that funds and on-chain positions are unaffected, and that a just-signed transaction may still have gone through — with reload and go-home actions, while the surrounding navigation stays usable. Navigating to another page recovers without a full reload.
- After a successful test ERC-20 faucet mint, the app should offer a wallet watch-asset prompt so the user can see the new balance in their wallet. The VPFI vault page may provide the same add-to-wallet affordance only after the connected wallet or vault actually holds VPFI.
- ConnectKit remains the wallet picker, but mobile wallet choices should prefer working deep-link paths rather than QR-only flows when the user is already on a phone browser
- the MetaMask featured wallet path should work on mobile through MetaMask SDK / equivalent mobile-aware connector behavior while preserving direct extension connection on desktop
- Coinbase Wallet should follow the standard connector path unless mainnet testing proves the SDK flow cannot approve reliably, in which case the documented WalletConnect fallback path may be restored
- WalletConnect metadata should include redirect information so mobile wallets can return users to the dApp after approval where supported
- touch devices should show a persistent wallet-connecting banner during wallet picker and deep-link flows: first prompting the user to select a wallet, then indicating that approval is still in progress after the tab backgrounds, and hiding cleanly when the user closes the picker without deep-linking

Liquidation quote orchestration:

- Loan Details should show a `Liquidate` action for active loans with on-chain Health Factor below `1.0`
- liquidation review should quote available routes in parallel across 0x, 1inch, Uniswap V3, and Balancer V2 where configured
- liquidation quotes use the exact amount of collateral the current protocol
  sale plan permits, with each split leg quoted for its own amount. Partial
  liquidation uses the loan's recorded threshold and its permitted partial
  size; a quote for a different amount is not a valid execution quote.
- browser quote requests that need operator credentials use the configured
  platform proxy, which keeps those credentials out of the browser. The agent
  provides the active 1inch route; it provides no 0x quote route. A keeper's
  separately configured 0x access is not an app proxy capability.
- Uniswap V3 quotes may use direct on-chain quote reads across supported fee tiers
- Balancer V2 quotes may use a configured per-chain subgraph URL to find a deep eligible pool and estimate output for route ranking
- successful quotes should be sorted by expected output, with the best route and fallback order shown before the user submits liquidation
- when internal-liquidation matching is enabled, liquidation planning should surface the internal-match opportunity before external aggregator routes. The review should explain whether the loan is in the internal-match priority window, whether an opposing-direction loan or three-loan asset cycle is available, the estimated per-leg matcher incentive, and when ordinary external liquidation becomes available again.
- internal-match planning should include both active distressed loans and fallback-pending loans. Fallback-pending legs should be considered only when the oracle can price the relevant assets; they should not use the ordinary active-loan LTV gate because they have already crossed into fallback handling.
- a split-route review quotes the collateral amount in the protocol's sale
  plan. Each leg must independently clear its proportional oracle floor,
  rounded up, and the combined output must clear the total floor. Among such
  pairs, splitting is offered only when it beats the best single-route quote
  by the live improvement threshold. The review shows both legs as one atomic
  transaction; one good leg never excuses another below its own floor.
- for an active loan still inside its effective term and the configured
  mildly distressed band, partial-liquidation review states the proposed
  fraction, principal reduction, resulting Health Factor, fee and slippage
  assumptions, and that the loan remains open. A fallback size is offered
  only when the protocol confirms it is safe. Unknown bounds, a size outside
  them, failure to restore Health Factor to at least 1.0, or a size that closes
  all principal prevents offering that partial; a full route remains subject
  to its own preview rather than becoming automatically authorized.
- partial-liquidation review should also surface the borrower-protective target ceiling and dust rules when they affect route choice: a routine partial must not sell so much collateral that the post-call Health Factor exceeds the live target ceiling, except for configured deep-underwater or pre-existing-dust cases; when dust handling is enabled, a partial must not leave a fresh tiny residual that should have been full-liquidated instead.
- partial-liquidation review must make clear that there is no soft fallback: if the supplied route fails or the post-call Health Factor gate is not met, the transaction reverts and the loan remains unchanged.
- when `discountPathEnabled` is active and collateral has a valid effective tier, liquidation planning should also evaluate the liquidator-buys-at-discount route after respecting any internal-match priority window. The review should show the tier discount, debt paid, collateral seized, recipient, expected borrower surplus left in the borrower's Vaipakam Vault, and whether the route uses an external liquidator payment or the keeper's flash-loan receiver. The UI should describe this as an optional permissionless path rather than a replacement for ordinary swap-based liquidation.
- flash-loan discounted liquidation should be attempted only when a per-chain `FlashLoanLiquidator` receiver is deployed, the keeper-side enable flag is set, a collateral-to-principal quote is profitable after debt, flash-loan fee, gas/profit headroom, the loan is outside the internal-match priority window, and the sale runs through one of the Diamond's own registered, enabled swap adapters. The receiver must refuse any other venue: the quote is built with the same route builder the Diamond's own forced closes use, each aggregator quoted with its adapter as taker, and the receiver names the adapter and that adapter's quote bytes, so a hostile quote can neither redirect an approval nor call an arbitrary contract. If this branch reverts or is unprofitable, the planner should fall back to partial, split-route, or atomic liquidation.
- liquidation fallback copy should distinguish the ordinary fresh-oracle fair-value collateral split from the oracle-unavailable fallback where stale or unavailable quorum pricing causes the full collateral to settle to the lender, matching the illiquid-collateral branch. Loan timelines and issue reports should surface the dedicated oracle-unavailable fallback event when present.
- if one quote source is unavailable, the UI should still submit a ranked try-list from the remaining sources where possible
- credential-spending proxies accept only the platform's permitted origins
  and require working caller and upstream budgets. A missing or failed limiter
  refuses the request. A partly completed venue walk states that it was
  truncated and why. These budgets limit spending per serving location; they
  are not advertised as exact network-wide quotas.
- quote services that target keeper / liquidation swap adapters must carry both the approved swap-call destination and calldata, because venues such as 0x separate the ERC-20 allowance target from the rotating execution target
- frontend, worker, and reference-bot quote packers should validate destination addresses from 0x / 1inch responses and share one wire format for adapter calls so a malformed quote cannot become a half-formed liquidation transaction

Keeper-bot reference UX / ops requirements:

- Vaipakam should support a standalone public keeper-bot reference implementation for third-party liquidators once mainnet selectors are stable
- the bot should mirror the frontend / worker liquidation route orchestration: list active and fallback-pending loans that can be relevant to liquidation handling, read Health Factor and risk profile data where applicable, identify internal-match candidates, compute the smallest feasible partial-liquidation fraction where eligible, quote external venues for the relevant full, half, exact partial, and discounted-liquidation sizes, rank routes, choose among internal match, flash-loan discounted liquidation, optimal partial liquidation, split-route liquidation, and single-route failover according to live config, and submit the appropriate liquidation path
- the internal-matcher pass should bucket loans by principal and collateral assets, prefer two-loan reciprocal matches when available, then search for three-loan asset cycles among remaining eligible loans. It should respect the kill switch, per-tick submit caps, priority-window rules, and gas/profit thresholds.
- the internal-matcher pass should keep fallback-pending positions in its candidate set so a pre-claim internal-match rescue can occur between a keeper tick and the lender's final fallback claim
- the bot may also include a Range Orders matcher detector: page active offers, bucket compatible lender / borrower candidates, call match preview, submit `matchOffers` for valid pairs, respect per-tick preview / submit caps, and keep polling quietly while the partial-fill master flag is off
- keeper / solver documentation should cover signed-offer matching and standing-intent filling: materialize only the signed slice being filled, enforce min-slice / all-or-nothing / no-dust-remainder constraints before submitting, reuse the ordinary matching safety checks, and respect per-user solver permissions for permissioned standing intents.
- keeper / solver documentation should cover intent auto-roll and backstop execution separately from ordinary matching. Auto-roll requires the lender's dedicated permission and must refuse sold lender positions or non-clean terminal outcomes; backstop Role-A and Role-B keepers must observe treasury capacity, collateral allowlists, oracle-coverage requirements, and the independent feature switches.
- the protocol-operated keeper runs matching, liquidation watching and its
  other armed duties on a separate always-on Oracle Cloud VM, using a dedicated
  Cloudflare database for operational state. This states the intended move,
  not a completed migration. The UI describes a best-effort convenience
  service; community matchers remain allowed whenever on-chain matching is
  enabled. Scheduling, state ownership and failure behavior follow
  [Keeper Operations](KeeperOperations.md).
- the keeper liquidity-confidence relay should expose enough read-only state for app diagnostics to show when an asset's effective depth tier is being held below its on-chain tier. The relay should persist promote / demote state in D1, run periodic 0x / 1inch slippage checks, submit `setKeeperTier` only when thresholds are met, and treat external venue checks as advisory confidence signals rather than direct parameter sources.
- Tier-3 promotion diagnostics should show the "battle-tested elsewhere" signals when used. A collateral listing is required: the asset must be enabled as collateral (a non-zero loan-to-value) on a curated lending market with meaningful depth on that chain, and a market where anyone can list any collateral does not count. Large-cap / high-volume CoinGecko market data and sustained aggregator quote health add confidence but never stand in for the collateral listing, and at least one market-data signal must back it. Missing API data should keep the asset conservative rather than promoting by default.
- keeper and operator surfaces should show tier-LTV cache freshness, peer-derived values, the governance-configured per-tier fallback caps, refresh rejection reasons, and whether the cache has passed the stale-warning threshold so humans can refresh before loan initiation falls back to those caps.
- keeper and operator surfaces should show flash-loan discounted-path readiness per chain: receiver deployed address, Aave / Balancer provider availability, keeper-owner match, keeper-side enable flag, swap-adapter quote health, last submitted flash-loan liquidation, and fallback reason when the keeper chooses partial / split / atomic instead.
- the public bot documentation should describe setup, chain coverage, optional aggregator API keys, logging, MEV-protection options, and clear scope limits
- the production keeper and public reference bot should include an auto-lifecycle pass or detector for auto-extend where enabled: scan active loans, read both sides' caps, respect the admin kill switch and per-tick caps, submit only terms the contract will enforce, skip an extension the borrower-position holder cannot fund (their reserve for the loan plus their other free balance of the principal asset, against what the extension would charge now) with those figures stated in its log, leave an unreadable funding result for the next run with the reason stated, and continue past per-loan failures without stopping the whole cron tick
- the production keeper should include a pre-grace watcher for loans with refinance caps enabled: scan active loans near the grace boundary, throttle repeat sends, and dispatch warnings through the user's configured Telegram / Push rails for every such loan not yet refinanced; no offer in the book suppresses the warning, since an offer that only looks compatible can fail to fill and anyone can post one
- Bots use published interfaces matching the deployed protocol; an interface mismatch must not silently change the meaning of a read or transaction.

VPFI vault and discount UX:

- the public VPFI route is a marketing / education surface for VPFI utility; the connected app route is the wallet-gated home for depositing, holding, withdrawing, and inspecting VPFI fee-discount state
- user-facing copy should describe the active actions as `Deposit VPFI`, `Withdraw VPFI`, and `Hold VPFI for fee discounts`; it must not imply that Vaipakam sells VPFI at a fixed rate or pays a staking APR on vault-held VPFI
- users acquire VPFI outside the protocol and may deposit it into their Vaipakam Vault through the connected app; the app should not require or prompt a protocol fixed-rate purchase step
- the VPFI page should make clear that depositing is open to any VPFI holder, no existing loan is required, and the user's Vaipakam Vault can be created automatically on first deposit
- VPFI vault deposit may use Permit2 when supported, with fallback to the classic approve-plus-deposit flow
- withdrawal should be labelled as `Withdraw VPFI`, not `Unstake`, and should return only the free protocol-tracked VPFI balance after subtracting live collateral liens, live offer locks, intent working-capital locks, held-for-lender reservations, lender-proceeds reservations, and borrower-surplus reservations
- when VPFI is present but locked or reserved for a position-NFT holder's future claim, the UI should explain why it cannot be withdrawn
- VPFI discount tiers follow the canonical Base-resolved model: Base computes the effective tier from protocol-tracked vaulted VPFI, and mirror chains apply the latest authenticated cache when loans settle there
- on mirror chains, the VPFI page should label local protocol-tracked balance as local utility balance and explain that changing the canonical tier requires managing VPFI on the canonical chain; local mirror deposits may support local fee-payment / discount application but do not raise the canonical tier
- the UI should expose a single common platform-level user setting for consenting to the use of Vault-held VPFI for fee discounts, surfaced on `Dashboard`, not as an offer-level, loan-level, or VPFI-page-only toggle
- offer-level or loan-level consent toggles are not required for VPFI fee discounts once that common platform-level setting is enabled
- VPFI tier thresholds should display in token units rather than raw 1e18-scaled base units across discount-status cards, tier tables, tooltip placeholders, and consent copy
- borrower and lender fee-discount messaging should follow the tiered model from `docs/FunctionalSpecs/TokenomicsTechSpec.md`, not a single flat discount
- the borrower fee model is the two-mode **HoldOnly** (tier discount delivered as a direct reduction of the lending-asset LIF at acceptance — no VPFI moved) / **Full** (an optional per-party native-VPFI **tariff** paid into the recycle bucket for an extra own-side discount) model (TokenomicsTechSpec §6/§6b). The older "pay the full LIF up front in VPFI → rebate" custody model is removed from the platform (#1980); no copy may tell a borrower they pay the LIF in VPFI, that VPFI is held for the loan, or that a rebate follows. **Copy rule for the Full tariff:** it is a fee (a native-VPFI quantity), never framed as buying/redeeming VPFI, a token price, a yield, or a rebate on itself — the same no-purchase-price, no-APR discipline as the deposit/hold copy above.
- borrower VPFI-discount copy must follow the effective-tier model: the tier discount reduces the lending-asset Loan Initiation Fee at acceptance, the tier is pinned then, and nothing about the fee changes at close, default, or HF liquidation
- the Offer Book accept-review modal should show the Loan Initiation Fee in the lending asset, after any tier discount, and the principal the borrower receives net of it
- the Loan Initiation Fee is term-based (TokenomicsTechSpec §5): marketing, FAQ, overview, user-guide and whitepaper copy state it by term — the base rate up to the base term, rising evenly to the yearly rate at the one-year point, then the yearly rate a year, pro rata — and never as one flat percentage for every loan; a worked example names its term; the four settings are read live from the published configuration snapshot when it carries them, and a setting the site cannot read live is shown as the default and labelled so, never as a live figure (a figure computed from the settings is live only when all four were read live)
- borrower-facing shortcut copy may say the tier discount lowers the Loan Initiation Fee, but should never describe a later VPFI rebate
- the Claim Center shows no borrower VPFI rebate line; a borrower claim carries none
- when a user's canonical balance has satisfied the min-history gate but a mirror chain has not yet received the updated tier, the app should surface a manual `Push my tier to mirrors now` action wired to the tier-poke path; this should be presented as an edge-case refresh, not a normal required sync step

Alerts and notification preferences:

- `/app/alerts` should let borrowers configure per-loan HF threshold alerts and delivery rails
- HF threshold notifications stay compulsory once any delivery rail is enabled
- borrowers with refinance-offer posting caps enabled should be prompted from Loan Details to configure Telegram or Push alerts so the pre-grace watcher can warn them before grace expiry while the loan has not been refinanced
- paid Push notification event types should be individually toggleable, defaulting on for new subscribers: claim available, loan settled / defaulted, offer matched, maturity approaching, and partial repayment received
- periodic-interest checkpoint reminders should reuse the loan-alert rail. Borrower reminders are priority notifications, lender reminders are courtesy notifications, and the lead time should come from the live `preNotifyDays` governance setting shared with maturity reminders.
- the Push rail should disclose the current flat notification fee in the active protocol numeraire, explain that Telegram remains free, and make clear that the VPFI fee is deducted from the user's Vaipakam Vault only on the first paid Push notification per loan side
- the UI should warn when the user's Vault-held VPFI balance appears insufficient for the notification fee, while the on-chain billing path remains authoritative

Reward-claiming UX:

- Vaipakam should provide a simple and consistent platform-interaction reward claiming experience across all supported chains
- platform-interaction rewards are earned from lending and borrowing activity using the tiered and time-weighted logic defined in `docs/FunctionalSpecs/TokenomicsTechSpec.md`
- there is no staking-yield reward stream and no staking-rewards claim card; vault-held VPFI supports fee discounts only
- interaction-reward claims remain chain-local where the activity was earned, while fee-discount tier status follows the canonical Base-plus-mirror-cache model
- no mandatory network switching should be required during ordinary interaction-reward claim flows themselves
- `Claim Center` is the canonical surface for platform-interaction reward claims and should sit above the per-loan claim rows
- the interaction-rewards card should show pending VPFI, lifetime claimed VPFI reconstructed from `InteractionRewardsClaimed` events, and an expandable `Contributing loans` list
- contributing-loan rows should link to Loan Details and describe the user's numeraire-denominated participation contribution, not pretend that a precise per-loan VPFI amount exists
- when a global interaction-reward denominator has not yet been broadcast to the local chain, the Claim Center should show a waiting state for that day rather than offering a transaction that would revert
- after a successful claim, the UI should show the exact amount claimed, refresh wallet / vault balances where relevant, and optionally offer a VPFI transfer surface without requiring bridging for ordinary claims
- if the user has no pending rewards on the current chain, the `Claim Rewards` action should be disabled or hidden with a helpful message such as `No rewards available to claim on this chain`
- if the network is unsupported or the wallet is not connected, the UI should clearly explain that rewards can only be claimed on supported lending chains
- the shared fee-discount consent flag is separate from reward claiming and must not gate reward visibility or reward-claim actions

Sanctions-screening UX:

- when the active chain has a sanctions oracle configured, the app should show sanctions banners only for a connected wallet or relevant counterparty that actually matches the oracle
- the banner should explain in plain language that new positions, deposits, VPFI fund-flow actions, liquidator rewards, and recipient claims are blocked for the flagged wallet, while debt close-out paths remain available where needed to protect an unflagged counterparty
- when proceeds are owed to a flagged wallet, the UI should describe them as locked in that wallet's Vaipakam Vault until the flag clears, not as withdrawable or lost
- when a flagged wallet owns a Vaipakam position NFT, the UI should explain that the position is frozen in place: it cannot be transferred or claimed by that wallet while flagged, but protocol settlement may still complete so clean counterparties are not stranded
- the banner should appear on action-heavy app surfaces where the user can be affected, including Dashboard, Create Offer, Offer Book, VPFI Vault, Loan Details, and Claim Center
- clean wallets should not see persistent sanctions education banners; the public Terms prohibited-use clause remains the general policy surface

Untracked-asset adoption UX:

- The advanced adoption page handles untracked tokens, NFTs, and multi-token balances in the connected account's vault. Adoption credits the vault without moving funds; a separate ordinary withdrawal follows account protection. [Vault Operations](VaultOperations.md) defines the ownership and protection rules.
- the route stays out of the main nav, footer, Dashboard shortcuts, and basic user guide; the vault card may link an identified untracked asset to it; the Advanced User Guide — or an equivalent in-app explainer section (e.g. a Help-page card) that first explains the dust-poisoning risk — may deep-link to it for users who already understand the risk. Because the Advanced User Guide is served from the marketing site and the recovery route lives on the connected app, that deep link must be the recovery page's full address on the connected app — a path relative to the guide's own site would be a dead link, leaving a reader who followed the app's link out to the guide with no way back into the flow. Every language edition of the guide must carry the same working link
- the page should emit `noindex,nofollow` metadata and should not be promoted as a normal portfolio-management surface
- The form asks for asset kind, contract, token identifier where applicable, declared source, and quantity for divisible assets. It reads the protocol's own untracked amount for that exact asset on lookup and before signing. A single NFT has no amount field; a wrong asset standard is refused by name.
- The declaration identifies the wallet or contract believed to have sent the asset. The result states adoption into the vault, never a wallet payment; a withdrawal may subsequently be paid, queued, or refused under protected mode.
- a token that does not publish a symbol or a decimal format must stay recoverable — amounts for it are entered and shown in raw smallest units, whole numbers only — but that treatment may only follow from a POSITIVELY RECOGNISED answer by the token itself — it declined, returned nothing, or answered in a format that cannot be read — and never from a failed read or an unrecognised failure. Any failure to reach an answer (network unreachable, and equally a node refusing or erroring on the request, such as a rate limit) must fail the lookup and say the token's details couldn't be read, so the user can retry. Silently taking a failed read as "no decimal format" would make an ordinary token accept an amount interpreted in its smallest units, so a user entering `1` would authorise a fraction of a token instead of one — a wrong amount the user cannot see in what they sign
- "declining to answer" covers every answer the app cannot use, not only a refusal to answer: some long-standing tokens publish their symbol in an older format the current standard replaced, and the network returns it perfectly well even though the app cannot read it as a name. Because these details are optional decoration, any answer the network delivers — however unusable — may fall back to the shortened token address for a symbol and to raw smallest units for a decimal format. Only a failure to REACH the network keeps the stricter treatment above, since that alone says nothing about the token. Where the older symbol format is the cause, the app should prefer reading it in that format and showing the real ticker, falling back to the shortened address only if that read fails too; doing so must not slow down a token that publishes its symbol normally
- before signing, the user must pass a deliberate confirmation step — a modal or an equivalent dedicated review step that replaces the form — that includes the standing warning and requires typing `CONFIRM`
- the wallet signature should use the on-chain recovery domain / nonce / acknowledgement reads (`recoveryDomainSeparator`, the user’s recovery nonce, and `recoveryAckTextHash`) so the app signs the same EIP-712 statement the contract verifies
- Transaction evidence distinguishes an adopted asset from a recovery ban. A confirmed ban is a completed transaction with adoption blocked, not a generic failed receipt. Asset kind and token identifier remain part of every saved attempt and result.
- the blocked outcome must be described in full, not as a limit on this page: declaring a sanctions-listed sender flags the WALLET and blocks every new-position action across the protocol — creating or accepting offers, deposits, recovery and the like — while existing loans stay repayable and closable, and the block lifts by itself if that address is later removed from the sanctions list. Because outcome cards are deliberately shown ahead of every other check, this card is the only status the user gets after such a transaction: a wording that mentions only the recovery page leaves them to discover the wallet-wide block by hitting it elsewhere with no explanation. The same three facts should be worded consistently wherever the risk is stated in advance (the standing warning on the form, the in-app explainer) so the surfaces do not appear to describe different consequences
- a result must be described from what the transaction actually recorded, not from what the user submitted. The amount, the token and the declared sender shown on a result — and repeated in any success or blocked-recovery wording — should come from the outcome the transaction emitted, using the submitted details only for what that outcome does not carry. This matters because a wallet may replace a transaction with one carrying different values, and reporting the submitted values beside a link to a transaction showing different ones is a false statement, not merely a stale one. If the recorded outcome names a token the app holds no decimal format or symbol for, it should say so and state the amount in that token's smallest units next to its address, never format it with another token's decimals
- because the signed declaration states the user has read the Advanced User Guide's stuck-token-recovery section, the confirmation step should link that section directly, and the in-app explainer should link it too
- if the user's wallet replaces the submitted transaction (a speed-up or a cancel), the app should follow the replacement: every reported outcome and transaction link should name the transaction that actually mined. How that replacement is reported depends on what the wallet actually did, and only a cancellation is definite: a cancellation that mines without performing a recovery should be reported plainly as "nothing was recovered". A mere fee bump is not that — it re-sends the same instructions at a higher price, so the transaction that mines is still the recovery. Neither is a replacement that merely carries different instructions: "different instructions" also describes a second recovery for a different token or amount, so a replacement the app cannot decode a result from is an unreadable outcome, never a statement that nothing happened
- every settled result must offer a plain way to begin a new recovery, because one wallet can hold unsolicited tokens from more than one sender and the page stays open on the result it just produced. A completed recovery is a settled result for this purpose: it was read from what the transaction recorded, its remembered record is already forgotten, and a fresh attempt reads the remaining recoverable amount and is authorised on its own. The single deliberate exception is the blocked outcome — a wallet flagged that way is barred from new positions protocol-wide until the declared address is de-listed, so offering a fresh form there could only walk the user into another attempt that cannot succeed; that card ends with the standing explanation and the note that the block lifts by itself. The processed-but-unreadable result keeps its own two-step way out described above
- once a recovery transaction has been broadcast, the app must not offer an action that discards its identity while its result is still unknown; the only way forward from an unconfirmed submission should be re-checking that same transaction, and only a resolved result — recovered, blocked, rejected, or confirmed-but-undecodable — may unlock starting a fresh recovery, so a transaction that quietly succeeded cannot be recovered a second time
- an unresolved submission must survive leaving the page: the app should remember it against the wallet and network that sent it, so a reload, an account switch, or a network switch returns to the same unresolved-submission state instead of a blank form that invites a second recovery, and should forget it as soon as the result is known. A remembered submission belongs to one wallet on one network and must never be shown to any other
- every result card belongs to the wallet and network it was produced for, and the app must stop showing it the instant the connected wallet or network differs — in the same redraw, not once some later tidying-up runs. Result cards are deliberately shown ahead of every other check on the page, so that a wallet blocked BY its own recovery still gets the explanation rather than a generic block; that ordering means a direct switch from one account to another, or from one network to another, would otherwise redraw the previous wallet's result for the new one. The transaction link on such a card must also be built from the network the card itself belongs to, never from whichever network happens to be selected when it is drawn — pointing a real transaction at another network's explorer states something untrue about it. A result the app suppresses this way must read as though there were no result at all: the user lands on the ordinary starting state for the wallet they just switched to
- re-checking an unconfirmed submission must cope with a wallet that replaced it: looking up the original submission can then never succeed, so when it cannot be found the app should decide from the user's own on-chain recovery counter, which advances exactly once per processed attempt whether that attempt recovered the tokens or was blocked. If it advanced, the app should state plainly that an attempt was processed — without claiming which of the two results it had, because it cannot read that — and must not unlock a fresh recovery. If it has not advanced, "nothing was recovered" may only be stated on positive evidence, never on a failed reading: the network must positively answer that it does not hold the submission (a look-up that errors or goes unanswered is not an answer), and the approval the user signed must have expired, after which that submission can never be accepted again. Until both hold, the submission stays unresolved and the app should say when it will be able to give a definite answer rather than guess at one. Anything the app cannot read must leave the submission unresolved. A counter that reads BELOW the value the attempt was authorised against is one of those unreadable cases and not an unchanged counter: that counter can only ever advance, so a lower reading is proof the network answered inconsistently — a stale or lagging reply — and says nothing about the attempt. The app must keep the submission unresolved and keep its remembered record in that case, never concluding that nothing was recovered
- a "an attempt was processed" verdict is a lasting lock, not a notice that disappears on the next page view: that attempt may have moved only part of the stuck balance, so the app must remember the verdict against the same wallet and network, re-present it after a reload, and never re-open a fresh recovery by itself. The only way past it is an explicit two-step acknowledgement by the user — a first action confirming they have checked their wallet, then a separate confirmation stating that the earlier attempt already used up its approval and that anything from here is a new, separate recovery limited to what is still in the vault
- because recovery is authorised by an ordinary wallet signature that the protocol re-derives and compares against the sender, a smart-contract account (such as a Safe) cannot complete one; the app should say so before the form rather than after a typed confirmation and a doomed transaction. A failed check of the account type must not block an ordinary wallet — that check may only add a block, never remove one
- the account-type verdict must describe the wallet that is connected NOW. It belongs to the account and network it was read for, and while the connected account or network differs from that, the app must show its ordinary "checking" state rather than the previous account's answer — otherwise switching from an ordinary wallet to a smart-contract one presents the form to an account that can never complete a recovery, for as long as the fresh check takes to answer
- an ordinary wallet that has delegated its behaviour to a smart-account programme (the account-abstraction upgrade an everyday wallet can opt into without changing its address) is still an ordinary wallet for this purpose: it signs with the same key, so recovery works and the app must allow it. Only an account that is a contract in its own right may be blocked — the account-type check must recognise the delegation and not mistake it for a contract account
- the moment the user's signature exists and the send has been handed to the wallet, the app must treat the attempt as possibly-live even before the wallet names a transaction. A wallet that accepts the send and never answers leaves a recovery that may well be on its way, so a failure at that point must land on the unresolved-submission state — described honestly as "we don't know whether this was sent", with no transaction link to offer and the user pointed at their wallet's own activity list — and never back on a re-armed confirmation card. Re-checking such an attempt cannot look anything up by transaction, so it should decide from the user's on-chain recovery counter and the expiry of the signed approval alone: an advanced counter is the same lasting lock as any other processed attempt, an unchanged counter past the expiry means it can never go through, and anything else leaves it unresolved
- the app must not let a second recovery be signed while one is already outstanding for the same wallet and network, including from another browser tab. It should re-read the remembered submission immediately before asking for the signature and, if one exists, refuse to sign and present that submission instead; a tab that is sitting on the form or the confirmation step should also pick up a submission another tab records, so both tabs show the same state
- reading before the signature is not enough on its own: the app must CLAIM the outstanding-recovery record before the signature prompt opens, not after it returns. Two tabs can otherwise both find nothing and both proceed, and — because both attempts are authorised against the same approval counter — the one that finishes second can wipe the record protecting the other's live transaction. Each attempt should therefore carry its own identity, recorded with the claim, and every later clearing or updating of the record must apply only to the record still carrying that same attempt's identity. A record left by an older version of the app that has no such identity must still be recognised and resolved rather than stranded
- claiming early is still not enough unless the claim ELECTS a single claimant: looking for an outstanding attempt and then recording one is two separate steps over a store every tab of the site shares, so two tabs can interleave between them and both believe they claimed it. Per-attempt identities only make that collision survivable after the fact — they never decide who won. The claim must therefore be taken under a lock that spans every tab of the site for that wallet and network, held across the look-and-record pair alone. A tab that finds the lock already held must be told an attempt is in flight — the same answer as finding a recorded attempt — and must not sign. The lock must never be held across the wallet prompt, which the user may leave open indefinitely; the recorded claim is what protects everything after it. Where the browser offers no such lock, the app should record its claim and then read it back before signing, and a tab that reads back somebody else's attempt must stop without signing
- because that claim exists before anything is authorised, it must be released whenever the app OBSERVES that the authorisation did not happen: a signature prompt that comes back declined or failed releases it, and so does a prompt that comes back to find the connected account or network changed in the meantime, since nothing has been sent under the identity that made the claim in either case. Leaving it in place in those cases would lock the wallet out of recovery until an approval it never signed expired. A prompt the user simply abandons — never answered, or still open when the tab is closed — is a different case and must keep its claim: nothing came back from the wallet, so it cannot be known that nothing was signed, and the claim is left for the ordinary re-check to resolve at the expiry of the approval. Once the signature exists and the send has been handed to the wallet, the ordinary possibly-live treatment takes over and the claim may only be released by evidence
- a card describing a CONFIRMED transaction whose outcome could not be read must not tell the user to avoid acting while offering an action: this state is settled, starting over is deliberately permitted here, and the wording must say so. It should point the user at the transaction to see what happened and describe the action as beginning a separate new recovery limited to what is still in the vault. The warning against acting belongs only to a submission that has NOT confirmed, where it is true
- when the app resolves a submission and forgets it, it must forget only that submission — never a newer one recorded since (for example by another tab), because discarding that would silently disarm the protection the newer submission is under
- the reverse also holds: when another tab REMOVES the shared record — because it settled the attempt, or because the user declined the signature there — a tab still showing that attempt as unresolved must release it and return to a fresh form. Otherwise the user is left looking at a card describing something that no longer exists, and for an attempt declined before any transaction was ever sent there is nothing for "check again" to find, so the card would sit there until the signed approval expired. The release must be narrow: it applies only when the removed record is the attempt the card describes (a newer attempt must be left untouched), and only to an unresolved card — a settled result the user still needs to read, whether it succeeded, was blocked, or recorded a processed attempt, must never be cleared away by another tab tidying storage
- the release must also hold when the two pieces of news arrive together: another tab can record an attempt and remove it a moment later — a signature declined as soon as the wallet opened — and both changes reach this tab before it has had a chance to redraw. The tab must decide the release from the state it has just taken on, not from the state it was last drawn in, or it skips the release and is left showing a card for an attempt that was already withdrawn
- that release must be decided from what the CHANGE itself reports — which attempt left the shared record, and which one (if any) replaced it — never from re-reading the record after the fact. A tab in the background may only get to the news once the other tab has already removed the displayed attempt AND claimed a new one, and a re-read then sees only the newer attempt: the tab concludes the record is still occupied, keeps the stale card, and does the same when the news of the new attempt follows — stranding it permanently on an attempt that no longer exists. Releasing what left must also come BEFORE adopting what replaced it, or the stale card blocks the newer one from being picked up. All the narrowness above still applies to the release, and a change that names an attempt other than the one on screen must still leave the card alone
- if the browser refuses to store the remembered submission at all (private browsing, storage disabled or full), the app must say so plainly on the card the user is looking at rather than behave as if the record exists. It should not block the recovery, but it should state that closing or reloading the tab will lose the app's ability to pick the attempt back up, and that the user should check their wallet's activity before trying again
- when a re-check resolves to a rejected transaction and the app no longer holds the details the user originally reviewed — the usual case after a reload or an account switch — it should return the user to a fresh, usable form carrying the rejection reason, never to a confirmation card with nothing in it
- if sanctions-oracle checks are unavailable or revert, the app should surface a fail-safe blocked state and avoid retry loops that imply the user can bypass the check
- the last-moment re-screen of the connected wallet itself must fail CLOSED, exactly as the availability check does: recovery's outcome is decided by the screening service, so a wallet-specific screening query the app cannot read is not permission to sign. An unreadable screen should leave the user in the same retryable blocked state an unreachable availability check produces, while a wallet the service positively flags is reported as blocked
- that fail-safe blocked state should distinguish a screening service that is confirmed absent on the network from one the app simply could not reach. Both keep the form closed, but the first is a permanent property of the network and should be stated as such, while the second is a passing failure: it should say the check did not answer, retry a bounded number of times on its own, and offer a manual retry, so a momentary read failure does not read as a permanent verdict or require a page reload to clear. The same distinction must survive the last-moment re-check the app makes immediately before asking for the signature: neither answer may proceed to sign, but a service that did not answer must be reported as a retryable failure and leave the retry route open, while only a confirmed-absent service may be described as permanently unavailable here
- Disowning the selected token may be offered only as an advanced declaration that emits an event; the UI must not imply that it moves tokens or changes accounting
- The vault card links all asset kinds to adoption with identity prefilled, never source or amount. A replaced account sees the current adoption limitation instead. Disowning remains on the card without adoption's declaration, signature, or screening gates.

Activity and local log-index requirements:

- the frontend log index should be the common source for Activity, Loan Details timelines, reward lifetime totals, filled-offer links, cancelled-offer reconstruction, staking / interaction claim history, and Range Orders match / close events
- cache-reader migrations may reconstruct newly derived fields from already-cached events on hydrate when the old cache captured the necessary event data
- adding brand-new event topics to the `getLogs` allow-list should bump the cache key so historical events are captured once through a deliberate rescan
- user-facing success states for writes must be driven by successful transaction receipts, not merely by inclusion in a block; reverted receipts should propagate as errors across shared Diamond and ERC-20 helpers

Withdrawing VPFI from vault:

- because VPFI held in the user's Vaipakam Vault is used for discount-tier eligibility and fee utility, users should be able to withdraw free VPFI from the vault back to their wallet
- the UI should provide a clear `Withdraw VPFI` action on the connected-app VPFI vault page
- the withdraw action should show the user's current protocol-tracked Vaipakam Vault VPFI balance and the maximum amount available to withdraw
- the maximum amount available to withdraw must be the free VPFI balance after subtracting live collateral liens, live offer locks, intent working-capital locks, held-for-lender reservations, lender-proceeds reservations, and borrower-surplus reservations
- the form should include a `Max` shortcut prefilled with the computed free / withdrawable VPFI amount, not the full Vaipakam Vault balance when some VPFI is locked or reserved
- the confirmation step should show the amount being withdrawn and the possible impact on fee-discount tier / eligibility; it should not mention staking yield or APR
- if the user has enabled the shared `Use VPFI for fee discount` consent flag, the UI should warn that withdrawing may reduce or disable future fee discounts
- after a successful withdrawal, the UI should refresh Vaipakam Vault balance, wallet balance, and discount tier in real time
- users should still be allowed to withdraw free VPFI while they have active loans, but the UI must clearly warn about the immediate discount-tier effect
- if the user has zero withdrawable VPFI in vault, the action should be hidden or disabled with a helpful message
- withdrawing should be implemented as a local chain action only; no cross-chain messaging should be required for the withdrawal itself

Connected-app network model in Phase 1:

- the Vaipakam core protocol is intended to run as a separate Diamond on each supported network; current public testnet deployments may exist on Base Sepolia and Sepolia while mainnet deployments remain gated by the production rollout process
- supported Phase 1 networks are `Base`, `Polygon`, `Arbitrum`, `Optimism`, and `Ethereum mainnet`
- `VPFI` is cross-chain, and the interaction-reward denominator / reward-funding path also uses cross-chain messaging so each chain can claim against one protocol-wide daily interest total; loans, offers, collateral, repayment, liquidation, preclose, refinance, and keeper actions still stay on the currently selected network
- the app should make the active network clear and treat each network as its own local protocol instance with a dedicated Diamond deployment per network
- the connected topbar / wallet menu should show both chain icon and chain name after connection, collapsing to icon-only only on very narrow viewports while preserving the accessible chain name
- in-app pages should not mount a standalone pre-connect chain picker; read-only pre-connect chain exploration belongs on public Analytics, while wallet-gated app pages should take chain context from the connected wallet
- the connected-app top bar should show one shared indexer status badge for cached / live-read state rather than duplicating badges in individual page headers
- the indexer badge should be a compact single-signal data-freshness pill based on block-space: the gap between the freshest data block known to the page and the chain's current safe head
- freshness should combine the worker indexer frontier and the browser's direct RPC tail-scan frontier. The badge should show green `Live` only when the safe-head gap is below 100 blocks and no registered data source is actively fetching.
- badge states should distinguish `Live`, `Live updating`, `Loading`, `Catching up`, `Behind`, live direct-RPC fallback, live chain-scan fallback, and local-dev mode when the wallet is on Anvil / Hardhat
- the badge should avoid stale `minutes ago` framing as the primary health signal because block gap captures both chain progress and watcher liveness more directly
- the badge's info action should open a concise inline popover anchored to the badge, not the full diagnostics drawer; the popover should show the state pill, chain, last safe block indexed, freshest data block, live chain safe head, blocks-to-catch-up, fetch-in-progress status, data source, and a short safe-block footnote, and it should close on click-outside or Escape
- the live chain safe-head probe should run at a short bounded cadence only while the badge popover is open, so merely mounting the top bar does not create a continuous RPC poll
- the Issue Details / diagnostics drawer should include a collapsible `Chain & Indexer` panel; its collapsed header should preserve the state pill, while the expanded table should show chain id, last indexed safe block, freshest data block, live chain safe head, blocks-to-catch-up, next index fetch countdown, fetch-in-progress status, cursor last-advance timestamp, data source, indexer endpoint, browser storage usage, frontend build identifier, and a short explanation of safe blocks
- the diagnostics panel may use the same live safe-head probe as the badge popover only while the panel is expanded
- the Chain & Indexer panel should default collapsed when the drawer is opened from the floating issue button so failure events remain the first visible support context; the expand/collapse control should expose ARIA expanded / controls semantics
- labels should use `Last safe block (indexed)`, `Freshest data block`, and `Chain safe head` so operators can distinguish watcher D1 progress, direct-RPC tail coverage, and the live safe head separately
- `Fetch in progress` should summarize whether registered hooks are still loading. It should not imply that money-moving actions are safe without direct contract reads.
- `Next index fetch in` should count down to the next `/offers/stats` / indexer-cursor fetch and reset from observed indexer updates rather than a guessed timer
- advanced-mode users may get a deliberate `Purge browser-side state` control in that diagnostics panel; it must require confirmation and should clear IndexedDB, localStorage, and sessionStorage for the current origin so stale decode/cache states can be reset after redeploys
- frontend builds should expose a build hash and build timestamp in the diagnostics panel when available, falling back gracefully when git metadata is unavailable
- a build of a given commit, with the same build settings, must produce the same files every time, so the served site can be checked against the commit it claims to be; the timestamp a build shows is therefore the commit's time, and a build that cannot read its commit says in its log that it will not match a rebuild
- manual force-refresh controls belong only on pages where the user is inspecting mutable lists, including OfferBook, Activity, Dashboard, and Your Vaipakam Vault
- those page-level refresh controls should share one adaptive cooldown state machine: a 30-second baseline, exponential growth for repeated clicks up to a 5-minute cap, reset after a quiet period, a draining right-to-left progress bar, stable-width countdown digits, and `Syncing` / `Synced` / idle status states
- app refresh probes should use named watermark tiers rather than scattered interval literals: OfferBook `hot` at 5 seconds active with idle backoff, Dashboard / Vault / Offer Details / Activity / badge diagnostics `warm` at 30 seconds active, and Analytics `cool` at 180 seconds active; all tiers pause while the tab is hidden and resume with an immediate catch-up probe on focus
- watermark / indexer-freshness probes should be coordinated through one app-level provider per chain identity and deployed protocol address rather than one timer per hook or component. Multiple subscribers may request different tiers, but the provider should run the fastest active tier and fan out one shared snapshot so Dashboard and OfferBook do not create drifting waves of duplicate RPC reads.
- when the shared watermark sees a cold chain with both global counters at zero, it should stretch to a 30-second cadence even if a hot subscriber is mounted, then wake the active pages within that bounded window after the first offer or loan appears
- hooks that know their data frontier or loading state should register with the shared data-freshness context. Offer stats report the indexer frontier, indexed offer / loan lists report the direct-RPC tail-scan frontier, and wallet-scoped hooks that only know they are loading may report loading-only status.
- browser-side log cursors and worker-side D1 cursors should advance only to a safe block (`safe` block tag, or `latest - 32` fallback) so cached rows cannot be stranded by reorgs
- the worker indexer should treat provider webhooks as freshness accelerators, not as the source of truth. When operators provision a verified chain-event webhook, fresh events may appear within seconds after the chain marks the block safe; when the webhook is absent or a delivery is missed, the per-chain scheduled ingest path must still refresh every active chain on the normal cadence without presenting an error to users.
- when the realtime indexer channel is enabled, the app may maintain a per-chain WebSocket subscription that receives small invalidation signals such as offers changed, loan updated, or new activity. The signal must not carry authoritative domain data; it only prompts the app to re-read the same indexed / on-chain-confirmed slices it already trusts. If the socket is unavailable, disabled, or drops, the app must continue polling and should show `Polling` rather than treating freshness as failed.
- when the indexing service offers a realtime push channel, the app should subscribe to it and refresh the indexed market/history views within seconds of an ingest write, with the ordinary polling cadence always running underneath as the fallback; the push carries only a change signal, never authoritative data, and its absence must leave the app exactly as fresh as polling alone.
- transaction-driven app surfaces should also refresh from newly observed blocks instead of waiting only for the ordinary indexer poll. Offers, loans, positions, claimables, vault balances, sale state, and refinance state should re-read promptly after a new block on the active chain, while static configuration and token metadata should not churn on every block. When a chain provides a configured WebSocket transport, block observation should prefer push delivery and fall back to bounded HTTP polling if the socket is absent or unhealthy. These refreshes must be throttled and paused while the tab is hidden so they improve freshness without overloading RPC or indexer infrastructure.
- frontend caches for app data must include the active `chainId` and relevant account / filter inputs in their keys, so switching chains naturally misses the previous chain's cache and refetches without requiring a manual refresh
- hooks that read the Diamond should use a shared ready-Diamond helper and short-circuit when the active chain has no deployed Diamond, rather than issuing `readContract` or multicall requests against `ZERO_ADDRESS`
- Diamond reads must use an app-chain-pinned public client derived from the app-selected chain, rather than a connection that follows only the wallet’s network. The Diamond address and RPC client must switch together when the app chain changes; cross-chain tools that intentionally accept an explicit chain id should document that exception.
- when the worker indexer returns an empty active-offer or user-loan page but the browser log index has already observed matching on-chain events, the UI should treat the indexer result as stale and fall through to the direct log / chain fallback instead of presenting an empty market or empty dashboard
- manual refresh should remain an acceleration control, not a correctness requirement after chain switches, stale-indexer gaps, or wallet reconnects

Wallet connection requirements:

- mobile wallet connection should open the selected wallet app directly instead of showing only a QR code
- when a phone user taps a wallet in the connect picker, the app should prefer that wallet's mobile deep link
- QR-code pairing should remain available as a fallback for cross-device connection
- the initial-chain prompt must not block first connects on iOS
- users on unsupported chains should still be allowed to connect and then see a clear switch-chain banner
- unsupported-chain connection should not fail silently or prevent the wallet from being recognized
- if no wallet is detected, the app should present that state as a yellow warning rather than a red error
- startup should warn site operators loudly if the WalletConnect project ID is missing from the deployment environment
- a missing WalletConnect project ID should be treated as a production misconfiguration because it can break mobile deep-linking and degrade users into a QR-only flow
- the wallet picker should be powered by ConnectKit on top of wagmi v2 so extension wallets, WalletConnect mobile wallets, and wallet-app deep links appear through one curated picker
- ConnectKit's a major DeFi protocol-account connector / `Continue with a major DeFi protocol` default should be explicitly disabled unless Vaipakam intentionally adopts that branded smart-wallet entry point later

Safe-app embed requirements:

- Vaipakam should be loadable as a Safe app inside the Safe multisig UI
- the app should auto-detect the Safe iframe context and auto-connect through the Safe postMessage handshake without showing a wallet prompt
- when connected in Safe context, the connected wallet should be the Safe itself
- outside a Safe context, the Safe connector should behave as a no-op and the normal browser wallet flow should be unaffected
- Content-Security-Policy headers must explicitly allow Safe's dapp-browser origins as frame ancestors
- the Safe connector should trust only Safe-owned origins for iframe handshake behavior

Governance-configuration visibility:

- loan-screen surfaces should reflect live on-chain governance parameters where those parameters affect the user-facing position
- `/admin` should include a loan-default grace schedule control in the Risk category. Public / non-admin viewers may see the read-only schedule, while admin-wallet viewers can edit the six rows inline and propose the resulting `setGraceBuckets` transaction to Safe.
- the grace-schedule admin UI should display per-slot duration and grace bounds next to inputs, validate before proposal, and show a clear badge when compile-time defaults are in force because no custom schedule is stored
- `/admin` should include a `Periodic Interest Payment` / numeraire configuration category with cards for `periodicInterestEnabled`, the numeraire and the price guard's numeraire feeds (`numeraireSymbol`, its denominator, `ethNumeraireFeed`, `ethPadFeed`, `padNumeraireRateFeed`; read-only, since the numeraire is fixed with the price guard and its feeds change through the guard's delayed changes), `minPrincipalForFinerCadence`, `notificationFee`, KYC thresholds where that surface is active, and `preNotifyDays`. Admin actions should compose Safe transactions; non-admin viewers may inspect the current values.
- the principal-threshold, notification-fee, KYC-threshold, and feed-side cards should display the active numeraire and safe range. There is no numeraire rotation to present: the numeraire is fixed when the price guard is built (#3272).
- `/admin` should include a depth-tiered-LTV risk section with read-only tier cache values, cache ages, peer-address status, reference-asset coverage, and refresh rejection reasons for every connected wallet. Admin viewers may compose Safe transactions for `setTierLtvParams`, `setPeerProtocolAddresses`, and the master `setDepthTieredLtvEnabled` switch, while the permissionless `refreshTierLtvCache` action should remain available to any wallet with clear gas-cost copy.
- the tier-parameter editor must update the floor, ceiling, and haircut for all three tiers atomically, validate no overlap and bounded haircut before proposal, and display whether library defaults are currently driving the cache because no storage override or fresh peer-derived value exists.
- `/admin` should include discounted-liquidation controls in the Risk category: read-only `discountPathEnabled`, effective per-tier liquidation discounts, per-tier safety boxes, and receiver deployment status. Admin viewers may compose Safe transactions for `setDiscountPathEnabled` and the atomic three-tier liquidation-discount setting.
- the discounted-liquidation editor must validate per-tier discount floors / ceilings and `Tier 1 >= Tier 2 >= Tier 3` before proposal, and should show a clear disabled or not-ready state until the audit / deployment runbook prerequisites are satisfied on the selected chain.
- `/admin` should include internal-match liquidation controls in the Risk category: read-only enablement state, per-tier liquidation thresholds, external-liquidation priority window, per-leg matcher incentive, and latest keeper readiness. Admin viewers may compose Safe transactions for the internal-match switch and bounded configuration changes.
- the internal-match editor must validate threshold floors / ceilings, cross-tier ordering, priority-window bounds, and incentive caps before proposal. It should show a default-off state on fresh deployments and a runbook-gated ready state only after keeper deployment and audit prerequisites are met.
- `/admin` should include auto-lifecycle kill switches in the Protocol Console: auto-lend enablement, matcher-driven auto-refinance enablement, and auto-extend enablement. Each card should read the live value, describe the blast radius, and compose the corresponding admin / Safe transaction. Fresh deployments should show all three as disabled until governance deliberately flips them.
- `/admin` should include controls for the runtime standard Health Factor admission floor and the optional rate-model registry. The HF-floor editor should show the bounded range and clarify that it affects only future standard-regime admissions, not open loans, the tiered-regime `1.0` floor, or the liquidation trigger. The rate-model cards should distinguish model registration / disablement on the Diamond from premium retunes on the model's own owner, show the deviation clamp, and label the unset model as identity behavior.
- `/admin` should include hybrid-liquidity controls where deployed: signed-offer and standing-intent feature switches, standing-intent solver permission actions, ERC-4626 aggregator adapter pause/onboarding state, and treasury backstop Role-A / Role-B switches, capacity, collateral allowlists, posted rates, minimum wait, cash buckets, and minimum secondary-oracle coverage. All default-off or emergency levers should describe the blast radius before composing a Safe transaction.
- `/admin` should include the additional emergency levers for global delegated-keeper pause, per-venue swap pause, peer-data-read pause, and aggregator-adapter pause. The UI should explain that the keeper pause freezes delegated keeper activity while preserving owner-direct actions and ordinary permissionless liquidation, that per-venue pause removes a venue from both single-route and split liquidation routing, and that peer-data pause falls back to governance-set risk limits.
- each loan-detail page should include a `Lender Discount` card for the current lender when lender discount data is relevant
- the `Lender Discount` card should show the effective VPFI discount returned by the protocol for the current lender: canonical Base effective tier on Base, or authenticated mirror-cache tier on mirror chains
- the card should not reconstruct discount bps client-side from an open-loan window; it should use the protocol's effective-discount read and may show min-history or mirror-cache freshness state around it
- the frontend should expose a shared hook for reading the protocol fallback-split configuration
- fallback-split data should be available as lender / borrower split values so pages can read it without custom one-off contract calls
- user-facing constants, thresholds, and percentages should flow from live protocol config reads rather than hardcoded locale strings where they can change through governance or redeploy
- `useProtocolConfig` should read both mutable config and compile-time constants exposed by the Diamond, and reusable info components should inject common placeholders such as treasury fee, LIF, fee-discount tier thresholds, max slippage, and min Health Factor into translated tooltip copy
- tier tables, rental-buffer math, tier-LTV defaults and ceilings, cache freshness labels, and validation copy should derive from live config where possible, so governance changes or peer-derived cache refreshes appear on next page load without a frontend redeploy
- discounted-liquidation discount tables, route labels, and liquidation preview copy should derive from live config and deployed receiver metadata rather than hardcoded constants.
- internal-match warning chips, threshold displays, route labels, priority-window copy, and terminal-state labels should derive from live config and indexed loan state rather than hardcoded constants.
- VPFI unit displays should use the token contract's live decimal precision where available, with an 18-decimal fallback during transient read failures
- raw wei-denominated config values such as VPFI tier thresholds should be converted through shared display helpers before reaching cards, tooltips, translated strings, or tier tables
- long-form doc pages (overview, whitepaper, user guide, parameter reference) should be able to embed a governance-tunable value inline in their prose, so each figure is maintained in one place rather than retyped into every sentence and every translation that mentions it
- an embedded value should always resolve to a number for the reader, so a page never displays its own placeholder syntax or an empty gap
- the public marketing surface stays wallet-free and carries no chain client, but its embedded values follow the protocol's published configuration snapshot: a governance change reaches the rendered pages on next load, without a redeploy. The value bundled at build time remains the fallback for every failure path — before the snapshot resolves, and whenever it cannot be accepted — so a page always renders a figure. (An earlier version of this requirement said these pages resolve only bundled values and must not be described as live; that predates the published-configuration read and is superseded by the provenance requirements above.)
- where a surface does have a chain client, the same embedded value should prefer the live protocol read and fall back to the bundled value, and a reader should be able to tell which one they are looking at
- a reader should be able to tell an embedded value from surrounding prose, and confirm on hover where the figure came from
- an embedded value whose name is not recognised should render visibly as inline code rather than silently disappearing, so an authoring typo is obvious on the page instead of producing a confidently wrong number
- a doc page that needs to DESCRIBE the embedding syntax itself should be able to show it literally inside a fenced code block without it being substituted
- an embedded value should be formatted for the language of the DOCUMENT it appears in, which is not always the language of the URL — grouping and decimal separators follow the prose around the value, since English grouping on a page whose language reads a comma as a decimal point misstates the figure by orders of magnitude
- pages that always present English content, whatever locale prefix the reader arrived through, should format their embedded values as English, so a figure never uses another language's conventions or digits inside an English sentence
- a page that falls back to English because a translation is missing should likewise format its embedded values as English
- the documentation search index should hold the same rendered figures the reader sees, formatted for the same document, so searching for a value visible on a page finds that page
- the machine-readable copies of the docs that the site publishes for automated consumers should carry resolved values formatted for the document's language and never expose the embedding syntax. They carry the published configuration read when they were produced (owner decision 2026-08-22, superseding the shipped-values rule), so they state the same figures as the rendered pages rather than drifting from them after a retune. The crawler index names the chain and the moment the snapshot was stamped, so a consumer can judge the age instead of assuming currency; a consumer needing figures newer than the publication is pointed to the live configuration endpoint named there. If no snapshot can be read, publication fails rather than quietly emitting shipped values — and where an operator overrides that deliberately, the artefacts say on their face that they carry build-time defaults

Foundational frontend migration requirements:

- the frontend should use wagmi v2 and viem end to end for wallet connection, reads, writes, multicalls, and JSON-RPC control
- ethers.js compatibility shims and the ethers dependency should not remain in the production frontend once the migration is complete
- the wagmi / viem foundation should preserve existing user flows while enabling first-class mobile wallet deep-linking
- contract-read surfaces should use wagmi / viem multicall batching where practical
- log-indexer and direct JSON-RPC paths should use viem-compatible request shapes so public RPCs do not reject legacy ethers-shaped calls
- the migration should leave a clear path for future gasless transactions, smart-account flows, and session-key flows

### 3. User Roles

The UI/UX should support:

- lenders
- borrowers
- NFT owners/lenders
- NFT renters/borrowers
- third-party repayers where supported
- current holders of Vaipakam lender NFTs
- current holders of Vaipakam borrower NFTs

Role-based visibility should follow current Vaipakam NFT ownership where relevant.

- claim actions must be available only to the current owner of the corresponding Vaipakam NFT
- pages and workflow sections may also be visible to the current Vaipakam NFT holder when that NFT represents the active protocol role
- the frontend should not assume only the original borrower or lender wallet is the relevant actor after loan creation
- if a Vaipakam NFT has been transferred, the UI should resolve permissions and visible actions from the NFT role holder

## UX Principles

The Vaipakam interface should be:

- clear before being clever
- trustworthy and transparent
- explicit about risks and irreversible actions
- friendly to both new and advanced users
- optimized for high-signal transaction review before confirmation
- inspired by the intuitiveness of modern DEX and DeFi products while staying easier to understand for non-expert users

## Theme Requirements

The frontend should support:

- a system-default theme that follows the user's OS light / dark preference until the user explicitly chooses a theme
- a selectable light theme
- a selectable dark theme
- consistent usability, contrast, and readability in both themes
- persistent theme preference across sessions where possible
- theme preference should sync across Vaipakam subdomains through a parent-domain functionality cookie, falling back to the user's OS preference until they choose explicitly
- language preference should sync across Vaipakam subdomains through a parent-domain functionality cookie, with that cookie treated as the cross-domain source of truth over origin-scoped localStorage when the two disagree
- first-visit language detection should write the shared language cookie during initialization so the connected app and marketing site start from the same locale
- Selecting a language updates the visible page when its translation becomes available, without requiring a second selection or reload.
- all states and components designed intentionally for both themes, not just color-inverted afterthoughts
- public Analytics, VPFI education, and NFT Verifier pages may use the shared page-level ambient glow used by the app shell, but cards should remain flat unless a page-specific sparse analytics layout benefits from a subtle card gradient

## Responsive Strategy

The frontend should follow a mobile-first design approach while remaining desktop-friendly.

This means:

- key website and app flows must be designed for smaller screens first
- navigation, cards, tables, forms, and transaction review panels must remain usable on mobile devices
- desktop layouts should expand information density without making the UI feel like a different product
- all critical actions should be accessible on both touch devices and desktop browsers

## App Navigation And Layout

Chrome-level layout behavior:

- the left-side app panel toggle should collapse or expand immediately on the first click
- the app shell should not show a horizontal scrollbar when content fits the viewport
- the in-app top bar should remain sticky during page scroll; horizontal overflow guards on ancestors must not accidentally create a scroll container that breaks sticky positioning
- the sidebar header and app top bar should maintain matching height so the shell divider line stays aligned in expanded, collapsed, and hover-expanded states
- fixed or floating layout affordances must not create accidental horizontal overflow
- status severity should match user impact; for example, `No wallet detected` should be a warning rather than a blocking error
- public navigation should remain wallet-free and focused on informational routes, footer links, cookie settings, and core public CTAs; connected-app navigation should keep wallet, network, issue-reporting / support-details, and core app route controls reachable on mobile and desktop
- public-read connected-app shells such as Analytics, NFT Verifier, and Protocol Console should keep their top bar focused on in-app navigation. They should not mirror the marketing site's `Learn` dropdown; a single `Docs` link back to the public overview / whitepaper index is sufficient.
- same-origin connected-app CTAs should navigate in the current tab, while marketing-to-app cross-origin CTAs may open a new tab where that is the clearer user expectation
- layout fixes should preserve the existing design language in both light and dark themes
- the settings popover should group global preferences such as Basic / Advanced mode, language, and theme in one predictable place

## Vault Protection Experience

The vault is also a depository for tokens and NFTs. Its free amount comes from
the protocol after all encumbrances, queued payouts included. Protected mode
discloses its two-to-five-day delay before a withdrawal, and results state
whether funds were paid, queued, or refused. Settlements may stay held without
blocking the counterparty. The protection page shows queues and request codes,
signers, destinations, pending changes, locks, and replacement authority;
unread or partial data is unknown, never empty or off. Terms acceptance does
not obstruct withdrawals or protective actions. The complete rules and current
app limitations are in [Vault Operations](VaultOperations.md).

## Interaction Modes

The frontend should support both basic and advanced UX options through a single mode setting in shared UI context.

- **Basic UX Mode:** Cleaner, more guided, less intimidating, with clearer explanations, fewer visible controls, and safer defaults for new users.
- **Advanced UX Mode:** Higher information density, richer controls, more detailed metrics, and faster workflows for experienced DEX and DeFi users.

Both modes should:

- use the same underlying protocol rules
- clearly show important risks and confirmations
- let users move between guided and advanced views without losing context
- avoid hiding critical obligations such as collateral rules, liquidation rules, and claim rights

Implementation direction:

- use one mode value in frontend context so mode behavior is consistent across the connected app
- prefer toggle plus conditional rendering inside existing pages instead of maintaining separate duplicate page trees
- basic mode should keep create-offer, accept-offer, and repayment flows guided and streamlined
- advanced mode may expose denser controls, diagnostics, and protocol configuration details
- advanced-only inputs should stay hidden behind a clear `Advanced` disclosure when the user is in basic mode
- the primary `Basic / Advanced` mode switch may be placed at the top level of the connected app so users can change modes globally without hunting for inline per-page controls
- page-level inline mode toggles are not required; once the user changes the global mode, each page should react through conditional rendering
- when the `Advanced` section is expanded or enabled, advanced-only destinations such as `NFT Verifier` and `Keepers` may be shown in the left navigation
- when the `Advanced` section is collapsed or disabled, advanced-only destinations such as `NFT Verifier` and `Keepers` should be hidden from the left navigation
- the navigation should make it feel like advanced tools are an optional deeper layer of the app, not the default primary mode control
- card-level info popovers and `Learn more` links should route users to the matching Basic or Advanced guide based on the active mode, preserving role-specific anchors when the card has separate lender / borrower explanations

Advanced-only or advanced-disclosure fields may include:

- liquidity type
- keeper access / third-party execution preferences
- asset-type selectors where the flow supports multiple asset classes
- partial repayment actions
- add-collateral actions
- keeper whitelist / keeper-management configuration

## Key UX Requirements

The website/app should clearly communicate:

- collateral asset type and amount
- asset liquidity status
- current LTV and Health Factor for loan-detail and other relevant position-detail views, wherever those metrics are meaningful for the active asset type
- repayment obligations
- claim rights after repayment or default
- keeper / third-party execution rules
- liquidation conditions
- borrower NFT and lender NFT ownership implications
- the role-relevant Vaipakam NFT ID in dashboard and position views; show the lender NFT ID to lender-side users and the borrower NFT ID to borrower-side users. These Vaipakam NFT identifiers should be clickable and route to a Vaipakam NFT details / verifier view because they control position ownership and claim rights
- the NFT verifier requires no wallet, signature, or approval, and permanently
  warns against a verifier asking for any of them. It shows the full official
  contract address for the network, explains that names and images can be
  copied, and links every verdict to the same token on the independent chain
  explorer. Help lists the official addresses by supported network.
- the Vaipakam NFT verifier must distinguish between a valid live NFT, a retired receipt NFT, and a token ID that was never minted on the current chain
- a valid NFT should continue to show a normal verified success state with owner and on-chain metadata
- a retired NFT should be shown as a warning state rather than a hard error, because the position NFT was previously valid but is no longer claim-capable after the underlying loan terminated
- when historical indexed data is available for a retired NFT, the verifier should additionally show the related loan ID, whether that NFT represented the lender or borrower side, the final loan status, principal, collateral, interest rate, and duration
- for a live NFT whose underlying ERC-20 (lending) loan is still Active and would settle in-kind on default, the verifier should disclose that settlement caveat: a labelled `Settlement on default` line distinguishing the liquid (collateral is swapped to the lending asset) from the in-kind (collateral transferred as-is) case, and a prominent warning that the position pays the raw collateral asset rather than the lending asset, regardless of market value, so a prospective NFT buyer sees the downside before acquiring the position. The in-kind determination is collateral-driven — the time-default fallback is chosen from the collateral's liquidity, so it fires for NFT collateral or an illiquid / no-oracle ERC-20 collateral, NOT for a liquid collateral whose only illiquid leg is the principal. For an ERC-20 collateral the verdict should reflect the collateral's LIVE on-chain liquidity (the same active-network check the default path routes on), not the loan's init-time liquidity snapshot, which can go stale before default; fall back to the snapshot only when the live read is unavailable. The disclosure is shown only for lending loans (NFT-principal rentals use a different default model) and only while the loan can still default (Active) — it is hidden once the loan is terminal even if the position NFT is still live until claim
- when the current owner of a live Vaipakam position NFT is sanctions-flagged on a chain with sanctions screening, the verifier should show a frozen-position warning: the owner cannot transfer the position or claim proceeds while flagged, and a prospective buyer should not treat the NFT as freely tradable until the flag clears. A sanctions flag on a stale original loan party should not be shown as freezing a position now held by a clean current owner.
- when the token ID was never minted on the selected chain, the verifier should show a clear chain-specific error explaining that the token does not exist on that chain and the user may need to switch to the chain where the position was originally opened
- the three-way verdict above rests on the protocol's record of the highest position-NFT id it has ever allocated: an absent id at or below it was retired, and one above it was never minted on that chain. The existence read and that record are taken at the same moment, so a token minted in between is never reported retired. On a deployment that predates the record, verifier surfaces state the two-way verdict instead — live, or "doesn't currently exist: either retired by the protocol or never minted, the network doesn't record which" — rather than guessing, and when the record cannot be read they say so in the same two-way form. "Retired by the protocol" is deliberately generic: a position token stops existing for more than one reason, and without a history lookup the verifier must not claim to know which; a fuller history lookup may name the retirement reason
- active theme and view-mode controls when relevant
- ENS and Basenames should be resolved for wallet-address display in Activity, Loan Details, Offer Book, and header/profile surfaces; unresolved names should silently fall back to shortened addresses
- allowance-management copy should stand on Vaipakam's own revoke flow and avoid unnecessary competitor references in page subtitles or helper text
- liquid active loan details should show the collateral-asset liquidation price at which HF reaches `1.0`, both as an absolute price and as a percent move from the current oracle price
- liquidation-price views should be hidden for illiquid loans where no oracle-priced liquidation threshold exists
- borrowers should be able to subscribe to loan-specific HF alerts with a chosen threshold such as `1.20`
- HF alert channels should include Telegram and Push Protocol where available; Push sending may be staged behind production channel setup without changing the client workflow
- Profile should include an Approvals section where users can inspect and revoke ERC-20, ERC-721, and ERC-1155 allowances granted to the Vaipakam Diamond
- allowance inspection must be honest about read failures: when an allowance read fails for one or more tokens, the surface must say so (with a count and a retry action) rather than silently omitting the rows — an absent row must never be readable as "no allowance granted"
- diagnostics classification of a failed action must recognise a wallet rejection even when the wallet's rejection is wrapped inside a library or transport error, so a user-declined signature is recorded as a wallet event and never misfiled as a contract revert
- where a chain has a WebSocket RPC endpoint configured, the app may prefer it for reads and must silently fall back to ordinary HTTP if the socket cannot connect or drops; chains without one behave exactly as before
- the app must not stream chain-RPC polling: block-driven live refresh runs only over push (WebSocket) transports, and on HTTP-only deploys freshness rides the ordinary periodic refresh, the instant refresh after the user's own actions, and the indexer push channel. A hidden tab holds no chain subscription and drives no refreshes; a visible session with no interaction for a couple of minutes stretches its periodic refreshes several-fold and snaps back on the next interaction. Values that cannot change within a session (deploy-static addresses) are read at most once per session per network
- ENS reverse-name display must resolve against explicitly configured Ethereum endpoints (operator-overridable, with a public fallback behind the primary), never a chain library's implicit default endpoint; each address's name is resolved at most once per session, a failed lookup is not retried in a loop, and a failed or absent lookup always falls back to the shortened hex form
- whether the user is in a basic or advanced experience mode
- asset identity in a user-friendly format: the default visible label should be the asset symbol, while the full contract address should appear only in a hover / focus tooltip or explicit details view
- asset identity on pickers and token selectors: the UI may additionally show a shortened contract address inline next to the symbol/name when that helps users distinguish similarly named assets or verify they selected the intended token; full raw addresses should still be reserved for hover / focus, copy actions, or explicit details views rather than rendered prominently as the primary asset label
- on test networks, asset pickers must list the faucet's test tokens as first-class choices (clearly badged as test tokens, never mistakable for real assets) so a user who just minted from the faucet page never has to paste a contract address back by hand; mainnet pickers are unaffected
- dropdown controls should present options as designed menu rows (supporting a secondary line and badges, marking the current choice, themed for light and dark) rather than the browser's stock option list, while preserving native-equivalent keyboard interaction (arrow navigation, typeahead, Enter/Space select, Escape close) and standard combobox/listbox semantics for assistive technology
- whenever a user directly enters a contract address or selects an asset from a picker/list in a flow where the website/app actually needs to know the asset type, the system should automatically determine that contract's type and treat it as either `ERC20`, `ERC721`, or `ERC1155` without requiring the user to manually classify it first
- interest-rate formatting in user-facing screens should be shown as percentages (`%`) rather than raw basis points (`BPS`) everywhere a rate renders as visible text — including advanced-mode detail lines (owner decision 2026-07-22, superseding the earlier advanced-view carve-out); an integer basis-point rate divides into at most two decimal places, so the percent form is exact. Raw basis points may still appear in hover / focus tooltips on trader-oriented surfaces (e.g. the Rate Desk's exact-value tooltips) and in explanatory "rates are stored in basis points" notes, but never as the primary visible value
- lending amounts, collateral amounts, repayment amounts, and claimable amounts should be shown in human-readable token units using the token decimals and sensible rounding, not as full raw on-chain integer values
- offer, loan, and dashboard tables should use a shared principal display model where the asset and amount are readable in one cell; ERC-721 and ERC-1155 rows should include token IDs and an explorer link for NFT inspection
- on the Loan Details page and related position-detail views, LTV and Health Factor should be shown clearly when the loan uses liquid collateral and those metrics are applicable; the UI should avoid showing misleading placeholder HF/LTV values for asset types where protocol valuation does not apply in the same way
- when a user is creating or accepting an offer, the UI must show one combined pre-confirmation Risk Disclosures and Terms consent area covering both abnormal-market fallback for liquid assets and the illiquid full-collateral-in-kind path when applicable
- liquidity status should be determined only from the current active network's oracle and usable DEX liquidity conditions; the website/app should not rely on Ethereum mainnet liquidity as a substitute for the current network and should not frame asset handling around a required mainnet fallback
- the compact disclosure must clearly explain that for liquid assets, abnormal conditions can disable normal liquidation: if liquidation cannot execute safely, the lender may receive collateral in-kind instead of the lending asset
- wherever the UI displays the liquidation slippage threshold, it should read the active configured value rather than hard-coding `6%`
- if governance changes the max liquidation slippage within its approved range, risk disclosures and liquidation preview copy should update to the new configured value
- the same disclosure must also clearly explain that for a loan with an illiquid lending asset or illiquid collateral asset, default can result in the lender taking the full collateral in-kind rather than receiving a DEX-liquidated or price-converted recovery
- the offer-creation and offer-acceptance flows should explicitly advise users to use only collateral assets they personally trust to hold value during stressed market conditions, because fallback settlement can leave the lender holding collateral worth materially less than the principal amount
- the offer-creation and offer-acceptance flows must use one single mandatory combined Risk Disclosures and Terms acknowledgement, not two separate warnings or two separate consents; that one acknowledgement must cover abnormal-market fallback terms, illiquid full-collateral-in-kind terms, and the Terms agreement together
- if the user does not give that combined consent, the create-offer or accept-offer transaction must not proceed
- the combined consent must be captured and stored for the relevant offer and resulting loan, and it is acceptable for the resulting loan to store only the combined accepted-by-both-parties consent state because the consent is mandatory for both lender and borrower

Offer and acceptance risk warnings:

- the create-offer flow and accept-offer flow must use a single combined risk-review block rather than separate abnormal-market and illiquid warning blocks
- implementation note for the `Offer Book` accept-review modal: the page may additionally show one extra informational illiquid-leg warning above the combined warning-and-consent block when the selected offer contains an illiquid lending asset or collateral asset, so long as that extra warning does not introduce a second consent or a second required acknowledgement
- the combined warning copy should be short and sharp. It should state in substance that if liquidation cannot execute safely, the lender may receive collateral in-kind instead of the lending asset; if oracle pricing is unavailable or either loan asset is illiquid, the lender may receive all collateral regardless of market value; recovery may be materially less than the asset lent; and proceeding records a binding agreement for the life of the position
- the same risk-review area should require one combined mandatory checkbox / consent action tied to that single message, using the label: `I understand and agree to the Risk Disclosures and Vaipakam Terms.`
- the Vaipakam Terms text in that checkbox should be an inline link to the Terms route. On a surface that carries no in-app Terms route, the link targets the marketing site's public Terms page instead, and the Risk Disclosures phrase links to the surface's in-app risk-disclosures section. Both open without destroying the in-flight flow. An in-app Terms route remains acceptable where one exists; what is mandatory is that both phrases are live links to the controlling texts.
- the risk-review area should link to the Advanced User Guide explanation rather than embedding the full liquidation branch mechanics in the consent text
- until localized legal translations are approved, non-English locales may fall back to the English disclosure and checkbox label while preserving the active-locale shell around it
- on the create-offer page, these warnings only need to appear clearly on the page before submission; they are not required to be repeated in a separate final-confirmation state
- on the accept-offer flow, these warnings should still appear in the transaction review or confirmation state before the acceptance transaction is submitted
- on the create-offer page, the loan-duration input must be restricted to a minimum of `1` day and the **live configured protocol maximum** read from protocol configuration — `365` days at launch by default, with governance headroom up to approximately `4385` days — rather than a hardcoded `365`
- if the user enters a duration outside that supported range, the page should flag it inline with a validation message derived from the live configured maximum (e.g., `Enter "Duration between 1 and 365"` while the launch default maximum of `365` is active), not a hardcoded upper bound

Offer book requirements:

- the offer book should not attempt to render the full global offer set in one unbounded list
- the offer book should use pagination or cursor-based loading instead of trying to render the full market in one unbounded list
- in the combined two-sided market view, the page should support showing up to `50` lender offers and up to `50` borrower offers for the active filter set
- in the lender-only tab, the page should support showing up to `100` lender offers for the active filter set
- in the borrower-only tab, the page should support showing up to `100` borrower offers for the active filter set
- the offer book should also show the connected user's currently active offers in a dedicated section above the filters card so users can quickly review and jump to their own open market positions before browsing the wider book
- the default offer-book layout should make the market anchor readable without hiding normal rate ordering
- the market anchor should be the rate of the freshest recently accepted offer that matches the active filter context, using a rolling recent-match window rather than a single global last-accepted offer
- lender offers should sort by rate descending, with newest-id tie-breaks, so the highest lender rates are easiest to scan first
- borrower offers should sort by rate ascending, with newest-id tie-breaks, so the lowest borrower rates are easiest to scan first
- the Rate column should show a signed delta from the market anchor, e.g. `(+X%)` above market and `(-X%)` below market, with a tooltip explaining the anchor and direction
- if no prior match exists for the active market / filter context, the UI should show a clear fallback state such as `No prior matched rate yet`
- pagination should preserve the chosen market-side ordering instead of trying to load the full market into the browser at once
- filtering and sorting should be applied in a way that keeps the visible market window relevant to the current lending asset, collateral asset, duration, liquidity, and other active filters
- offer-book filter controls should share a pill-style visual language with chain pickers where appropriate, including discrete per-side limits such as `10`, `20`, `50`, and `100`
- the connected user's active-offers section should default to most-recent-first by offer ID
- tab header counts must be based on verified visible offer data, not stale raw log-index IDs
- if reliable counts cannot be produced for a tab, the UI should omit the count rather than displaying a misleading value such as `Open (2)` when one active offer is visible
- single-side lender and borrower tabs should support real pagination with `Previous`, `Page X of Y`, and `Next`
- pagination should reset on tab changes, filter changes, per-side limit changes, and open/closed status changes
- the combined both-sides view may keep a top-N layout without competing per-column paginators
- users should be able to toggle keeper access on their own open offer before acceptance, without cancelling and re-posting the offer

Dashboard offer-management requirements:

- the dashboard should include a `Your Offers` card with `Active`, `Filled`, `Cancelled`, and `All` chip filters
- active offer rows should include a `Cancel` action wired to the protocol's offer-cancel function, disabling the control while the transaction is pending
- active offer rows should show the offer's fill mode, good-till-time expiry, and any cancel cooldown in user-readable form
- cancel controls should explain when an offer is temporarily not cancellable, including a countdown when the cooldown end time is known
- expired good-till-time offers should be presented as no longer acceptable, with a clear cleanup state when the user or keeper can remove them from the active book
- users should be able to edit their own unaccepted open offers without cancelling and reposting when protocol rules allow it; the review state should summarize changed terms, additional vault pull requirements, refunds, and any already-filled amount that cannot be reduced
- direct-accept review should use the protocol acceptance preview as its source of truth for effective principal, rate, collateral, Loan Initiation Fee estimate, residual collateral refund, and typed blockers
- state-changing offer review dialogs should use a shared risk-and-consent shape and show the estimated network fee consistently above the submit action
- interest-rate and fee displays should show user-friendly percentages, with basis-point details available as supporting context rather than as the primary visible value
- filled offer rows should show the resulting `Loan #X` link when the accepted-offer event maps the offer to a loan
- cancelled offer rows should reconstruct terms from the richest available source: first a detailed on-chain cancel event, then a browser-local snapshot captured while the offer was active, then an identity-only fallback with clear unavailable fields
- cancelled-offer reconstruction helpers should stay out of the user-facing Activity feed and Loan Details timeline when they duplicate a single cancel action rather than representing a separate user-visible lifecycle event

Activity and dashboard history requirements:

- the in-app `Activity` page and the `Your Loans` card on the user dashboard should not dump the user's full history in one long unbounded list
- those surfaces should default to showing the most recent `15` entries at a time with explicit `Prev` / `Next` pagination controls and a status line such as `Showing A-B of N`
- when the user changes the `Activity` filter, the page should reset back to the first page of results rather than leaving the user on a stale later page
- dashboard and activity pagination should prioritize responsiveness by loading and rendering only the currently visible window where practical
- the dashboard `Your Loans` experience should use batched on-chain reads or multicall patterns rather than row-by-row chain-wide scans so that user history remains fast even on networks with a large total loan count
- the dashboard `Your Loans` card should provide Role and Status filters, a per-page picker, and sortable columns for core loan fields; the default sort should put the most recent loan IDs first
- loan IDs in the dashboard `Your Loans` table should be direct links to Loan Details, in addition to any explicit `View` button in the action column
- LTV and HF sorts should operate over the filtered result set, not only the currently visible page, while keeping illiquid or unavailable values from surfacing as misleading best results

Repayment UX requirements:

- repayment must be shown as callable by any wallet when the loan is active and repayment is allowed by protocol rules
- the UI must clearly distinguish who is paying from who owns the claim rights after repayment
- when the connected wallet is not the borrower, the repayment screen must show a prominent warning before confirmation
- the warning text should read: `Repaying this loan does not grant collateral rights. Collateral is claimable only by the current holder of borrower NFT #{id}.`
- the borrower NFT identifier shown in the warning should be the live borrower-side Vaipakam NFT for that loan
- the repayment confirmation flow should repeat the collateral-claim rule in the transaction review state, not only in page-level helper text

Keeper UX requirements:

- keeper configuration must be treated as an advanced setting
- keeper opt-in, keeper whitelisting, and any role-manager delegation UI should appear only in advanced mode or inside advanced settings; this does not require a separate inline mode toggle inside each page if the app already provides a global top-level mode switch
- basic mode should not surface the full keeper-management experience as part of the default everyday borrower or lender workflow, but loan-detail pages may show a compact per-side keeper status row with a one-click enable / disable control and a link to the full keeper manager
- wherever keepers are configured, the UI must clearly state that keepers are delegated role-managers only and cannot claim assets; claims remain available only to the current owner of the relevant Vaipakam NFT
- wherever the create-offer or accept-offer flow lets a user enable keeper / third-party execution for that position, the UI must also clearly state that this position-level flag is not sufficient by itself: the relevant user must separately enable keeper access in the advanced keeper settings at the user/profile level, otherwise approved keepers still cannot execute that user's role-entitled actions
- the UI should make it clear that keeper enablement is two-layered: a position may allow keeper execution, but a keeper can act for a given lender-side or borrower-side role only if that side's user-level keeper opt-in and whitelist are also active in advanced settings
- after loan initiation, the website/app should still allow each user to enable or disable keeper access later at the individual loan level from advanced settings for that user's own side of existing loans, even if keeper access was not enabled during offer creation or offer acceptance
- per-offer keeper toggles should live on the active offer detail for its current token holder or authorized manager, explaining that user-level keeper opt-in and whitelist gates must also be active
- per-loan keeper toggles should live on Loan Details for each current Vaipakam NFT holder's own side of the loan, using the loan-level setter and showing an empty-state link to Keeper Settings when no keeper addresses are whitelisted
- offer-list rows should not carry a separate `Manage keepers` shortcut once the detail page exposes the per-offer controls; list rows should direct users into the relevant offer detail when position-specific management is needed
- keeper surfaces should warn when the global master switch is off, because per-offer or per-loan toggles alone do not authorize execution
- future keeper settings should allow users to choose which operation classes each keeper may perform, with scopes at the global user level, per keeper address, per offer, and per loan
- auto-extend should appear as its own keeper action class once supported. Granting an `all actions` style permission should clearly include extension only after the protocol's action mask includes that bit.
- auto-extension retains its narrow keeper permission and bounds. Lender sale instructions fix price and time and can be executed by anyone; listing belongs to the holder alone. Borrower direct early close, obligation handover, and offset initiation belong to the current holder or authorized replacement manager; keeper flags do not authorize them, and offset completion has no separate recovery action

Strategic-flow transfer-lock UX requirements:

- when a user starts a borrower preclose flow, the UI must clearly notify them before confirmation that the borrower-side Vaipakam NFT will be locked for transfer until that preclose flow is completed, cancelled, or otherwise unwound by the protocol
- when a user starts a lender early-withdrawal flow, the UI must clearly notify them before confirmation that the lender-side Vaipakam NFT will be locked for transfer until that early-withdrawal flow is completed, cancelled, or otherwise unwound by the protocol
- these transfer-lock warnings should appear in the relevant transaction review / confirmation state, not only as passive helper text elsewhere on the page
- the notice should explain in plain language that while the strategic flow is still in progress, the affected Vaipakam NFT cannot be transferred to another wallet and its ownership-driven actions remain constrained by that in-progress flow
- refinance is different: every refinance completes inside the accept or match of its refinance-tagged offer (#3042), so replacement-loan creation and old-loan payoff happen in one transaction and there is no later settlement step to lock for. The refinance screen should say that the new loan's principal, less its initiation fee, pays the old lender directly, that the wallet pays only the rest of the payoff (the old loan's interest and any late fee, plus the new loan's initiation fee), and that the request-specific single-use permit covers at most that remainder before expiry. It asks for no permit when the wallet share is zero; there is no standing payoff allowance to the protocol. The UI should not warn about a refinance-specific borrower-NFT transfer lock unless a later protocol version introduces one.
- before signature, lender early withdrawal, borrower preclose, and borrower refinance screens should also show the interest implication of the chosen path in plain language, including the selling lender's accrued interest becoming a claim on the loan (paid from later interest, after the buyer's principal on a default), full-term interest, accrued-to-date interest, and rate-shortfall obligations where applicable
- the Direct-preclose interest-implication copy should reflect the affected ERC-20 loan's actual interest mode rather than always assuming full-term: a full-term loan owes interest as if it ran to maturity, but a pro-rata loan owes only interest accrued to date, so the Direct-preclose warning should not overstate the cost of exiting a pro-rata ERC-20 loan. This mode-awareness applies only to ERC-20 principal; NFT-rental preclose always settles the full rental and must keep the full-term-style copy
- refinance review follows the original loan's agreed interest mode: full-term
  interest for a full-term loan, accrued interest for a pro-rata loan, net of
  interest already settled and with the applicable treasury fee disclosed.
  The exiting lender receives that payoff with no rate-shortfall top-up.
  This is the mode-aware refinance policy ratified in #1003, also stated in
  the platform spec's Original Lender Protection Rule for Refinance.
- the full-term-vs-pro-rata interest mode should also be visible at a glance, not only inside the pre-signature warnings: Offer Book rows/cards should carry a small interest-mode chip next to the rate, Loan Details should show the mode in the loan terms for the life of the loan and in the Repay-in-Full confirmation copy, and both swap-to-repay surfaces (the atomic panel and the best-price intent panel) should disclose it because a full close honours the loan's mode. The indicator applies only to ERC-20 principal offers/loans, where the distinction is meaningful, and should be omitted otherwise

## Public Analytics Dashboard

The public website links to the connected app's public Analytics page. It
loads without a wallet and reports one selected network at a time. The
October 28 owner-directed guide update supersedes the retired dashboard's
all-chain totals, TVL and volume charts, per-chain comparison table, and
export requirements; these must not be advertised as current capabilities.

- The selected network is visible. Changing it refreshes every section for
  that network and never mixes readings from different deployments.
- Loan and offer counts, the recycling transparency account, and loop
  closure come from the public indexer. VPFI token and fee figures come
  directly from the protocol contract. Each section names its source, block,
  age, and relevant contract or explorer link. The indexer's database is
  disclosed; the page must not claim that no database supports its figures.
- Loan totals reconcile to their visible categories and stated remainder.
  Fallback-pending loans remain active, and unclassified assets stay in the
  total without entering a typed subtotal. On-chain offers are distinguished
  from signed offers that have not been written to the chain.
- On the issuing chain the token section shows the VPFI address, supply,
  cap, remaining mintable amount, and authorized minter. On a bridge chain
  it shows local supply and explains that the cap and minter belong to the
  issuing chain. An unconfigured token is stated as such.
- Fee figures cover recording-to-date, the last day, and the last week in
  the protocol's reference currency. Nearby limitations explain unvalueable
  fees counted at zero, bounded recent-record windows, and reference-currency
  changes. These are recorded fee values, never a token price or return claim.
- The treasury is named and linked. A held balance is shown only when the
  protocol contract itself keeps the fees, with its exclusions stated;
  an external treasury address does not imply a measured balance.
- Direct token and fee readings share one block. A failed component stays
  unread without hiding successful components. Missing, invalid, stale,
  genuinely zero, and not-yet-indexed readings have distinct explanations;
  an unread value is never rendered as zero or included in a derived total.
- The recycling account and loop-closure display retain the funding,
  custody, source, and unknown-value rules in the
  [tokenomics specification](TokenomicsTechSpec.md#9-treasury-recycling-rule).
- The page uses the product's theme, language, and interface-density choices,
  remains accessible on phones and large screens, and carries descriptive
  search and sharing metadata. Analytics is indexable; wallet-specific
  records remain outside the public aggregate dashboard.
- Basic and Advanced guides in every published language describe this same
  page and its two sources. Stable section links identify the same chapter
  in every edition; an absent translation is disclosed rather than replaced
  by claims about an older dashboard.

### Shared data freshness and ownership

These requirements apply to Analytics and the connected app's other indexed
read surfaces. They do not make indexed state authoritative for signing.

- Market, history, and loan analytics prefer the indexer in normal operation
  and identify their source and freshness. Direct chain reads remain the outage fallback where available;
  a total that cannot be reconstructed is unknown, never a partial total
  described as complete. Historical series retain the event and block context
  needed to substantiate them.
- Offer, loan, claim, and activity projections from a scan share one atomic
  indexed frontier for each network and deployment. Only configured active
  deployments are included. A missing provider credential for an active
  chain is an operator configuration error, not an empty chain.
- Sync distance is measured against that chain's safe head. Pagination
  continues through ordinary active sets; a defensive bound is disclosed
  rather than silently truncating the list. User views scale with that
  user's records rather than requiring a scan of every global position.
- A list known to be behind says it may be delayed instead of declaring
  nothing available. Unknown freshness is kept unknown. Offer Book totals,
  tab badges, and filtered counts describe the same rows the visitor sees.
- New global offers appear within seconds through the existing live-update
  path without changing the book's fixed sort. Asset-pair filters require
  both lending and collateral assets, start from that network's defaults,
  and use the protocol's pair-specific active-offer reading when selected.
  Hide my offers defaults on and survives navigation and reloads.
- Your Offers prefers indexed creator and current-holder records, so a
  transferred offer can still be inspected or managed where permitted.
  Its pagination resets when the status filter changes. Your Loans and
  Claim Center prefer current-holder records and fall back to live holder
  enumeration, then browser history, when indexed discovery is unavailable.
- Current position-token ownership, including transfers, controls whose
  loans and claims appear. Origination parties alone do not determine
  ownership. Indexed candidates may widen claim discovery but never narrow
  what a live current-holder enumeration would find.
- Claim amounts, ownership, periodic-settlement previews, and every term
  signed against are read live before signing. A failed per-loan check is
  unavailable, not proof of no funds. Periodic-interest and ownership history
  remain part of the same discoverable activity record.
- Own confirmed transactions refresh relevant records immediately across
  tabs. Realtime signals are invalidation hints; while healthy they permit
  slower safety polling, and on failure ordinary polling resumes. A lost
  signal cannot leave a money-action gate using an unchecked old answer.
- Browser caches and shared snapshots are bounded and deployment-scoped.
  They may improve loading, but cannot authorize a transfer, settle a claim,
  or replace a fresh protocol decision. The shared-data recovery path keeps
  direct reads usable when the indexer is unreachable.
- Large token totals retain exact precision and cannot overflow into false
  figures. A short-lived shared snapshot may last approximately thirty
  seconds while retaining its stated age. The app footer offers one link
  to verify the active deployment on its explorer.
- A static or independently hosted recovery surface should retain critical
  direct chain reads when the central API is unavailable, with provider
  failover and a user-supplied endpoint where permitted by the deployment's
  credential policy. Read caches remain accelerators, never money authority.
- Aggregates expose no PII, KYC records, or wallet profiles as a dashboard
  dimension. Nearby source explanations describe the data actually used;
  a blanket claim that no user data is collected anywhere is inappropriate.
  Sanctions and price-source behavior follow the platform and app specs.
- With a sanctions source configured, offer creation screens the connected
  wallet and offer acceptance screens both wallet and creator before signing.
  Warnings identify the external list provider for disputes rather than
  implying that Vaipakam owns the list. An unconfigured source produces no
  sanctions banner. Price-safety copy follows the Chainlink-led secondary
  quorum and offers no separate pull-oracle update transaction.

Dashboard implementation guidance is preserved in the
[implementation notes](../procedures/FunctionalSpecImplementationNotes.md#dashboard-coding-and-build-guidance).

## Troubleshooting And Observability

For troubleshooting issues encountered by users while using the website, the frontend should include a proper mechanism to capture what the user went through, what failed, and where it failed.

The website/app should support:

- structured logging of major user journey events across the connected app
- capture of the page, flow, action, and UI area where an error occurred
- capture of wallet errors, contract-call errors, transaction-revert errors, RPC/network errors, and frontend validation errors
- correlation of related events so support and engineering can reconstruct the user journey leading up to the issue
- user-safe diagnostics that help support teams understand what happened without exposing sensitive secrets
- clear user-facing error states together with internal diagnostic context for debugging
- user-facing labels should prefer friendly issue-reporting language such as `Report Issue` for the floating entry point and `Issue Details` for the drawer title, while internal code may still call the feature diagnostics

Troubleshooting behavior:

- every important action path should emit frontend telemetry or logs for step start, step success, and step failure
- logs should identify the relevant area such as wallet connect, create offer, accept offer, repay, claim, liquidation-related view, preclose, refinance, or early withdrawal
- local logs should capture the active wallet address, chain/network, loan ID or offer ID when available, Vaipakam NFT role context when relevant, and the exact error message or revert reason when available, then redact sensitive fields before any user-submitted report is generated
- server-side diagnostics capture, when explicitly enabled by `VITE_DIAG_RECORD_ENABLED`, should send only minimized redacted failure records to the Worker `/diag/record` endpoint using sendBeacon / keepalive fetch; it must never include full wallet addresses, localStorage, cookies, user-agent strings, or freeform error text
- server-side diagnostics capture should fail soft, deduplicate repeated failures locally and server-side, respect CORS / rate-limit / sampling controls, and retain records only for the configured retention period
- the system should preserve enough event history to understand the sequence of user actions before the error happened
- the UI should provide a user-friendly way to surface or export troubleshooting details when support intervention is needed
- observability should work in both basic and advanced modes, and in both light and dark themes, without degrading the user experience
- the issue-details / troubleshooting surface should be available where the operator leaves `VITE_DIAG_DRAWER_ENABLED` on; hiding the drawer must not disable the separate server-side failure capture when that capture is enabled
- the floating issue-reporting entry point should stay hidden on the normal happy path and should become visible when there is at least one recorded failure, when the drawer is already open, or when the user is in `Advanced` mode
- the drawer toolbar should prioritize artifact and support actions in the order `Download`, `Report on GitHub`, then `Clear`; `Clear` should describe emptying the in-memory journey buffer and should not use more destructive `Delete` language
- the drawer should not expose a separate `Copy JSON` action when `Download` already produces a clean support artifact without clipboard-permission edge cases
- the drawer should allow users to filter visible log events by `All`, `Failure`, `Start`, and `Success`, with live counts shown on each filter option
- the default event filter should be `Failure`, because that is the most likely support-relevant subset when the user opens the drawer after something breaks
- event filtering is a display concern only; export, download, or `Report on GitHub` actions should continue to include the full unfiltered event history unless the product later explicitly adds scoped export choices
- generated GitHub issue bodies should use a human-readable summary first and place stack trace, cause chain, browser environment, and recent event details inside expandable sections
- generated GitHub issue bodies should center recent-event context on the most recent failure with a symmetric default window of 5 events before and 5 events after the failure, plus the failure itself; environment variables may override the before / after window, and URL-length fallback may shrink the window symmetrically
- the filter controls should sit directly above the event list rather than being buried only near the drawer header, so users can clearly understand that the filter changes the list below
- the layout of fixed diagnostics affordances must not cover important page controls, pagination buttons, or footer/legal text; public pages and app pages should reserve enough bottom breathing room so the floating button does not obstruct critical content
- every shared user-facing error alert should include a `Dismiss` action when local dismissal is safe
- `Dismiss` and `Report on GitHub` should appear together as one aligned action group
- dismissed errors should reappear when the underlying error message changes

## Design Direction

This section will later define:

- branding direction
- typography
- color system
- component library
- page layout system
- responsive behavior
- motion and interaction style
- theme tokens for light and dark mode
- design rules for both basic and advanced interface variants

## To Be Added Next

Next iterations of this document can define:

- sitemap
- wireframes
- page-by-page UX requirements
- component inventory
- app information architecture
- light theme and dark theme design specs
- mobile-first layout patterns
- desktop expansion patterns
- basic mode versus advanced mode rules
- onboarding flow
- wallet connection flow
- transaction confirmation patterns
- notification patterns
- empty/loading/error states
- troubleshooting and support diagnostics flow

# Social Links

X - https://x.com/vaipakam
Github - https://github.com/vaipakam
Reddit - https://www.reddit.com/user/Vaipakam/
Discord - https://vaipakam.com/Discord (https://discord.gg/5dTYbQKm69)

The [November 22–December 3 source map](README.md#release-note-consolidation-november-22-through-december-3-2026)
continues the earlier consolidation. The release notes remain unchanged.

## Current public wording, launch coverage and visitor choices

- Use vault-to-vault, fixed rate and fixed term, with the user's own vault.
  Explain risk without safety promises; say assets are added to the vault,
  returned backing is free there, and the lender interest fee is the
  platform's share of interest. Do not present identity/country checks as a
  marketing claim. Alerts describe only supported channels, Telegram and
  opt-in Push, and actual activation, never SMS or email delivery.
- The For projects page explains price, network market depth, keeper tier
  confirmation and consensual illiquid-asset use. Anyone can use any token
  under applicable rules; the platform does not list, review or endorse
  projects or tokens. No demand, return or price recommendation follows.
  Public claims have reviewed evidence, with waiting features withheld until
  deployed. The further asset and collection pages remain owed.
- The public lookup needs no wallet; links and guide say “Look up a position”.
  Menu and footer links remain withheld until the app release serves the page;
  the guide marks upcoming availability. The current intended app host is
  app.vaipakam.com; older links redirect path for path only when the owner
  activates the host redirect. Old recovery signatures may remain valid for
  their existing deadline; the guide discloses the transition risk. The
  redirect itself is not established by the code change.
- Marketing analytics is optional and off before consent. Essential choices
  retain theme, language and consent; advertising and personalization stay
  denied. The connected app has no analytics. Marketing analytics records
  sanitized page paths, referring domain, outbound links, scroll and downloads,
  help-search use and normalized, screened search terms capped at 60 characters
  with result presence. Raw search text, query/fragment identifiers, wallet
  address and user ID are excluded; automatic site-search and ad features are
  off. The policy states two-month retention; withdrawal or data erasure stops
  sending and deletes analytics cookies. Earlier consent is asked again once.
- The December 2026 whitepaper describes the design and will be updated before
  launch; the opening fee schedule is being replaced. The planned mainnet set
  includes BNB Chain. Claims and principal reach vaults, and freed collateral
  stays there until withdrawal. The retired backstop is not a marketed service.
  Each translation has its own title and share description; help-search results
  are not indexed, unknown paths return real not-found status, and approved
  brand assets retain readable headings and theme-appropriate logos.
