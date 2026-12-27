/**
 * Every user-facing string in app, in one module.
 *
 * Why centralized: (1) the naive-user wording rules from
 * docs/DesignsAndPlans/BasicUserUXSimplification.md are enforceable in
 * one place; (2) localization later becomes a matter of swapping this
 * module for an i18n catalog without touching pages — which is now
 * wired: the exported `copy` is an i18n-aware Proxy over the English
 * source below (see src/i18n/reactiveCopy.ts). English strings here
 * remain the single source of truth; locale bundles in
 * src/i18n/locales/<code>.json override per key, missing keys fall
 * back to the English text. Editing a string here is still all it
 * takes for the English app — plus re-running
 * `pnpm --filter @vaipakam/app i18n:template` so translators see
 * the new key (a vitest drift check enforces this).
 *
 * Wording rules encoded here (do not violate when editing):
 *   - No protocol jargon in Basic strings: no "matcher share", "bps",
 *     "canonical tier cache", "standing intent", "fill mode".
 *   - Never present lender yield as guaranteed ("expected interest if
 *     the borrower repays on time").
 *   - VPFI is optional fee utility — never a prerequisite, never
 *     "staking yield", never sold by the protocol.
 *   - Errors are written as next steps, not failures.
 *   - No internal rollout language ("Phase 1", "pending diamond") on
 *     action-blocking surfaces.
 */

import { createTranslatedCopy } from '../i18n/reactiveCopy';
import { tmpl } from '../i18n/tmpl';
import { RECOVERY_ACK_TEXT } from '../lib/recoveryAck';

const copySource = {
  marketplace: {
  "title": "Lend or borrow, on your terms",
  "lede": "Choose a token pair, compare offers, or set your own terms.",
  "network": "Blockchain",
  "networkHint": "Browsing follows your wallet network. Connect a wallet to switch networks; browsing on the default network does not require a connection.",
  "networkError": "The network switch did not complete. Check your wallet and try again.",
  "principal": "Principal token",
  "collateralLend": "Collateral you accept",
  "collateralBorrow": "Collateral you pledge",
  "lendRisk": "If liquidation fails or exceptional settlement applies, you may receive collateral tokens in kind. Their value may be less than your outstanding loan. Recovery and interest are not guaranteed.",
  "borrowRisk": "Under the applicable default or settlement rules, your full pledged collateral may be transferred. Review the exact terms before signing.",
  "pairPrompt": "Choose both tokens to see offers and recently initiated loans.",
  "tokenSearch": "Filter tokens by symbol or address",
  "tokenHint": "Suggestions are curated for this chain, not a ranking by market capitalisation or a guarantee of safety. You can also paste a token address.",
  "offers": "Matching offers",
  "lendSort": "Borrow requests · highest offered APR first",
  "borrowSort": "Lender offers · lowest requested APR first",
  "duration": "Loan duration",
  "anyDuration": "Any duration",
  "create": "Create your own offer",
  "back": "Back to marketplace",
  "review": "Review offer",
  "empty": "No matching offers for this token pair and duration.",
  "unavailable": "Offers could not be loaded. Try again before deciding that this market is empty.",
  "retry": "Try again",
  "recent": "Recently initiated loans",
  "recentHint": "Historical loans for this pair, newest loan IDs first. These are not available offers. Only original recorded amounts and terms are shown.",
  "recentEmpty": "No recently initiated loans were returned for this pair.",
  "recentUnavailable": "Recent loans could not be verified for this token pair.",
  "historyMore": "More historical loans are available.",
  "more": "Show more",
  "scope": "ERC-20 loan offers only. Position-sale and offset offers are excluded. Rates alone do not measure risk. Live terms, fees, collateral and eligibility are checked in the existing review flow.",
  "collateral": "Collateral",
  "principalAmount": "Principal",
  "apr": "Annual APR",
  "notRecorded": "Not recorded",
  "partial": "Partially filled — use the rate desk to match remaining liquidity.",
  "positionMoved": "This refinance request can no longer be taken: the borrower position it is for has moved since it was posted.",
  "positionUnknown": "We can’t tell whether this can still be taken: if it is tied to a loan position, that position may have moved since it was posted. The review checks before anything is sent.",
  "own": "Your own offer",
  "refinance": "Refinance request — review existing collateral and loan terms.",
  "collateralFloor": "Borrower collateral shown is the committed minimum; review the full range before signing.",
  "collateralFull": "Lender collateral shown is the requirement for the full offer.",
  "metadataUnknown": "Token details unavailable; amounts below are in base units.",
  "testnet": "Test network",
  "minimumAmount": "Minimum available principal",
  "amountHint": "Optional, in principal-token units. Filters by remaining offer size; it does not reserve funds.",
  "amountInvalid": "Enter a positive amount within the token precision. Wait for token details if they are still loading."
},
  app: {
    name: 'Vaipakam',
    tagline: 'Lend, borrow, and rent NFTs — directly with other people.',
  },

  /** App chrome — nav labels + settings screen strings (extracted
   *  from AppShell/Settings inline JSX when i18n landed, so the
   *  highest-visibility chrome is translatable). */
  chrome: {
    skipToContent: 'Skip to content',
    connectedTo: tmpl('Connected to {{chain}}', ['chain']),
    loading: 'Loading…',
    more: 'More',
    navPrimaryAria: 'Primary',
    navQuickAria: 'Quick navigation',
    moreSheetAria: 'More destinations',
    modeSwitchAria: 'Interface mode',
    modeBasic: 'Basic',
    modeAdvanced: 'Advanced',
    nav: {
      home: 'Home',
      borrow: 'Borrow',
      lend: 'Lend',
      rent: 'NFT Rental',
      positions: 'My positions',
      positionsShort: 'Positions',
      claims: 'Claims',
      vault: 'My vault',
      faucet: 'Get test assets',
      offers: 'Offer Book',
      desk: 'Rate Desk',
      vpfi: 'VPFI discounts',
      activity: 'Activity',
      positionLookup: 'Look up a position',
      settings: 'Settings',
      help: 'Help',
    },
    settings: {
      language: 'Language',
      languageHint:
        'Languages without a finished translation show English text for now.',
      languagePickerAria: 'Display language',
    },
  },

  /** Per-route search-result metadata (title + ~155-char description),
   *  consumed by SeoMeta. Same wording rules as the rest of this file
   *  apply — descriptions are what a stranger reads on a Google result
   *  page, so no jargon and never guaranteed-yield phrasing. */
  seo: {
    home: {
      title: 'Vaipakam — vault-to-vault lending, borrowing & NFT rental',
      description:
        'Lend, borrow, and rent NFTs directly with other people. Set your own terms — your assets stay in your own vault on the blockchain, with no pool and no middleman.',
    },
    borrow: {
      title: 'Borrow assets — Vaipakam',
      description:
        'Lock collateral you own and receive the tokens you need. Direct vault-to-vault loans at a fixed rate and term you agree, from your own vault on the blockchain.',
    },
    lend: {
      title: 'Earn by lending — Vaipakam',
      description:
        'Offer your tokens to borrowers and earn interest if they repay. Your assets stay in your own vault on the blockchain until a borrower accepts your terms.',
    },
    rent: {
      title: 'NFT rental — Vaipakam',
      description:
        'Earn fees from an NFT you own, or get temporary use of one. Ownership never moves — the NFT stays locked in the owner’s vault for the rental term.',
    },
    offers: {
      title: 'Offer Book — Vaipakam',
      description:
        'Browse every open lending and borrowing offer on the network — assets, rates, durations, and collateral terms, live from the chain.',
    },
    desk: {
      title: 'Rate Desk — Vaipakam',
      description:
        'Live lending rates by asset pair and duration, executed-rate history, and the signed-offer book.',
    },
    vpfi: {
      title: 'VPFI fee discounts — Vaipakam',
      description:
        'Fee discounts for holding VPFI start with the rewards phase. Until the platform token is installed, every fee is charged at its full rate. Never required to lend, borrow, or rent.',
    },
    positionLookup: {
      title: 'Look up a position — Vaipakam',
      description:
        'Look up any Vaipakam position straight from the chain, from a token link or the wallet holding it: who holds it, which loan it controls, and whether it can move now. Read-only: it never asks for your wallet.',
    },
    help: {
      title: 'Help — Vaipakam',
      description:
        'Plain-language answers about lending, borrowing, NFT rentals, fees, and the risks — plus build and contract info for this deployment.',
    },
    // #1959 — the two public transparency surfaces. Indexable like the
    // rows above, not like the per-user block below: both are meant to
    // be findable, and both render identically for a visitor with no
    // wallet.
    analytics: {
      title: 'Analytics — Vaipakam',
      description:
        'Live loan and offer counts for this deployment, read from the public indexer — the same keyless endpoints anyone can call and check for themselves.',
    },
    protocolConsole: {
      title: 'Protocol console — Vaipakam',
      description:
        'Current values for the protocol-wide settings governance can change — fees, risk and price-oracle limits, durations, switches and the treasury — read-only and open to anyone.',
    },
    // Wallet-gated, per-user surfaces — carried for the browser tab
    // title only; SeoMeta marks all of these noindex.
    positions: { title: 'My positions — Vaipakam' },
    claims: { title: 'Claims — Vaipakam' },
    basketAccept: { title: 'Accept a basket offer — Vaipakam' },
    vault: { title: 'My vault — Vaipakam' },
    activity: { title: 'Activity — Vaipakam' },
    // #1960 — noindex like the other per-user surfaces. Without a row
    // here the route falls through to `notFound`, so a working page
    // titles itself "Page not found".
    dataRights: {
      title: 'Your data — Vaipakam',
      description:
        'Download or erase the data the Vaipakam app keeps in this browser.',
    },
    settings: { title: 'Settings — Vaipakam' },
    riskAccess: { title: 'Risk access — Vaipakam' },
    protection: { title: 'Vault protection — Vaipakam' },
    recoverAccount: { title: 'Recover an account — Vaipakam' },
    recover: { title: 'Claim stuck tokens — Vaipakam' },
    faucet: { title: 'Test assets — Vaipakam' },
    notFound: { title: 'Page not found — Vaipakam' },
  },

  home: {
    assetsNote:
      'Your assets sit in your own vault on the blockchain — Vaipakam never pools or holds them for you.',
    title: 'What would you like to do?',
    lede: 'Pick a job to get started. You can switch to Advanced mode any time in Settings.',
    // Migrated to tmpl (translatable interpolation). Call:
    // copy.home.testnetNudge({ chainName }).
    testnetNudge: tmpl(
      'You’re on {{chainName}}, a test network. Get free test assets to try things out →',
      ['chainName'],
    ),
    // The home "you have N active positions" nudge — extracted from
    // ActivePositionsBanner (was inline JSX the guardrail couldn't see).
    // Plural via i18next count. Call: copy.home.activePositions({ count }).
    activePositions: tmpl(
      'You have {{count}} active positions. View them under My positions.',
      ['count'],
      { one: 'You have {{count}} active position. View them under My positions.' },
    ),
    jobs: {
      borrow: {
        title: 'Borrow assets',
        blurb: 'Lock collateral you own, receive the tokens you need.',
      },
      lend: {
        title: 'Earn by lending',
        blurb: 'Offer your tokens to borrowers and earn interest if they repay.',
      },
      rent: {
        title: 'Rent or lend an NFT',
        blurb: 'Earn fees from an NFT you own, or get temporary use of one.',
      },
      manage: {
        title: 'Manage my positions',
        blurb: 'See your loans and rentals, repay, add collateral, or claim.',
      },
    },
  },

  tokenSecurity: {
    pickerBlock: tmpl(
      `Danger — an independent security check flags this token: {{reasons}}. The flows will not let a deal with this token proceed.`,
      ['reasons'],
    ),
    pickerWarn: tmpl(
      `Caution — an independent security check reports: {{reasons}}. You can continue, but read these carefully first.`,
      ['reasons'],
    ),
    pickerUnknown:
      'The independent security check could not verify this token right now. Deals with unverified tokens are held back until the check succeeds.',
    pickerUnsupported:
      'The independent security check does not cover this network (test networks are not indexed). Extra care: only use tokens you deployed or trust.',
    gateBlock: tmpl(
      `This deal's {{leg}} failed an independent security check: {{reasons}}. Accepting it is disabled — a token like this can be impossible to sell or transfer no matter what the deal terms say.`,
      ['leg', 'reasons'],
    ),
    gateUnknown: tmpl(
      `The independent security check for this deal's {{leg}} could not run. Try again in a moment — accepting is held back until the token can be verified.`,
      ['leg'],
    ),
    // #4431 — the chain-only copy does not run the independent check.
    copyNotRun:
      'This copy does not run the independent security check, so this token is not verified here. Curated tokens can still be used here; for other tokens, use the main site when it is back.',
    copyGateNotRun: tmpl(
      `This copy does not run the independent security check, so this deal's {{leg}} is not verified here and the deal is held back. Curated tokens can still be used here; for other tokens, use the main site when it is back.`,
      ['leg'],
    ),
    gateUnsupported: tmpl(
      `The independent security check does not cover this network (test networks are not indexed), so this deal's {{leg}} was not screened. Extra care: only accept tokens you trust.`,
      ['leg'],
    ),
    gateWarn: tmpl(
      `Heads up on this deal's {{leg}}: {{reasons}}. Make sure you understand these before you continue.`,
      ['leg', 'reasons'],
    ),
    gateChanged: tmpl(
      `The security check on this deal's {{leg}} reports new findings since you reviewed it. Nothing was signed. The review above now shows the update — read it and tick the consent box again if you still want to proceed.`,
      ['leg'],
    ),
    // The result per token, where a step hands tokens over (never a gate).
    note: {
      clean: tmpl('The independent security check found nothing to report about {{token}}.', ['token']),
      curated: tmpl('{{token}} is on this app’s curated list, so the independent security check was not asked about it.', ['token']),
      warn: tmpl('The independent security check reports about {{token}}: {{reasons}}.', ['token', 'reasons']),
      block: tmpl(
        'The independent security check flags {{token}} as dangerous: {{reasons}}. A token like this can be impossible to sell or transfer.',
        ['token', 'reasons'],
      ),
      pending: tmpl('The independent security check of {{token}} has not finished yet.', ['token']),
      unknown: tmpl('The independent security check of {{token}} could not run just now, so nothing is known about it here.', ['token']),
      unsupported: tmpl('The independent security check does not cover this network, so {{token}} was not checked.', ['token']),
      notRunHere: tmpl('This copy does not run the independent security check, so {{token}} was not checked.', ['token']),
    },
    retry: 'Check again',
    // Browsing-surface badges (#1036) — early warning on the book and
    // the guided-match cards; the accept review stays the enforcement
    // point and repeats the full reasons there.
    badge: {
      block: {
        label: 'Risk flagged',
        title:
          'An independent security check flags a token in this offer as dangerous (for example impossible to sell). The review will not let this deal proceed.',
      },
      warn: {
        label: 'Caution',
        title:
          'An independent security check reports owner powers or taxes on a token in this offer. The review shows the details before you sign anything.',
      },
      unchecked: {
        label: 'Not screened',
        title:
          'A token in this offer could not be checked by the independent security screen. Treat it with extra care.',
      },
      // #2535 — guided matching only: a recommended offer whose screen
      // has not answered yet. It cannot be chosen until it has.
      checking: {
        label: 'Checking',
        title:
          'The independent security check on this offer’s tokens has not finished yet. You can choose it once it has.',
      },
    },
    matchesHidden: tmpl(
      '{{count}} matching offers are hidden because an independent security check flagged one of their tokens as dangerous.',
      ['count'],
      { one: '1 matching offer is hidden because an independent security check flagged one of its tokens as dangerous.' },
    ),
    // #2535 — the security check covers a bounded head of the candidate
    // list; past it, offers are not recommended unchecked.
    matchesUnscreenedTail:
      'More matching offers exist beyond the ones checked here. They are not recommended without a security check. The Offer Book lists them all and marks those the security check warns about.',
    matchesOfferBookLink: 'Open the Offer Book',
    // #4077 — the platform's own liquidity tier for a pasted token, then an
    // optional outside rank, named by its source. Facts only: a missing
    // rank is never a warning.
    tierIlliquid:
      'Liquidity tier 0 of 3: the platform’s own on-chain measure finds too little depth in this token’s pools to reach tier 1. Higher is deeper.',
    tierLine: tmpl(
      'Liquidity tier {{tier}} of 3: the platform’s own on-chain measure of how much of this token its pools can absorb. Higher is deeper.',
      ['tier'],
    ),
    tierHeld: tmpl(
      'Its pools measure tier {{measured}}, but the platform’s confidence cap for this token is tier {{confirmed}}, so the lower tier applies.',
      ['measured', 'confirmed'],
    ),
    // #4507 — how often the confidence tier is checked, beside every tier
    // line and the two confidence-step refusals. Facts only.
    tierConfidenceHelp:
      'Confidence tier: earned from depth readings recorded on chain every hour (on Ethereum, at least every 3 hours once earned, or 4 while gas is very high). The keeper can hold it down at once, never raise it.',
    tierUnread: 'We couldn’t read this token’s liquidity tier just now.',
    rankLine: tmpl('Ranked #{{rank}} by market size in the {{source}} list of {{date}}. Data from {{source}}.', ['rank', 'source', 'date']),
  },
  signing: {
    intro: tmpl(
      "You'll confirm {{count}} times in your wallet, in this order:",
      ['count'],
      { one: 'One wallet confirmation finishes this:' },
    ),
    introUpTo: tmpl(`Up to {{n}} wallet confirmations, in this order:`, ['n']),
    approveUnknown:
      'Approve the token — one confirmation, or two if your wallet needs an older approval reset to zero first (still checking).',
    sign: 'Sign the terms you just read — a free signature, no gas.',
    // #3379 B3 part 2c — a post is signed for your own vault, which sets
    // aside only what the signature names.
    signPost:
      'Sign the offer you just read — a free signature, no gas. Your vault sets aside only what this signature names.',
    approve:
      'Approve the token — you allow the protocol to take the amount shown above. This is a transaction.',
    approveReset:
      'Approve the token — two confirmations here: your wallet needs an older approval reset to zero before the new amount can be set.',
    post: 'Post the offer — the final transaction.',
    accept: 'Open the deal — the final transaction.',
    createVault: 'Create your own vault — a one-time transaction.',
    sendNft:
      'Send the NFT from your wallet to your own vault — a transaction that also names this listing, so there is no approval and nothing else to sign.',
    postListing: 'Post the listing — the final transaction.',
    acceptRental: 'Start the rental — the final transaction.',
    phaseSign: tmpl(`Signing terms… ({{c}} of {{t}})`, ['c', 't']),
    phaseApprove: tmpl(`Approving… ({{c}} of {{t}})`, ['c', 't']),
    phasePermit: tmpl(
      `Signing the permission… ({{c}} of {{t}}) — free, no gas`,
      ['c', 't'],
    ),
    phaseSend: tmpl(`Submitting… ({{c}} of {{t}})`, ['c', 't']),
  },
  // An NFT enters a vault only by its owner's own send (`nftSend.ts`).
  nftSend: {
    vaultUnread:
      'We couldn’t confirm your vault’s address just now, so the NFT was not sent. Please try again in a moment.',
  },
  // #1961 — the Terms-of-Service route gate. The contracts delegate
  // this enforcement to the client, so this copy is the only place a
  // user is ever told a ToS applies to them.
  // #4431 ruling C — the Terms the chain-only copy carries (`/terms` in the copy).
  copyTerms: {
    pageTitle: 'Terms of Service',
    /** The carried text's own version, not a reading of the chain (Codex #4639 r12). */
    versionShown: 'Version shown',
    versionLine: tmpl('Version {{version}}, in effect from {{effective}}', ['version', 'effective']),
    carriedNote:
      'This is the exact text this copy of the app carries, and the fingerprint above is computed from it. Whether the chain records the same fingerprint for this version is shown below.',
    notCarried: tmpl('This copy of the app does not carry Terms version {{version}}.', ['version']),
    noneCarried: 'This copy of the app carries no Terms text.',
    otherVersions: 'Versions this copy carries',
    versionLink: tmpl('Version {{version}}', ['version']),
    predates: tmpl(
      'The chain names Terms version {{version}}, which is newer than this copy of the app (it carries up to version {{newest}}). Accepting is not offered here, so opening a new position is not available in this copy. Steps that end or protect a position, such as repaying, adding collateral, claiming and withdrawing, do not wait on the Terms. To read and accept version {{version}}, use the main site or a newer copy.',
      ['version', 'newest'],
    ),
    // Shown on a notice that does not block (an optional version, or a
    // material one not yet in effect): it says only that accepting is not
    // offered here, never that opening is closed (Codex #4639 r1).
    predatesNotice: tmpl(
      'The chain names Terms version {{version}}, which is newer than this copy of the app (it carries up to version {{newest}}), so accepting it is not offered here. This notice by itself does not change what this wallet may do now. To read and accept version {{version}}, use the main site or a newer copy.',
      ['version', 'newest'],
    ),
    mismatchNotice: tmpl(
      'The Terms text this copy of the app carries does not match version {{version}} as the chain records it, so accepting it is not offered here. This notice by itself does not change what this wallet may do now.',
      ['version'],
    ),
    mismatch: tmpl(
      'The Terms text this copy of the app carries does not match version {{version}} as the chain records it, so accepting is not offered here and opening a new position is not available in this copy. Steps that end or protect a position, such as repaying, adding collateral, claiming and withdrawing, do not wait on the Terms.',
      ['version'],
    ),
    // #4431 (Security note on #4639): the chain's record beside the carried fingerprint.
    chainRecord: tmpl('Recorded on {{chain}}', ['chain']),
    chainRecordUnread: 'The chain’s record could not be read just now.',
    chainMatches: 'The chain records this version with the same fingerprint, computed again here from the text below.',
    chainDiffers: 'The chain records this version with a different fingerprint from the text below.',
    chainOtherVersion: tmpl(
      'The chain records version {{version}} as the one in force; this page shows version {{shown}}.',
      ['version', 'shown'],
    ),
  },
  legalGate: {
    verifying: 'Checking whether the terms apply to your wallet\u2026',
    readErrorTitle: 'Couldn\u2019t check the terms',
    readErrorBody:
      'We couldn\u2019t reach the network to find out whether you need to accept Vaipakam\u2019s terms, so the app stays closed rather than guessing. Nothing is wrong with your wallet or your positions \u2014 try again in a moment.',
    retry: 'Try again',
    // Review round 12 P2 — distinct from `verifying`, because a
    // chunk that failed to load is not a check in progress and
    // must not be reported as one: the pending card offers no way
    // out, and React caches a resolved lazy payload for the life
    // of the page, so without a reload the user is stuck there.
    loadFailedTitle: 'Couldn\u2019t load the terms check',
    loadFailedBody:
      'Part of the app didn\u2019t load, so we can\u2019t tell whether you need to accept Vaipakam\u2019s terms \u2014 it stays closed rather than guessing. Reloading the page usually fixes it. Repaying, claiming and withdrawing keep working either way.',
    reload: 'Reload the page',
    title: 'Accept the terms to continue',
    body:
      'Vaipakam\u2019s operators have put a version of the terms in force. Accepting sends a one-off transaction that records which version you agreed to, so your wallet will ask you to confirm it and it costs a small network fee. Small changes never ask you again. A material change is announced with a date, and you can accept it any time before then. Each network keeps its own record, so another network asks once too.',
    currentVersion: 'Version in force',
    contentHash: 'Content fingerprint',
    readTerms: 'Read the Terms',
    privacyPolicy: 'Privacy Policy',
    signAccept: 'Accept and continue',
    signing: 'Waiting for your wallet\u2026',
    footnote:
      'Your acceptance is recorded on-chain against the exact version and fingerprint shown above, so what you agreed to stays checkable later. Repaying, claiming and withdrawing are never blocked by this.',
    // #3734 — what a wallet that passes the gate is told about a change.
    materialTitle: tmpl('Terms version {{version}} takes effect on {{date}}', ['version', 'date']),
    materialBody:
      'This is a material change. Until that date nothing changes for you. From then, until you accept it, you can\u2019t open new positions on this network: offers you posted and automatic lending stop filling. Repaying, claiming and withdrawing are never blocked. Accepting now keeps everything running with no gap.',
    firstBody:
      'These are the first Terms on this network. Until that date nothing changes for you. From then, until you accept them, you can\u2019t open new positions on this network: offers you posted and automatic lending stop filling. Repaying, claiming and withdrawing are never blocked. Accepting now keeps everything running with no gap.',
    smallLine: tmpl('Terms version {{version}} is out. It\u2019s a small change, so you don\u2019t need to accept it.', ['version']),
    readVersion: tmpl('Read version {{version}}', ['version']),
    acceptVersion: tmpl('Accept version {{version}}', ['version']),
    acceptOptional: 'Accept it anyway',
    later: 'Remind me later',
    accepted: 'Accepted. Your acceptance is recorded on this network.',
  },
  /**
   * Data Rights (#1960) — the connected app's own export and local
   * erasure controls.
   *
   * Deliberately explicit about SCOPE. The single most likely way this
   * page misleads someone is by letting them believe an erase reaches
   * further than it does: it clears this browser, on this device. It
   * cannot touch the blockchain, the alerts service, or the store
   * belonging to vaipakam.com. Saying so on the page is not caution
   * for its own sake — a data-rights control that overstates itself is
   * a false assurance about a legal right.
   */
  dataRights: {
    title: 'Your data',
    subtitle:
      'What this app keeps in your browser, and how to take a copy of it or remove it.',
    downloadTitle: 'Download a copy',
    downloadBody:
      'Saves everything this app has stored in this browser as a single file you can keep or read: your display preferences, your alert settings, which notifications you have seen, and markers for anything you have started but not finished.',
    downloadButton: 'Download my data',
    downloadDone: 'Saved',
    eraseTitle: 'Erase it from this browser',
    /* Review round 3 P2 — this used to promise you would "be asked
       about cookies and language again". Neither happens: the cookie
       banner belongs to vaipakam.com and its choice lives on that
       origin, which this app cannot reach, and the language is reset
       directly rather than re-asked. Promising a prompt that never
       arrives is the same defect as promising an erasure that does not
       reach, and a user expecting to revisit consent here would have
       kept their old choice believing otherwise. */
    /* #1862 Part 2 — the erasure now also signs you out and removes the
       wallet libraries' own session databases, so the body says so. It
       deliberately does NOT promise that every wallet forgets this site:
       an extension or a Safe holds that authorisation itself, outside
       anything this page can reach, and a user who reconnects in one click
       should have been told that here rather than discovering it. */
    eraseBody:
      'Removes all of it from this device and signs you out. Your display preferences go back to their defaults, anything you had part-way through will lose its local marker, and the wallet connection is closed and its stored session removed. A browser extension or a Safe keeps its own record that you allowed this site, which no page can remove for you — reconnecting there is still one click.',
    eraseButton: 'Erase my data',
    eraseConfirm: 'Yes, erase it',
    eraseCancel: 'Cancel',
    /* Round 54 P2 — the second sentence is new, and it is about the one
       thing an erasure genuinely cannot reach.

       "Anything you had part-way through will lose its local marker" is
       true and, for a transaction already broadcast, badly incomplete.
       Some of those markers record a close-out, a sale or a repayment
       that is LIVE on the blockchain: erasing removes this browser's note
       of it, the blockchain keeps running it, and the app — no longer
       knowing — can offer the same action again. That second attempt can
       spend a fee for nothing, or act on what is left of a position the
       first one partly settled.

       Deferring the erasure until such a transaction resolves was
       considered and rejected: a right-to-erasure control that decides
       for itself when to obey is not one. So the user is told the
       consequence and left with the choice, which is the honest shape of
       a control that cannot undo what has already left the browser. */
    eraseConfirmPrompt:
      'This cannot be undone. Download a copy first if you want to keep one. If you have sent something to the blockchain that has not finished yet, it keeps going — erasing removes only this browser’s note of it, so this app will stop following it and may offer you the same action again, which could cost you a fee.',
    /** Counts are shown rather than a bare "done" — see `eraseMyData`
     *  for why the three outcomes must stay distinguishable. */
    /* Review round 3 P2 — "from this browser" under-reported whenever
       another tab cleared its own session data on the broadcast, since
       the count is only what THIS tab removed. The reach is browser-
       wide; the number is not, so the sentence says both rather than
       letting one stand for the other. */
    eraseDone: tmpl(
      'Erased {{count}} stored items. Any other tabs you have open have been told to clear theirs as well.',
      ['count'],
    ),
    eraseNothing: 'There was nothing stored in this browser to erase.',
    /* A PARTIAL clear is possible: the erase skips a key that throws
       and keeps going, so some can go while others stay. Reporting
       that as a plain success would overstate it on the one page that
       must not. */
    erasePartial: tmpl(
      'Erased {{removed}} items, but {{left}} could not be removed. Clearing site data through your browser’s own settings will remove the rest.',
      ['removed', 'left'],
    ),
    /* #1862 Part 2 — the async outcomes. Each names WHAT is still there,
       because "partly failed" on this page is unactionable: the user's next
       move differs completely depending on whether a tab is holding a
       database open or a wallet refused to disconnect. */
    eraseWorking: 'Signing out and clearing…',
    eraseDoneDisconnected: tmpl(
      'Erased {{count}} stored items and signed you out here. Any other tabs you have open have been asked to clear theirs and sign out as well.',
      ['count'],
    ),
    /* THE SAME TWO OUTCOMES WITH NO CLAIM ABOUT OTHER TABS (round 11 P2).
       The cross-tab request can fail to go out at all — no BroadcastChannel,
       a blocked constructor, a throwing postMessage — and the messages above
       said other tabs had been asked regardless. In that browser a second tab
       stays connected and keeps its data while the page says the opposite.
       These carry no claim rather than a hedged one: a sentence about tabs
       that were never contacted is better absent than qualified, and the
       limits section below already tells the reader what this page can and
       cannot reach. */
    eraseDoneNoPeers: tmpl('Erased {{count}} stored items.', ['count']),
    eraseDoneDisconnectedNoPeers: tmpl(
      'Erased {{count}} stored items and signed you out here.',
      ['count'],
    ),
    /* A live session survives this one, so it must not read as a success.
       The cause is nearly always another tab of this site holding the
       database open, which the user can act on — hence naming it. */
    /* Round 1 P1 — this used to blame another open tab and tell the user to
       close their tabs. That was advice for the previous design, which
       deleted the whole database and could be blocked by any open
       connection including this page's own; the erase now empties the store
       instead, which no other tab can block. So a failure here is the
       browser's storage refusing, and the remedy is the browser's own
       controls. Telling someone to close tabs that were never the problem
       is a worse failure than saying less. */
    /* Round 2 P2 — a browser that hides IndexedDB entirely. Distinct from a
       store that refused: nothing was even looked at, so this is the
       "could not look" case `holdingUnreadable` exists for, one store
       along. It must not fall through to a success message. */
    /* OUTCOME-NEUTRAL, both of them (round 13 P2). These are appended to
       whichever storage outcome applies, so an opening "Your stored data was
       removed" can land directly under "There was nothing stored" or "nothing
       was removed" — the same self-contradiction round 5 removed from the
       wallet clause, reproduced here when round 12 made these additive. An
       additive clause must say nothing about the outcome the sentence above
       it just reported; it carries only its own fact and its own remedy. */
    eraseStoresUnreadable:
      'This browser would not let the app open the wallet’s session storage, so anything kept there may still be on this device. Clearing site data through your browser’s own settings will remove it.',
    eraseSessionHeld:
      'The wallet’s stored session could not be cleared, so it may still be on this device. Clearing site data through your browser’s own settings will remove it.',
    /* The wallet refused to disconnect. The app is still attached, and
       saying "erased" over that is the false assurance this page exists to
       avoid.

       SAYS NOTHING ABOUT THE STORAGE (round 5 P2). This line is appended to
       whichever storage outcome applies rather than replacing it — round 2
       made it additive because a storage holdout and a wallet holdout can
       occur together and have unrelated remedies. It kept its own opening
       claim through that change, so the two could contradict each other in
       the same breath: "nothing was removed" immediately followed by "Your
       stored data was removed". An additive clause has to be silent about
       the outcome the sentence above it just reported. */
    eraseWalletHeld:
      'The wallet would not disconnect, so this site is still connected to it. Disconnect from your wallet directly, then erase again.',
    /* #2039 — the wallet was still restoring its connection when the
       erasure needed to close it. Not a refusal, and the remedy differs:
       the restore cannot be cancelled and may finish after the erasure,
       putting a session back, so the honest instruction is to erase again
       once it has. Additive and outcome-neutral, like the line above. */
    eraseWalletReconnecting:
      'Your wallet was still reconnecting to this site, so it could not be disconnected yet, and it may sign you back in when it finishes. Once it has, erase again — or disconnect from your wallet directly.',
    /* #2035 — a wallet connection that reloads the page as it closes is
       closed last, after the other erasure steps have finished, and this
       report is the copy kept just before that step. Those steps FINISHED;
       whether they all succeeded is what the report's other lines say, so
       this line never claims they did (Codex #2670 r7). It knows the step was ASKED
       for and the page reloaded during it; it does not know the step's
       outcome, so it claims neither — "asked to close", never "closed"
       (Codex #2670 r4). Additive and outcome-neutral. */
    eraseWalletReloaded:
      'One wallet connection reloads the page as it closes, so it was asked to close last, after the other erasure steps had finished — and the page reloaded during that step or shortly after it, before the app could confirm whether it closed. If your wallet still lists this site as connected, disconnect it there.',
    /* Round 14 P2: ordinary storage could not be VERIFIED, but the wallet
       store was reachable and gave up records. `eraseBlocked` says nothing
       was removed, which contradicts a non-zero count; this reports what was
       removed and is separately honest about what could not be checked. */
    // SOURCE-NEUTRAL, deliberately (round 15 P2). This said the items came
    // "from the wallet's session storage", but the number it is given is the
    // whole erasure — ordinary storage and cookies as well as database
    // records — so on the common case of a wallet that held nothing it
    // attributed every removed preference to a wallet the user may never have
    // connected. Naming only the databases would be wrong in the other
    // direction: both sources really can contribute here, since the count is
    // taken as the sweep runs and it is only the LATER inspection that this
    // browser refused. What the page can honestly say is how much it removed
    // and what it could not go back and check.
    erasePartlyUnverifiable: tmpl(
      'Erased {{count}} stored items, but this browser would not let the app check its ordinary storage afterwards, so something may still be there. Clearing site data through your browser’s own settings will remove it.',
      ['count'],
    ),
    eraseBlocked:
      'This browser would not let the app clear its storage, so nothing was removed. Private-browsing windows and locked-down privacy settings can both do this — clearing site data through your browser’s own settings will work.',
    holdingTitle: 'What is stored right now',
    holdingCount: tmpl('{{count}} items', ['count']),
    holdingNone: 'Nothing is stored in this browser at the moment.',
    /* A refusal to READ, distinct from an empty store — otherwise the
       page tells somebody their storage is empty when it simply could
       not look. */
    holdingUnreadable:
      'This browser will not let the app read its own storage, so we cannot show you what is there. Private-browsing windows and strict privacy settings do this. Clearing site data through your browser’s own settings will still remove it.',
    scopeTitle: 'What this does not cover',
    /* Review round 1 P2 — the earlier wording said nobody can "export
       or erase" on-chain data. Erasure is genuinely impossible; export
       is not, since anyone can read the chain through a block
       explorer. On a file that IS an access request, understating what
       the user can obtain is its own misstatement.
       Review round 5 P2 — and the round-1 rewrite over-corrected the
       other half: it claimed the wallet ADDRESS is not in the file,
       when per-wallet settings put the full address in the stored key
       names. Public on the chain and absent from this browser are
       different facts; the transactions are both, the address is only
       the first. */
    scopeChain:
      'Anything on the blockchain. The transactions you have signed live there, not in your browser, so they are not in this download — but they are public, and you can look them up yourself on any block explorer. What nobody can do, Vaipakam included, is erase them. Your wallet address is the one exception: where you have saved per-wallet settings it appears in the stored key names, so it is in your browser’s data and in the download — erasing here removes those local copies, never anything on the chain.',
    /* Review round 1 P1 — this said "unlink to remove it", which was
       false in the same way the Privacy Policy's erasure sentence is:
       the agent's unlink only clears the Telegram chat id, keeping the
       row, thresholds, opt-ins, wallet, chain and locale for a future
       relink. Claiming a control erases more than it does is the exact
       defect this page is built to avoid, and I wrote it. */
    scopeAlerts:
      'Alerts. If you linked Telegram, that connection is held by the alerts service, not by your browser. Unlinking in Settings removes the Telegram connection itself; your alert preferences stay on that service so they are there if you link again. Email {{supportEmail}} to have those removed too.',
    /* #2002 — the promised in-app signed erasure now exists (the card
       above), so this line points UP at it rather than at email. The
       email route stays named: it works, and it is the only route in
       a build with no support-service connection. */
    scopeDiagnostics:
      'Error reports kept by our support service. Those are separate from your browser, so the local erase above does not reach them — the "error reports" section on this page sends a signed erasure request for them, and emailing {{supportEmail}} works as well.',
    /* #2002 — the signed server-side erasure card. The service's
       responses are DELIBERATELY uniform (a legal hold — possibly one
       the service is forbidden to mention — must be indistinguishable
       from ordinary success), so this copy must never promise the
       user knowledge the service refuses to emit: "processed" is not
       "deleted", and "no retained records are REPORTED" is not
       "nothing is retained". */
    diagTitle: 'Erase the error reports support keeps',
    diagBody:
      'When something goes wrong in the app, an error report can be captured and kept by our support service to help fix it. Those records live on that service, not in your browser, and you can have the ones associated with your wallet erased from here.',
    diagConnect:
      'Connect the wallet whose records you want erased. The request is signed by that wallet — that signature is how the service knows the request really comes from you.',
    /* #2008 round 1 P2 — the email fallback must not promise more
       than the signed flow can: a legal hold retains records however
       the request arrives, so both routes say a request is PROCESSED,
       never that removal is guaranteed. */
    diagNotConfigured:
      'This build is not connected to the support service, so the signed request cannot be sent from here. Email {{supportEmail}} and we will process an erasure request for your wallet.',
    /* #2009 — the service verifies smart-account signatures
       on-chain (ERC-1271/6492), so every account type gets the
       signature controls and the old detection-and-email-route
       messages are gone. This message covers the one state that
       replaced them: the service could not REACH the account's
       chain to verify, which is neither "invalid" nor a generic
       failure — retrying immediately cannot help. */
    diagVerifyUnavailable:
      'The support service could not verify your wallet\u2019s signature right now \u2014 the network your wallet account lives on was not reachable from the service. This does not mean the signature was wrong. Try again in a little while, or email {{supportEmail}} and we will process an erasure request for your wallet.',
    /* #2008 rounds 3–5 — the signature stays valid for ten minutes
       from the moment the prompt opens. This one message covers BOTH
       expiry routes honestly: a late approval held back before
       sending, and a sent request the service itself rejected as
       stale (a skewed device clock) — so it claims neither "nothing
       was sent" nor "you were slow", only what both routes share:
       the request expired unaccepted and no records were touched. */
    diagExpired:
      'The signed request expired before the service accepted it, so no records were checked or erased. Try again, approving the wallet prompt promptly — if this keeps happening, this device’s clock may be set wrong.',
    diagEraseButton: 'Erase my error reports',
    diagStatusButton: 'Check for retained records',
    diagBusy: 'Waiting for your wallet…',
    diagSignNote:
      'Proving the wallet is yours is a free signature — not a transaction, and it costs no gas.',
    diagProcessed: 'Your erasure request was processed.',
    /* #2013 rounds 5–6 — a smart account's signature is approved by
       the account contract on ONE network, so the service scopes the
       erasure to that network's records and says so, naming the
       chain in its response. The confirmation NAMES that network —
       never "the network you are connected to", which may already be
       a different one by the time it renders. The Unknown variant
       covers a service response that named no chain the app can
       describe: still honest about the one-network scope, just
       without the name. */
    diagProcessedChainOnly: tmpl(
      'Your erasure request was processed for records from {{network}} only. A smart-account wallet’s signature is verified on one network at a time, so records captured on other networks are not covered — switch to another network and repeat the request there, or email {{supportEmail}} and we will process it for your wallet everywhere.',
      ['network'],
    ),
    diagProcessedChainUnknown:
      'Your erasure request was processed for one network’s records only — the network that verified your wallet’s signature. A smart-account wallet’s signature is verified on one network at a time, so records captured on other networks are not covered — switch networks and repeat the request there, or email {{supportEmail}} and we will process it for your wallet everywhere.',
    diagUniformNote:
      'The confirmation is deliberately the same for every wallet: it does not say whether any records existed, so nothing about your records can be read from it. Where the law requires some records to be kept, the check below reports that only when the law allows saying so.',
    diagStatusClear: 'No retained records are reported for this wallet.',
    diagRetainedLabel: 'The service reports that some records were retained:',
    diagUnavailable:
      'The support service cannot process erasure requests right now. Try again later, or email {{supportEmail}} and we will process an erasure request for your wallet.',
    diagError:
      'The request could not be completed, and nothing may have been erased. Try again in a moment.',
    /* Review round 2 P2 — the export reads only THIS tab's session
       data, because `sessionStorage` belongs to one browsing context.
       The erasure now reaches other tabs by broadcast; the export
       cannot without waiting on tabs that may never answer, so the
       limit is stated rather than glossed. */
    scopeTabs:
      'Other tabs, when it comes to the download. A small amount of data belongs to each tab on its own, so a download covers the tab you are on — erasing still clears the others. Download from each tab if you want the full picture.',
    /* #2037 — the cost of the design choice, stated. Another open tab
       signs ITSELF out when asked, and it no longer clears the stores this
       tab shares with it: doing so arbitrarily late destroyed sessions made
       after the erasure, and raced this tab's own count. So a wallet
       closing in that tab can leave a small connection record behind. */
    scopeOtherTabs:
      'Wallets open in other tabs. Each tab is asked to sign itself out, and a wallet closing there can write a small connection record back after this tab has finished. Erasing again from any tab removes it.',
    scopeSite:
      'The main vaipakam.com site. It keeps its own separate store, with its own controls on that site.',
    /* Three rounds of review each removed one false claim from this
       sentence, and the survivors all have to hold at once. Round 9
       P2: only the LANGUAGE is shared — the theme cookie is the main
       site's own preference, never read or written by this app, whose
       theme lives separately under its own key. Round 10 P2: removing
       the cookies resets NEITHER preference on the main site — it
       keeps origin-local copies (theme falls back to its own
       localStorage; the i18n detector is localStorage-first, the
       cookie only a seed) and recreates the cookies on the next
       visit. Round 11 P2: the round-10 rewrite regrouped the two as
       "choices that follow you between sites", silently re-making the
       round-9 error. So: two cookies, two different relationships,
       one promise — disclosure and removal here, nothing about the
       main site, whose own controls `scopeSite` above points at. */
    scopeCookies:
      'Two preference cookies on the shared domain are in this browser, so the download includes them and erasing removes them. One is your language, which both sites read — that is how a language chosen on one site follows you to the other. The other is the main site’s own theme; this app never uses it, and your theme here is stored separately, not shared. Erasing fully resets this app but not vaipakam.com: the main site keeps its own copies of its preferences and will restore them, cookies included, on your next visit — removing those is what its own data controls are for.',
  },
  killSwitch: {
    disabled:
      'This action is switched off right now — the operators have paused it as a precaution while something is looked into. Anything already yours is unaffected: repayments, claims, and withdrawals all stay open.',
  },
  alerts: {
    bandWarn: 'Warn',
    bandAlert: 'Alert',
    bandCritical: 'Critical',
    bandsSave: 'Save',
    title: 'Alerts',
    lede: 'Get a Telegram message about your positions while the site is closed — deadlines and risk don’t wait for you to open a tab.',
    notConfigured:
      'Alerts aren’t set up in this build. The operator hasn’t pointed it at an alerts backend, so nothing here would work — rather than pretend, this section stays off.',
    connectFirst: 'Connect your wallet to set up alerts for it.',
    privacy:
      'Linking stores your wallet address, your alert preferences from this card, and your Telegram chat id on Vaipakam’s alert service, plus a small delivery record per alert it sends (which loan, which level, when) so you’re never messaged twice about the same thing. Unlink removes the Telegram connection.',
    privacyChatName:
      'It also keeps the chat’s name as Telegram sends it (your @username or name, or a group’s title), so a status check can show you which account is linked.',
    linkButton: 'Link Telegram',
    /* Said before the wallet signs: what the signature leads to. */
    linkSignEffect:
      'Signing starts linking a Telegram chat to this wallet. The chat that then sends our bot the code we show you is the one that will receive this wallet’s alerts.',
    linkSignNote:
      'Your wallet will first ask you to sign a short message — it’s free, it’s not a transaction, and it proves this request really comes from you.',
    linkIssued:
      'Open our bot and press Start — or send it this code as a message. That connects this wallet to your Telegram.',
    openBot: 'Open Telegram',
    /* The code links whichever Telegram account sends it. The bot link sends
       it from the account open on this device, with no choice offered. */
    linkIssuedAccount:
      'This links the Telegram account that sends the code. “Open Telegram” sends it from the account signed in on this device, without asking which. To link a different account, send the message below to our bot from that account.',
    linkIssuedBotName: tmpl('Our bot is {{bot}}.', ['bot']),
    // UX-012 — replace the old self-attested "I’ve done it" (which set
    // "linked" with no proof and silently dropped alerts on a fumbled
    // handshake) with a real round-trip.
    testAlertButton: 'Send a test alert',
    testAlertNote:
      'Once you’ve sent the code to the bot, tap this — we’ll push one message to your Telegram to prove it’s connected. Your wallet signs a short, free message first.',
    testAlertLinkedNote: 'A test alert asks for a free signature too, and sends one message to this chat.',
    testAlertSending: 'Sending your test alert…',
    testAlertSent:
      'Test alert sent — check Telegram. Your alerts for this wallet are now on.',
    // UX-012 / Codex #1175 — the not-linked message points at BOTH the
    // send-the-code path (if still valid) and the start-over path (codes
    // expire after 10 minutes, so a stale code is otherwise a dead end).
    testAlertNotLinked:
      'We couldn’t find your Telegram chat yet. Open the bot and send it the code above, then tap “Send a test alert” again. If the code has expired, tap “Start over” for a fresh one.',
    testAlertError:
      'Couldn’t send the test alert just now. Please try again in a moment.',
    // UX-012 — abandon the current (possibly expired) code and return to
    // the Link step to request a new one.
    startOver: 'Start over',
    unlink: 'Unlink',
    // UX-043 — a clear labelled action, not an ambiguous centered link.
    unlinkElsewhereTitle: 'Linked this wallet on another device?',
    unlinkElsewhereBody:
      'Its Telegram link lives on our server, not just this browser. Disconnect it here — with an ordinary wallet that stops messages everywhere; a smart-account wallet\u2019s signature stops them for the network it names.',
    unlinkElsewhere: 'Unlink this wallet',
    unlinked: 'Unlinked. No more Telegram messages for this wallet.',
    /* #2013 r4 — a smart account's chain-verified signature carries
       authority only for the network it names (its contract can have
       different controllers elsewhere), so the service clears that
       network alone and says so; the confirmation must not announce
       a wallet-wide disconnect that did not happen. */
    unlinkedChainOnly: tmpl(
      // Names the network the unlink covered (#2013 r6) \u2014 a
      // completion can land after a network switch, so "this
      // network" could describe the wrong one.
      'Unlinked for {{network}}. A smart-account wallet is disconnected per network \u2014 if this wallet is linked on other networks, unlink each one from there with its own signature.',
      ['network'],
    ),
    /* #3246 — protected mode is on, so removing the linked chat waits the
       account's delay; the chat keeps getting alerts and was told it can
       reply CANCEL. The card must not say "unlinked" when it is not. */
    unlinkPending: tmpl(
      'Not unlinked yet. Protected mode is on, so your Telegram chat keeps getting every alert until {{date}}, and then it stops. We told that chat, and it can reply CANCEL to keep its alerts.',
      ['date'],
    ),
    /* #3246 — the wait starts only once the chat being removed has
       received our message about it; Telegram did not take it yet, so
       there is no end time to state. */
    unlinkPendingUntold:
      'Not unlinked yet. Protected mode is on, so your Telegram chat keeps getting every alert. The wait before it stops starts only once that chat receives our message about it, and we keep trying to send it.',
    /* #3246 — this network was unlinked at once (protected mode is off
       here), but the same chat stays linked on networks where it is on. */
    unlinkedOthersPending: tmpl(
      'Unlinked on this network. On {{networks}} protected mode is on, so the chat keeps getting those alerts for the wait, and it can reply CANCEL there to keep them.',
      ['networks'],
    ),
    unlinkProtectionUnknown:
      'Nothing was changed: we could not check just now whether this wallet has protected mode on. Try again in a few minutes.',
    /* #3573 — the link status is the alert service's answer to a signed
       read, never what this browser remembers. A read it could not make
       says so; nothing is shown in its place. */
    linkStatusCheck: 'Check link status',
    linkStatusCheckAgain: 'Check again',
    linkStatusChecking: 'Checking…',
    linkStatusSignNote:
      'Checking asks your wallet to sign a free message, not a transaction: whether this wallet has Telegram alerts is yours to know, so the alert service answers only you.',
    linkStatusNotLinkedHere:
      'Not linked from this browser. This wallet may still be linked from another device: check the link status to see what the alert service holds.',
    linkStatusUnconfirmed:
      'This browser linked Telegram on this network earlier. That may have changed since (unlinked on another device, removed after protected mode’s wait), so check with the alert service to see whether it is still linked.',
    linkStatusLinked: tmpl(
      'Telegram is linked: the alert service sends this wallet’s alerts on this network to your chat. Checked {{date}}.',
      ['date'],
    ),
    linkStatusSince: tmpl('This chat has been linked since {{date}}.', ['date']),
    linkStatusSinceUnknown: 'The alert service gave no date for when this chat was linked.',
    linkStatusLinkedByTest:
      'The alert service accepted the test alert for your chat, so Telegram is linked on this network. Check the link status to see whether a removal or a chat change is waiting.',
    /* Which account or group the alerts go to, as the alert service's last
       handshake with that chat saw it. Shown only after the owner's signed
       status read. */
    linkStatusChatPrivate: tmpl('Linked Telegram account: {{label}}.', ['label']),
    linkStatusChatPrivateUnnamed: 'Linked to a private Telegram chat. Telegram sent no name for it.',
    linkStatusChatGroup: tmpl(
      'Linked Telegram group: {{label}}. Everyone in it can read this wallet’s alerts, so an alert phrase is not shown there.',
      ['label'],
    ),
    linkStatusChatGroupUnnamed:
      'Linked to a Telegram group. Everyone in it can read this wallet’s alerts, so an alert phrase is not shown there.',
    linkStatusChatUnknown:
      'This chat was linked before the alert service kept each chat’s name and type, so neither is known, and an alert phrase cannot be set for it.',
    linkStatusWrongAccount: 'Not the account you want? Unlink, then link again and send the code from that account.',
    linkStatusNotLinked: tmpl(
      'Telegram is not linked: the alert service holds no chat for this wallet on this network. Checked {{date}}.',
      ['date'],
    ),
    linkStatusRemovalPending: tmpl(
      'A removal is waiting. Protected mode is on, so this chat keeps getting every alert until {{date}}, and then it stops.',
      ['date'],
    ),
    linkStatusRemovalPendingUntold:
      'A removal is waiting. Protected mode is on, so this chat keeps getting every alert. The wait before it stops starts only once the chat receives our message about it.',
    linkStatusMovePending: tmpl(
      'A chat change is waiting. Protected mode is on, so alerts keep going to the current chat until {{date}}, and then they go to the new one.',
      ['date'],
    ),
    linkStatusMovePendingUntold:
      'A chat change is waiting. Protected mode is on, so alerts keep going to the current chat. The wait before they move starts only once the current chat receives our message about it.',
    linkStatusDue:
      'Its wait has ended; the alert service applies it on its next run, within a few minutes.',
    linkStatusUnavailable:
      'The alert service could not be reached for the Telegram link status.',
    linkStatusUnknown:
      'Whether Telegram is linked on this network is not known right now. Check again shortly; this browser’s own record is not shown in its place.',
    toggleRepayDue: 'Message me before an interest payment comes due',
    toggleRisky: 'Message me if my loan gets risky',
    riskyOffNote:
      'Even switched off, you’ll still be warned right before a loan would be liquidated.',
    advancedBands:
      'Risk thresholds (health factor): a message is sent when a loan crosses each level.',
    bandsInvalid:
      'The three levels must decrease — warn above alert, alert above critical, and critical above 1.00.',
    saved: 'Saved.',
    /* A change that means fewer alerts waits on a protected account, like
       removing its Telegram chat does. */
    waitingUntil: tmpl(
      'Protected mode is on, so a change that means fewer alerts takes effect on {{date}}. Until then you keep getting the alerts shown here. Anything else you changed is saved. A linked Telegram chat can also reply CANCEL to keep its alerts.',
      ['date'],
    ),
    waitingUntold:
      'Protected mode is on, so a change that means fewer alerts waits. The wait starts once your alert channel has our message about it, and until it ends you keep getting the alerts shown here. Anything else you changed is saved.',
    waitingPast: tmpl(
      'A change that means fewer alerts was due to take effect on {{date}}, unless it was cancelled. This page can’t tell which, so the switches here may differ from what the alert service has. Save your choice again to be sure.',
      ['date'],
    ),
    waitingKeep: 'Keep my alerts as they are now',
    waitingKept: 'No change to your alerts is waiting any more. The switches here show what the alert service has.',
    settingsProtectionUnknown:
      'Nothing was saved: the alert service could not check whether this wallet has protected mode on. Please try again in a little while.',
    // Rollout-window failure surfaced to the user when the agent can't
    // yet store a due-date-reminder opt-out (thrown, shown as the card's
    // error line).
    optoutUnavailable:
      'That switch can’t be saved right now — the alert service is being upgraded. Please try again in a little while.',
    // #2754 / #2753 — every save is signed, and the alert service accepts
    // each signed request once.
    signatureCheckUnavailable:
      'Your settings were not saved: the alert service could not check your signature just now. Please try again in a little while.',
    requestAlreadyUsed:
      'Your settings were not saved: that signature was already used. Save again to sign a new request.',
    // #3836 — every alert request names a key only this browser holds, and a
    // request a multi-signature wallet is still approving is kept here until
    // it is finished.
    requestUsedAgain:
      'Nothing was changed: that signed request was already used. Start again to sign a new one.',
    requestSuperseded:
      'Nothing was changed: a request for this change signed later was already applied. Start again if you still want this one.',
    requestCheckUnavailable:
      'Nothing was changed yet: the alert service could not check the signature just now. Finish the request again in a little while.',
    serviceUpgrading:
      'Nothing was saved: the alert service is being upgraded. Please try again in a little while.',
    multisigNote: tmpl(
      'Each request names a key held only by this browser, so only this browser can finish it. A wallet that needs approval from several owners has up to {{days}} days; after that the request expires and you start again.',
      ['days'],
    ),
    pendingTitle: 'A request is waiting for your wallet',
    pendingBody: tmpl(
      '{{action}}: started in this browser on {{started}}. Only this browser can finish it, until {{expires}}. Finishing asks your wallet for the same approval again, then sends it.',
      ['action', 'started', 'expires'],
    ),
    pendingFinish: 'Finish it',
    pendingDiscard: 'Discard it',
    pendingKindLink: 'Link Telegram',
    pendingKindUnlink: 'Unlink Telegram',
    pendingKindTest: 'Send a test alert',
    pendingKindSave: 'Save alert settings',
    awaitingOwners:
      'Waiting for the other owners of this wallet to approve the request. You can keep this page open, or close it and finish the request here later.',
    walletMovedWhileAwaiting:
      'Nothing was sent: the connected wallet or network changed while the approval was awaited. The request is kept; reconnect the same wallet on the same network to finish it.',
    pendingKindSetPhrase: 'Set the alert phrase',
    pendingKindClearPhrase: 'Remove the alert phrase',
    pendingKindStatus: 'Check the Telegram link',
    // #4888 — a kept request made under an older signed text: the service
    // would refuse it, so it is only discarded, never signed again.
    pendingObsolete:
      'This request was made with an older version of the message your wallet signs, so it can no longer be sent. An earlier attempt may or may not have taken effect: check the status shown on this card, then discard the request and start again if needed.',
    // #3346 — the alert phrase: a phrase only the owner knows, which our
    // Telegram messages to a private chat lead with. Telegram only.
    phraseTitle: 'Alert phrase',
    phraseBody:
      'Choose a short phrase only you know. Our Telegram messages to your private chat lead with it, so a message that lacks it, or shows a different one, is not from us.',
    phraseTelegramOnly: 'Your phrase appears on Telegram messages only. Push notifications never show it.',
    phraseRules:
      '3 to 32 characters: letters, numbers, spaces and simple punctuation. No links, and no "/", ":" or "@".',
    phraseLabel: 'Your alert phrase',
    phraseSetButton: 'Set phrase',
    phraseChangeButton: 'Change phrase',
    phraseClearButton: 'Remove phrase',
    phraseStatusSet: tmpl('A phrase is set (since {{date}}).', ['date']),
    phraseStatusNone: 'No phrase is set.',
    phraseStatusUnknown: 'We could not check just now whether a phrase is set.',
    phraseSignNote:
      'Your wallet signs a free message naming one fingerprint of the phrase and its marker, never either of them. It is not a transaction.',
    phraseSaved:
      'Saved for every network. Your private Telegram chat gets a message stating the phrase, and our messages there lead with it from then on.',
    phraseCleared: 'Removed on every network. Your private Telegram chat is told, and our messages there no longer lead with a phrase.',
    phraseGroupNote:
      'A group chat is linked too. Groups are never shown your phrase, so messages there do not carry it.',
    phraseLinkFirst: 'Nothing was changed: link a private Telegram chat first (for a contract wallet, on this network). The phrase is confirmed there.',
    phraseTooShort: 'That phrase is too short: use at least 3 characters.',
    phraseTooLong: 'That phrase is too long: use at most 32 characters.',
    phraseBadCharacters:
      'That phrase has a character we do not accept: use letters, numbers, spaces and simple punctuation, with no links.',
    phraseNotNormalised: 'Remove the spaces at the start or end of the phrase, then try again.',
    phraseInvalid: 'That phrase cannot be used. Check the rules under the field and try again.',
    phraseMismatch:
      'That phrase and marker are not the pair this request was signed for. Type the same phrase and pick the same marker, or discard the request and start again.',
    phraseRetype: 'Type the phrase and pick the marker again to finish this request: this browser keeps neither.',
    // #4888 — the recognition marker: an emoji from a fixed list shown beside
    // the phrase on Telegram. A recognition aid, never proof.
    markerTitle: 'Marker beside the phrase (optional)',
    markerBody:
      'Pick an emoji to show beside your phrase on our Telegram messages, so you can spot them at a glance. It only helps you recognise them: never treat it as proof that a message is from us.',
    markerRepick:
      'Setting the phrase sets the marker too, so pick it each time you change the phrase. We never show which marker you picked.',
    markerNone: 'No marker',
    phraseStatusMarkerSet: 'A marker is set beside it.',
    phraseStatusMarkerNone: 'No marker is set beside it.',
    phraseScopeNote:
      'Signed with your wallet’s own key, the phrase applies on every network. A contract wallet’s approval covers only the network it is given on, so such a wallet sets the phrase on each network separately.',
    phraseStatusSetAll: tmpl('A phrase is set for every network (since {{date}}).', ['date']),
    phraseStatusSetNetwork: tmpl('A phrase is set for {{network}} only (since {{date}}).', [
      'network',
      'date',
    ]),
    phraseSavedNetwork: tmpl(
      'Saved for {{network}} only: a contract wallet’s approval covers the network it was given on. Your private Telegram chat linked on {{network}} gets a message stating the phrase, and our messages about {{network}} lead with it from then on.',
      ['network'],
    ),
    phraseClearedNetwork: tmpl('Removed for {{network}} only. Your private Telegram chat linked there is told.', ['network']),
    phraseOtherNetworks:
      'Telegram is linked on other networks too. To use a phrase there, switch to each one and set it again: one approval each, and you type the phrase again, since nothing is kept.',
    phraseSwitchTo: tmpl('Switch to {{network}}', ['network']),
    pushTitle: 'Prefer app push instead?',
    pushBody:
      'The same alerts are published to Vaipakam’s Push Protocol channel — subscribe there with your wallet and any Push-compatible app delivers them.',
    pushEnable: 'Enable Push delivery',
    pushEnabled: 'Push delivery is on for this wallet.',
    pushButton: 'Open the Push channel',
    // #2251 — the Push option is offered only when the alert service says it
    // can send; every other state is stated rather than hidden.
    pushChecking: 'Checking whether Push alerts can be sent right now…',
    // The service does not offer Push alerts (its own answer, a choice and
    // not a fault).
    pushNotOfferedTitle: 'Push alerts',
    pushNotOffered: 'Push alerts aren’t offered yet. Telegram carries the same alerts, free.',
    pushNotOfferedKept:
      'The Push choice you made earlier for this wallet is kept, but nothing is sent on Push for now.',
    pushNotOfferedLink: 'Link Telegram to be told outside this app: until then, alerts reach you only here.',
    pushUnavailable:
      'Push can’t be switched on right now: this deployment can’t send Push payment reminders at the moment.',
    // Codex #2665 r1 — the readiness answer covers the payment-reminder
    // sender only; the risky-loan warnings have their own sender.
    pushScopeAgent:
      'This check covers payment reminders. Warnings when a loan gets risky are sent separately, and this page can’t confirm those reach Push — keep another alert channel on for them.',
    pushUnknown:
      'We couldn’t check whether Push alerts can be sent right now, so the option is switched off. Please try again later.',
    pushKeptNote:
      'The Push choice you made earlier for this wallet is kept, and alerts resume on Push once sending is back.',
    pushNotSaved:
      'Your other settings were saved, but Push wasn’t switched on: this deployment can’t send Push payment reminders right now.',
    // #2723 — paid Push billing consent. Every figure is read from the
    // chain on the network named; whether anything charges the fee is the
    // alert service's own answer, and the card says which it is.
    paidTitle: 'Paid Push alerts',
    paidFee: tmpl(
      'On {{chain}}, paid Push alerts cost {{fee}} VPFI per loan side. The fee is paid from the free VPFI in your vault to the protocol, at most once for each loan you’re on, on the first paid Push alert about it. It is charged to the wallet that holds that side’s position when the alert goes out. Telegram alerts are always free.',
      ['chain', 'fee'],
    ),
    paidBilled: tmpl('The alert service charges this fee for paid Push alerts on {{chain}}.', [
      'chain',
    ]),
    paidNotBilled: tmpl(
      'The alert service doesn’t charge this fee on {{chain}} right now, so there’s nothing to agree to.',
      ['chain'],
    ),
    paidBilledUnknown: tmpl(
      'We couldn’t check whether paid Push alerts are billed on {{chain}}, so agreeing to pay isn’t offered right now.',
      ['chain'],
    ),
    paidConsentNone: tmpl(
      'You haven’t agreed to pay this fee on {{chain}}, so it can’t be charged to you.',
      ['chain'],
    ),
    paidConsentCovers: tmpl(
      'You’ve agreed to pay up to {{cap}} VPFI per loan side on {{chain}}. That covers the current fee.',
      ['cap', 'chain'],
    ),
    paidConsentBelow: tmpl(
      'You’ve agreed to pay up to {{cap}} VPFI per loan side on {{chain}}. That’s less than the current fee, so it can’t be charged to you unless you agree to the new fee.',
      ['cap', 'chain'],
    ),
    paidRaiseNote:
      'You can’t be charged more than the most you agreed to pay. If the fee rises above that amount, it can’t be charged to you until you agree to the new fee.',
    paidAgree: tmpl('Agree to pay up to {{fee}} VPFI per loan side', ['fee']),
    paidWithdraw: 'Withdraw my agreement',
    paidWithdrawNote:
      'You can withdraw it at any time, even while the protocol is paused. A fee already charged for a loan isn’t refunded.',
    paidLowVault: tmpl(
      'Your vault holds {{free}} free VPFI, less than the {{fee}} VPFI fee, so a paid Push alert can’t be charged until you add VPFI to your vault.',
      ['free', 'fee'],
    ),
    paidReadFailed:
      'We couldn’t read your paid Push agreement from the chain. Please try again later.',
    paidStale: tmpl(
      'We couldn’t refresh this from {{chain}}. The fee and your agreement below are from the last successful read and may be out of date, so agreeing is paused until a read succeeds. You can still withdraw.',
      ['chain'],
    ),
    paidStaleLegacy: tmpl(
      'We couldn’t refresh this from {{chain}}. What’s shown below is from the last successful read and may be out of date.',
      ['chain'],
    ),
    paidPredatesConsent: tmpl(
      '{{chain}}’s contracts are an older version without the paid Push agreement, so you can’t agree to pay or withdraw an agreement here.',
      ['chain'],
    ),
    paidPredatesBillable:
      'Separately from the alert service, this contract version lets the protocol’s billing role charge the fee directly, and it may not check for an agreement before it does.',
    paidPredatesNotBillable: tmpl(
      'This version has no billing call either, so the fee can’t be charged on {{chain}}.',
      ['chain'],
    ),
    paidPredatesBillingUnknown: 'We couldn’t check whether this version can charge the fee.',
    paidAgreed: tmpl('Saved: you’ve agreed to pay up to {{fee}} VPFI per loan side on {{chain}}.', [
      'fee',
      'chain',
    ]),
    paidWithdrawn: tmpl('Withdrawn: paid Push fees can’t be charged to you on {{chain}}.', ['chain']),
    loanNudge: 'Want a Telegram warning if this loan gets risky? Set up alerts in Settings.',
  },
  notifications: {
    // The in-app inbox (#1213). Free, wallet-native — the same events the
    // paid Telegram/Push channels deliver, shown right here without any
    // setup. Naive-user wording: outcomes, not event names.
    bellLabel: 'Notifications',
    title: 'Notifications',
    // Shown while the first page is still loading.
    loading: 'Loading your notifications…',
    // Shown when a wallet is connected but the inbox is empty.
    empty: 'Nothing yet. Updates about your loans show up here.',
    // Indexer unavailable — honest, matches the app-wide "cache not oracle"
    // posture (never a fake empty).
    unavailable: 'Couldn’t load your notifications just now. They’ll be here when the connection is back.',
    connectFirst: 'Connect your wallet to see updates about your loans.',
    // Shown UNDER the headline on a row the platform derived by checking
    // its own records against the chain, rather than from an announcement
    // it saw (#2101). Two things it must say and one it must not: the
    // outcome was DISCOVERED, and WHEN it happened is not known — but not
    // that anything is wrong, because nothing is. Without it a correction
    // is displayed exactly like an announcement, which presents a discovery
    // about something months old as news of the moment (#2190 r5).
    // It sits BESIDE the loan reference, never instead of it (#2190 r7
    // `4008016663`). The headlines are generic by design — "A loan
    // defaulted" — so a correction that replaced the reference left two
    // corrections rendering identically, with no way to tell which
    // position had ended without opening each one. The reference line
    // already carries the tap affordance, so this says only the two
    // things the reference cannot.
    correctionNote: 'We found this by checking — we can’t tell when it happened.',
    // #5123 — a row of an account the connected wallet manages. The headline
    // says "your loan"; this names whose it is.
    managedAccount: tmpl('For account {{account}}, which you manage', ['account']),
    managedReward: tmpl('Reward #{{entryId}} of that account', ['entryId']),
    managedUnread:
      'We couldn’t read the notifications of the accounts you manage, so some may be missing here. Please try again in a moment.',
    // #3744 — a loan's opening told to the loan record's party when another
    // wallet holds the side (an offer token that changed hands before the
    // fill): what that wallet's vault did, and that it does not hold the side.
    openedRecordLender: 'A loan opened from your offer, lent from your vault. Another wallet holds the lender side.',
    openedRecordBorrower: 'A loan opened from your offer, with its collateral locked in your vault. Another wallet holds the borrower side and received the principal.',
    // The row's headline, by outcome kind. Each row deep-links to the
    // position, which re-verifies the exact state on chain.
    line: {
      loan_matched: 'Your loan is now active.',
      partial_repay: 'A repayment came in on your loan.',
      loan_repaid: 'A loan was fully repaid — see what you can claim.',
      loan_defaulted: 'A loan defaulted — see what you can claim.',
      internal_matched: 'A loan of yours closed by matching — see what you can claim.',
      // #2101 — a loan a CORRECTION found already over, where the chain can
      // say THAT it ended and not HOW: a repayment, a default and a forced
      // sale all reach the same on-chain state. Every other outcome line
      // above names a cause, so none of them can carry this one without
      // asserting something nobody established. It always appears above the
      // correction note, which supplies the rest of the honesty.
      //
      // NO CLAIM CTA, unlike the three lines above (#2190 r10
      // `4008939656`). The claim route selects only `repaid` / `defaulted` /
      // `liquidated` / `internal_matched`, so a `settled` loan NEVER has a
      // claim — and that is by design rather than by omission: the prepay
      // fill distributes everything atomically, which is why
      // `claimAsBorrower` rejects `Settled`. That same
      // route is how this line actually reaches anyone — it UNLOCKS the
      // borrower NFT rather than burning it, so `ownerOf` still resolves —
      // so the one case that renders this row is exactly the case with
      // nothing to claim. It points at the position instead, matching the
      // calendar lines below.
      loan_ended: 'A loan of yours ended — open it to see where it stands.',
      // Calendar rows (#1213 PR 2) — time-derived reminders from the
      // indexer's cron sweep, covering illiquid loans too. Each line must
      // stay TRUE FOREVER as an inbox history entry (Codex #1298 r1+r2):
      // every reminder states the fact AS OF the notice ("was …") and
      // points at the position page — the authority for the loan's live
      // state — so a loan extended/repaid/closed after the row was minted
      // can't be misrepresented by old inbox history.
      maturity_7d: 'A loan was a week from its due date — open it to see where it stands.',
      maturity_1d: 'A loan was a day from its due date — open it to see where it stands.',
      grace_entered: 'A loan went past its due date — open it to see where it stands.',
      // #2463 follow-up — stated as of the notice, like the rows above: the
      // grace window closing is a fact that stays true; whether the loan was
      // then closed out is the position page's to say.
      grace_ended: 'A loan’s grace period ended — open it to see where it stands.',
      // HF-band rows (#1213 PR 2b) — the keeper's loan-health crossings.
      // Same durable-history rule: each states the dip AS OF the notice
      // ("dipped") and defers the live number to the position page.
      hf_warn: 'A loan’s health dipped below 1.5 — open it to see where it stands.',
      hf_alert: 'A loan’s health dipped below 1.2 — open it to see where it stands.',
      hf_critical:
        'A loan’s health dipped below 1.05, close to the 1.0 liquidation line — open it to act.',
      // RL-3 claim horizon (#1956) — the free pre-expiry notice, addressed to
      // the reward's owner. A usage reward that stays unclaimed for the full
      // claim window returns to the rewards programme; the last call names the
      // place to act, and the outcome line says plainly what happened.
      reward_final_notice:
        'One of your interaction rewards has entered its final notice period — claim it in the Claim Center before it returns to the rewards programme.',
      // Filed from `RewardEntryExpiryBegun` — the FIRST value-bearing chunk, not
      // the terminal `RewardEntryExpired`: the right to claim is gone, but a
      // long entry's later chunks can still be deferred, so the line says the
      // return has BEGUN, never that it completed (Codex #2489 r14).
      reward_expired:
        'An unclaimed interaction reward of yours reached the end of its claim window; its return to the rewards programme has begun and it can no longer be claimed.',
      // #3719 — the platform's own record of a step the user took, built
      // from the chain event, so the true terms reach the user whichever
      // website was used. The detail lines under the headline state each
      // figure the event carries and say plainly what it does not.
      offer_terms: 'The platform’s record of an offer of yours. Check these terms.',
      slot_terms: 'The platform’s record of rate terms on one of your lending slots.',
      protection_lowered: 'A step on your account lowered its protection.',
      protection_changed: 'Who controls your protected account changed.',
      // #4890 — one step of a change on a protected account.
      protection_step: 'A change on your protected account.',
      // #3808 — a protected account's delayed gather into a borrowing.
      borrowing_gather: 'A loan of yours is scheduled to join a borrowing.',
      // #4534 step 3b — the refill of a borrowing's collateral reserve.
      refill_rule_set: 'A refill rule was signed for one of your reserves.',
      reserve_refilled: 'Your reserve was refilled from your vault’s free balance.',
      refill_skipped: 'A refill of your reserve was due but did not run.',
      refill_rule_ended: 'The platform ended the refill rule on one of your reserves.',
      // #4192 — an open loan's terms. Each states what happened then; where
      // the loan or an agreement stands now is the loan page's to say.
      loan_extended: 'A loan was extended within the limits set for it — open it to see where it stands.',
      loan_terms_agreed: 'The terms of a loan changed, as both sides agreed — open it to see where it stands.',
      loan_change_proposed: 'The other side of a loan agreed to new terms for it — open it to see where it stands.',
      loan_change_withdrawn: 'The other side of a loan took back its agreement to new terms — open it to see where it stands.',
      // #3640 — anyone started the last sale of the loan's collateral; the
      // price, and whether it can still be repaid, stand on the loan page.
      last_sale_started: 'The collateral of a loan of yours went on its last sale: a price source it needs has ended — open the loan to see where it stands.',
      // #3334 — anyone started the sale of the loan's NFT collateral. The
      // price falls with time, so it stands on the loan page, never here.
      nft_sale_started: 'The NFT that secures an overdue loan of yours went on sale. The loan can still be repaid in full until a buyer pays — open it to see where it stands.',
      // Fallback for any future kind the client doesn't know yet.
      generic: 'There’s an update on your loan.',
    } as Record<string, string>,
    // #4192 — the terms a loan-change row states, from its event.
    loanChange: {
      rateMoved: tmpl('Rate: {{from}}% to {{to}}% a year', ['from', 'to']),
      rateKept: tmpl('Rate: {{pct}}% a year, unchanged', ['pct']),
      dueKept: 'Due date: unchanged',
      daysAdded: tmpl('Days added to the due date: {{n}}', ['n']),
      newTerm: tmpl('New term: {{days}} days, counted from {{date}}', ['days', 'date']),
      countsFrom: tmpl('The agreement counts from: {{time}}', ['time']),
      standsUntil: tmpl('It can stand until: {{time}}', ['time']),
    },
    // #3719 — the facts a terms row states, one line each. Amounts and
    // assets are the event's own; a fact the event does not carry is said
    // to be not stated, never filled in from elsewhere.
    terms: {
      amount: tmpl('Amount: {{value}}', ['value']),
      amountRange: tmpl('Amount: {{min}} to {{max}}', ['min', 'max']),
      collateral: tmpl('Collateral: {{value}}', ['value']),
      collateralRange: tmpl('Collateral: {{min}} to {{max}}', ['min', 'max']),
      rate: tmpl('Rate: {{pct}}% a year', ['pct']),
      rateRange: tmpl('Rate: {{min}}% to {{max}}% a year', ['min', 'max']),
      rateFromLink: tmpl('Rate: {{pct}}% a year, set by a rate link', ['pct']),
      linkReference: tmpl('Rate link: the floating rate reference, {{margin}}', ['margin']),
      linkTermAverage: tmpl('Rate link: the term average of the floating rate, {{margin}}', ['margin']),
      linkUnknown: tmpl('Rate link: a kind this app does not recognise ({{kind}})', ['kind']),
      term: tmpl('Term: {{days}} days', ['days']),
      due: tmpl('Due: {{date}}', ['date']),
      slot: tmpl('Lending slot {{slot}}: {{lend}} against {{coll}}', ['slot', 'lend', 'coll']),
      offerRef: tmpl('Offer #{{offerId}}', ['offerId']),
      integrator: tmpl('Through integrator {{id}}', ['id']),
      noIntegrator: 'No integrator named.',
      // The warnings flags, by the #3719 table: 0 pair consent, 1 far
      // above, 2 far below, 3 concentration.
      warnPairConsent: 'Warning accepted: an illiquid or unusual pair consent was used.',
      warnFarAbove: 'Warning accepted: the fixed rate was far above the term average.',
      warnFarBelow: 'Warning accepted: the fixed rate was far below the term average.',
      warnConcentration: 'Warning accepted: the collateral was at or above the concentration caution level.',
      warnOther: tmpl('A warning this build does not know was recorded (flag {{bit}}).', ['bit']),
      editNotStated: 'This edit does not name the assets or the term, so its amounts are not shown here.',
      // A lending slot's longest term, the one its rate warnings are judged at.
      slotTerm: tmpl('Longest term: {{days}} days', ['days']),
      // #4537 — a basket: one line per asset, with the caps and line that govern it.
      slotBasket: tmpl('Basket lending slot {{slot}}: {{lend}}', ['slot', 'lend']),
      slotMinRate: tmpl('Lowest rate: {{pct}}% a year', ['pct']),
      legAccepted: tmpl('Accepted collateral: {{asset}}', ['asset']),
      legCounts: tmpl('counts at up to {{pct}}% of its value', ['pct']),
      legLenderCap: tmpl('the lender’s cap: {{pct}}% of its value', ['pct']),
      legMinLine: tmpl('the borrower’s lowest accepted liquidation line: {{pct}}%', ['pct']),
      collateralNotStated: 'Collateral: a basket, but the assets in it are not stated here.',
      nft: tmpl('NFT {{addr}}', ['addr']),
      // An NFT leg: the collection, its token id, and an ERC-1155's quantity.
      nftToken: tmpl('NFT {{addr}} #{{tokenId}}', ['addr', 'tokenId']),
      nftQuantity: tmpl('{{nft}}, quantity {{count}}', ['nft', 'count']),
      nftQuantityNotStated: tmpl('{{nft}}, quantity not stated', ['nft']),
      // An NFT rental lends the NFT and charges a daily fee in a payment token.
      rented: tmpl('Rented: {{nft}}', ['nft']),
      dailyFee: tmpl('Daily fee: {{value}}', ['value']),
      dailyFeeRange: tmpl('Daily fee: {{min}} to {{max}}', ['min', 'max']),
      // A token named but its decimals not known yet (loading, or the read
      // failed): the amount is not shown, never in base units.
      amountUnread: tmpl('Amount: not shown, because this app has not read the decimals of token {{asset}}.', ['asset']),
      dailyFeeUnread: tmpl('Daily fee: not shown, because this app has not read the decimals of token {{asset}}.', ['asset']),
      collateralUnread: tmpl('Collateral: not shown, because this app has not read the decimals of token {{asset}}.', ['asset']),
      dailyFeeNotStated: 'This event does not name the token the daily fee is paid in, so the fee is not shown here.',
      notYou: 'Not you? Review your account in Settings now.',
    },
    // #4534 step 3b — the figures under a reserve refill's row, from the
    // event. Limits, reasons and what bound the amount are the refill card's
    // own words (`reserveRefill`).
    refill: {
      borrowing: tmpl('Borrowing #{{id}}', ['id']),
      amount: tmpl('Set aside: {{value}}', ['value']),
      reserved: tmpl('In the reserve after it: {{value}}', ['value']),
      nothingLeft: 'Nothing left your vault.',
      nextAt: tmpl('It could run again from {{when}}.', ['when']),
      endedNoMore: 'No more refills run under that rule.',
      ruleNotYou: 'If you did not sign this rule, end it on the loan’s page and check your account’s settings.',
    },
    // #3808 — the delayed gather's row: which loan, which borrowing, what it
    // switches on, when it takes effect, and its cancel while it waits.
    gather: {
      gloss: 'A borrowing is your loans on one pair, managed as one.',
      borrowing: tmpl('It joins borrowing #{{id}}.', ['id']),
      effective: tmpl(
        'It can take effect from {{when}}, once the change is completed. Until it joins, you can cancel it.',
        ['when'],
      ),
      joined: tmpl('It joined the borrowing on {{when}}.', ['when']),
      cancelled: tmpl('It was cancelled on {{when}}.', ['when']),
      cancelledBy: tmpl('Cancelled by {{addr}}.', ['addr']),
      cancelledByLock: tmpl(
        'It was cancelled on {{when}}, when your protected vault was locked or replaced. A lock cancels every change still waiting; the loan stays as it was.',
        ['when'],
      ),
      cancelledByLockUndated:
        'It was cancelled when your protected vault was locked or replaced. A lock cancels every change still waiting; the loan stays as it was.',
      replaced: 'A later change for this loan replaced it.',
      setBy: tmpl('Scheduled by {{addr}}.', ['addr']),
      switchesOn: 'When it joins, these settings of the borrowing act on this loan:',
      exit: 'its exit instruction, which sells collateral to repay before liquidation',
      topUp: 'collateral top-ups from the reserve',
      payInterest: 'interest paid from the reserve',
      repayAtDue: 'repayment from the reserve when the loan falls due',
      extend: 'automatic extension within the borrowing’s limits',
      noSettings: 'The borrowing carries no settings now.',
      settingsLoading: 'Reading the borrowing’s settings…',
      settingsUnread: 'We couldn’t read the borrowing’s settings right now.',
      stillWaiting: 'Still waiting on chain.',
      notWaiting: 'It is no longer waiting on chain; this record updates once the indexer reads the change.',
      waitUnread: 'We couldn’t check on chain whether it is still waiting.',
      cancel: 'Cancel this change',
      cancelling: 'Cancelling…',
      cancelledNow: 'Cancelled. The loan will not join the borrowing.',
    },
    // #3719 — each protection-lowering step, as the row's detail line.
    protection: {
      illiquid_pair_consent: tmpl('You consented to the illiquid pair {{lend}} against {{coll}}, usable from {{when}}.', [
        'lend',
        'coll',
        'when',
      ]),
      asset_access_raised: tmpl('Your asset access was raised from level {{from}} to level {{to}}, in effect from {{when}}.', [
        'from',
        'to',
        'when',
      ]),
      nft_protection_off: 'NFT protection was switched off.',
      protected_mode_off: 'Protected mode is off on your account.',
      keeper_access_on: 'Keeper access was switched on.',
      keeper_actions_added: tmpl('Keeper {{keeper}} was given more actions.', ['keeper']),
      loan_keeper_on: tmpl('Keeper {{keeper}} was enabled on loan #{{loanId}}.', ['keeper', 'loanId']),
      offer_keeper_on: tmpl('Keeper {{keeper}} was enabled on offer #{{offerId}}.', ['keeper', 'offerId']),
      position_approval: tmpl('{{who}} was approved to move position token #{{tokenId}}.', ['who', 'tokenId']),
      position_approval_all: tmpl('{{who}} was approved to move all your position tokens.', ['who']),
      unknown: 'A protection step this app does not recognise.',
      // A protected account's role change (the vault's own record).
      roleAdded: tmpl('{{role}} added: {{added}}.', ['role', 'added']),
      roleReplaced: tmpl('{{role}} changed from {{from}} to {{to}}.', ['role', 'from', 'to']),
      roleRemoved: tmpl('{{role}} removed: {{removed}}.', ['role', 'removed']),
      roleNames: {
        owner: 'Owner',
        signer: 'Signer',
        recovery_nominee: 'Recovery nominee',
        recovery_address: 'Recovery address',
        unknown: tmpl('A role this app does not recognise ({{role}})', ['role']),
      },
    },
    // #4890 — one step of a change on a protected account, as the one
    // classifier names it. A requested step states when it applies NO
    // EARLIER than and never that it is in force: a cancel, a lock or
    // another step can end it first.
    protectionStep: {
      what: {
        signerAdd: 'Adding a signer',
        signerRemove: 'Removing a signer',
        signerChange: 'A signer change',
        allowlistAdd: 'Adding a payout address',
        allowlistRemove: 'Removing a payout address',
        delayLower: 'Lowering the protection delay',
        delaySet: 'Setting the protection delay',
        protectionOff: 'Switching protected mode off',
        protectionOn: 'Switching protected mode on',
        unlock: 'Unlocking the account',
        positionUnlock: 'Unlocking your position NFTs',
        ownLimit: 'Changing your own withdrawal limit',
        trustedAdd: 'Naming a trusted address',
        trustedRemove: 'Removing a trusted address',
        lock: 'Locking the account',
        cosignOff: 'Switching co-signing off',
        recoveryAddress: 'Setting the recovery address',
        recoveryClear: 'Clearing the recovery address',
        claimSetting: 'Changing the recovery claim setting',
        claimSettingOff: 'Switching the recovery claim off',
        recoveryClaim: 'A recovery claim on the account',
        clawback: 'Clawing the account back to its recovery address',
        positionMove: 'Moving positions out of the account',
        replacement: 'Replacing the account owner',
        replacementDelay: 'Changing the owner replacement delay',
        readyTopUp: 'Adding to the Ready balance',
        readyIdle: 'Changing the Ready idle period',
        readyIdleSet: 'Setting the Ready idle period',
        exitLoosen: 'Loosening an exit instruction',
        payout: 'A payout from the account',
        payoutPart: 'Part of a payout from the account',
        gather: 'Adding a loan to a borrowing',
        riskTier: 'Raising the asset access level',
        pairConsent: 'An illiquid pair consent',
        pairConsentOff: 'Withdrawing an illiquid pair consent',
        role: 'A role change',
        unknown: 'A protection change this app does not recognise',
      } as Record<string, string>,
      requested: tmpl(
        '{{what}}: requested. It applies no earlier than {{when}}, and only if nothing cancels or ends it first. Check your account before then.',
        ['what', 'when'],
      ),
      requestedWaiting: tmpl('{{what}}: requested. It waits for a step other than time, such as approvals.', ['what']),
      replaced: tmpl('{{what}}: requested again, in place of the earlier request.', ['what']),
      cancelled: tmpl('{{what}}: cancelled.', ['what']),
      removed: tmpl('{{what}}: ended without taking effect.', ['what']),
      completed: tmpl('{{what}}: took effect.', ['what']),
      address: tmpl('Address: {{addr}}', ['addr']),
      // #4890 — the addresses a step names, each with what it is.
      lendAsset: tmpl('Lending asset: {{addr}}', ['addr']),
      collateralAsset: tmpl('Collateral asset: {{addr}}', ['addr']),
      newHolder: tmpl('New holder: {{addr}}', ['addr']),
      previousHolder: tmpl('Previous holder: {{addr}}', ['addr']),
      delay: tmpl('Delay: {{span}}', ['span']),
      idlePeriod: tmpl('Idle period: {{span}}', ['span']),
      // A Ready idle period of 0 (#4890): the Ready balance never expires.
      idleNoExpiry: 'Idle period: none, the Ready balance does not expire',
      // The recovery claim's wait (#4890).
      claimWait: tmpl('Claim wait: {{span}}', ['span']),
      // A replacement delay of 0 (#4890): unset, so the payout delay applies.
      payoutDelayApplies: 'Delay: none set, the account’s payout delay applies',
      amount: tmpl('Amount: {{value}}', ['value']),
      amountUnread: tmpl('Amount: not read yet (token {{asset}})', ['asset']),
      borrowing: tmpl('Borrowing #{{id}}', ['id']),
      payoutRef: tmpl('Payout #{{id}}', ['id']),
      loan: tmpl('Loan #{{id}}', ['id']),
      riskLevel: tmpl('New asset access level: {{level}}', ['level']),
      roleName: {
        owner: 'Role: owner',
        signer: 'Role: signer',
        // Role 2: the nominee of an owner replacement, never the recovery address.
        ownerNominee: 'Role: proposed new owner',
        recoveryAddress: 'Role: recovery address',
      },
      roleUnknown: tmpl('Role: code {{code}}, not one this app knows', ['code']),
      // #4890 — what an exit instruction loosening sets, as its event states it.
      exitClose: 'Sale: close the borrowing, selling the least collateral that repays it',
      exitReduce: tmpl('Sale: reduce, selling the least collateral that brings the health factor back to {{hf}}', ['hf']),
      exitReduceNoTarget: 'Sale: reduce, selling part of the collateral',
      exitFormUnknown: tmpl('Sale: form code {{code}}, not one this app knows', ['code']),
      exitLevel: tmpl('Runs when the health factor is below {{hf}}', ['hf']),
      exitTolerance: tmpl('Price tolerance: up to {{pct}}% below the oracle value', ['pct']),
      exitFastOn: 'In a fast-moving market: sells without waiting for calm',
      exitFastOff: 'In a fast-moving market: waits for calm before selling',
      exitNotStated: 'Settings: this record does not state them',
      untilClaimLapses: tmpl("The claim lapses at {{when}}: if it has not run by then, it is void", ['when']),
      untilNewClaimFrom: tmpl("A new claim can be asked from {{when}}", ['when']),
      untilCooldownEnds: tmpl("Changes that loosen the account's protection are refused until {{when}}", ['when']),
      // #4890 — what a payout moves, as its event states it. The amount the
      // event records, what the recipient measurably received and what
      // stays queued are three figures, never folded into one.
      payoutRecorded: tmpl('Amount: {{value}}', ['value']),
      payoutReceived: tmpl('Received by the recipient: {{value}}', ['value']),
      payoutRemaining: tmpl('Still queued: {{value}}', ['value']),
      payoutUnread: tmpl('not shown, this app has not read the token {{asset}}', ['asset']),
      payoutNft: tmpl('NFT {{asset}}, token #{{id}}', ['asset', 'id']),
      payoutQuantity: tmpl('Quantity: {{n}}', ['n']),
      payoutCancelled: 'The payout’s asset stays in your vault. The cancel record names no amount.',
      payoutNotStated: 'Amount: this record does not state it.',
      by: tmpl('Done by: {{who}}', ['who']),
    },
    // #3719 — asked once per wallet when the inbox holds a step above a
    // small value and this device shows no linked channel. Never blocks.
    linkPrompt: {
      body: 'These notes can also reach you on Telegram while this site is closed. This device shows no linked channel.',
      cta: 'Link a channel in Settings',
      dismiss: 'Not now',
    },
    // Secondary line — shown only for a loan-linked (tappable) row.
    loanRef: tmpl(`Loan #{{loanId}} · tap to view`, ['loanId']),
    // Secondary line for a reward-entry row (RL-3) — it opens the Claim Center.
    rewardRef: tmpl(`Reward #{{entryId}} · tap to open the Claim Center`, ['entryId']),
    unreadBadgeTitle: tmpl('{{count}} unread notifications', ['count'], {
      one: '1 unread notification',
    }),
  },
  errorBoundary: {
    detailAria: 'Error detail',
    glosses: {
      '185': 'Maximum update depth exceeded — a component is updating state on every render. This is an infinite render loop.',
      '300': 'Rendered fewer hooks than expected — a hook was skipped by a conditional return.',
      '301': 'Too many re-renders — a state setter is being called during render.',
      '310': 'Rules of Hooks violation — a hook was called conditionally or out of order.',
      '321': 'Invalid hook call — hooks can only run inside a React function component.',
      '418': 'Hydration mismatch — server and client rendered different markup.',
    },
    title: 'Something went wrong on this page',
    body:
      'The page hit an unexpected error and stopped rendering. Your funds and on-chain positions are unaffected — this is a display-side fault, and a transaction you just signed may still have gone through (check My positions after reloading). Reloading usually clears it.',
    reload: 'Reload page',
    home: 'Back to Home',
  },

  /** #1028 item 4 — the Support drawer: connection health + report a
   *  problem. Statuses are honest and next-step-shaped; the report
   *  never carries the full wallet address. */
  diagnostics: {
    open: 'Support and connection check',
    title: 'Support',
    lede:
      'A quick health check of the connections this app depends on, and a way to report a problem.',
    close: 'Close',
    network: 'Network',
    wallet: 'Wallet',
    walletNotConnected: 'Not connected',
    rpc: 'Blockchain connection',
    rpcOk: tmpl(`Working — latest block {{block}}`, ['block']),
    rpcChecking: 'Checking…',
    rpcFailing:
      'Not responding — the app can’t reach the blockchain right now. Reloading, or switching networks and back, often clears it.',
    indexer: 'Market data cache',
    indexerOk: tmpl(`Up to date (refreshed {{age}} ago)`, ['age']),
    indexerStale: tmpl(

        `Running behind (last refreshed {{age}} ago) — market lists may lag; your own positions still load directly from the chain.`,

        ['age'],

      ),
    indexerUnreachable:
      'Unreachable right now — market lists may not load until it recovers. Your own positions still load directly from the chain.',
    indexerNoCursor:
      'Reachable, but no data has been recorded for this network yet — it will fill as activity arrives.',
    // #3733 — the indexer's own replay statement outranks the cursor's age.
    indexerRebuilding:
      'Rebuilding this network’s records — market lists may be incomplete until it catches up. Your own positions still load directly from the chain.',
    indexerBehindBlocks: tmpl(
      `Running behind by {{blocks}} blocks — market lists may lag; your own positions still load directly from the chain.`,
      ['blocks'],
    ),
    indexerReplayUnknown: tmpl(
      `Refreshed {{age}} ago, but it did not say whether it is rebuilding, so market lists may be incomplete.`,
      ['age'],
    ),
    indexerNotConfigured:
      'Not configured on this build — market lists can’t load here. Your own positions still load directly from the chain.',
    networkUnsupported: tmpl(
      `Wallet is on an unsupported network (chain id {{walletChainId}}) — data shown comes from {{readName}} ({{readChainId}}). Switch networks to transact.`,
      ['walletChainId', 'readName', 'readChainId'],
    ),
    build: 'App version',
    lastErrorTitle: 'Last error on this device',
    noError: 'No errors recorded in this session.',
    report: 'Report an issue on GitHub',
    reportHint:
      'Opens a pre-filled GitHub issue with the details above and the last recorded error. Your full wallet address is never included.',
    copyDetails: 'Copy details',
    copied: 'Copied.',
    // #2023 — the clipboard can refuse, and it used to refuse in silence.
    // The sentence names the remedy that is already on screen rather than
    // just reporting the failure.
    copyFailed:
      'This browser would not let the app use the clipboard. The full report is below — select it to copy it by hand.',
    showReport: 'Show full report',
    hideReport: 'Hide full report',
  },
  support: {
    title: 'Contact support',
    lede: 'Send a message to the team — you get a ticket number back right away.',
    notConfigured:
      'The support inbox isn’t connected in this build, so in-app messages can’t be sent from here. Email works instead:',
    messageLabel: 'What happened?',
    messagePlaceholder:
      'Tell us what you were doing and what went wrong, in your own words.',
    emailLabel: 'Email for a reply (optional)',
    emailHint:
      'Leave it empty if you’d rather follow up yourself — the ticket number below is all support needs.',
    attach:
      'Attach the health details shown above (recommended — they usually hold the cause)',
    privacy:
      'Sending stores your message, the page you sent it from and the network you were on, the reply address if you gave one, and — only if you ticked the box — the health details above, on Vaipakam’s support service under your ticket number. The team is notified that a ticket arrived (its number and context flags — never your message text or email). Your full wallet address is never included in the health details.',
    send: 'Send to support',
    sending: 'Sending…',
    sent: tmpl(
      `Sent. Your ticket number is {{id}} — keep it; quoting it connects any follow-up to this report.`,
      ['id'],
    ),
    mailHint: 'Prefer email, or want to add more? Write to us quoting the ticket number:',
    mailButton: 'Email {{supportEmail}}',
    invalidMessage: 'Write a few words about what happened first.',
    invalidEmail:
      'That email doesn’t look complete — fix it or clear the field (it’s optional).',
    rateLimited: 'A few messages went out just now — wait a minute and try again.',
    unavailable:
      'The support inbox couldn’t take the message right now. Nothing was lost on your side — email us instead:',
    failed: 'The message didn’t go through. Try again in a moment, or email us:',
    helpTitle: 'Need a human?',
    helpBody:
      'Open the Support panel (the round button in the corner of every page) to send the team a message with one click — it can attach the app’s own health details, which usually hold the cause. Or email us directly:',
  },
  // #4431 — the fixed line on every screen of the chain-only copy.
  chainOnlyCopy: {
    title: 'This copy of the app reads only the chain',
    body: 'It reads through your wallet or public network endpoints, and those endpoints see what you look up. Features that need our services are off here. This copy connects only to wallets in your browser (a desktop extension, or a mobile wallet’s own browser). QR-code connections are not offered here.',
    // Where this screen's reads go (#4431 ruling A): the wallet first, then a public endpoint.
    readsWallet: tmpl(
      'Reads on {{chain}} go to your wallet first. Anything your wallet cannot answer goes to a public endpoint ({{host}}), which sees what you look up.',
      ['chain', 'host'],
    ),
    readsPublic: tmpl(
      'Reads on {{chain}} go to a public endpoint ({{host}}), which sees what you look up. Connect a wallet on {{chain}} to read through your wallet instead.',
      ['chain', 'host'],
    ),
    readsMixed: tmpl(
      'Some reads on {{chain}} were answered by a public endpoint ({{host}}) because your wallet could not answer them. Read them again through your wallet before you sign anything.',
      ['chain', 'host'],
    ),
    // A page that reads another network than the line above (#4636 Codex r1).
    readsOther: tmpl(
      'Reads on {{chain}} for this page went to a public endpoint ({{host}}), which sees what you look up.',
      ['chain', 'host'],
    ),
    readAgain: 'Read again through your wallet',
    formReset: 'The figures were read again through the new source, so this form was reset. Check the figures and fill it in again.',
    // #4431 (Security #4636 r3) — a step stopped by the read-again before it
    // could put a token approval back. Read from the chain; removal is its own step.
    standingApproval: tmpl(
      'A step was stopped when the figures were read again, before it could put back its approval of {{token}} for the platform. That approval now reads {{amount}}.',
      ['token', 'amount'],
    ),
    standingApprovalUnread: tmpl(
      'A step was stopped when the figures were read again, before it could put back its approval of {{token}} for the platform. The approval could not be read just now; check it in your wallet.',
      ['token'],
    ),
    // Codex #4636 r6 — a zero reading is not proof nothing will land: the
    // approval's own transaction may not have settled, or the node may lag.
    // The notice says what it reads and the user dismisses it.
    standingApprovalZero: tmpl(
      'A step was stopped when the figures were read again, before it could put back its approval of {{token}} for the platform. That approval reads zero just now, but a transaction that has not settled yet could still set it. Check it in your wallet before you dismiss this.',
      ['token'],
    ),
    standingApprovalDismiss: 'Dismiss',
    standingApprovalSwitch: tmpl('Switch your wallet to {{chain}} to remove it.', ['chain']),
    standingApprovalRemove: 'Remove this approval',
    standingApprovalKeep: 'Keep it',
    standingApprovalRemoving: 'Removing…',
    // A step started before the figures were read again (Security, #4636 r3).
    figuresReadAgain: 'The figures were read again; start this step again.',
    walletNotReading:
      'Before you sign, connect your wallet on this network so this copy reads the figures through it.',
    figuresFromPublic:
      'Some figures on this network were read from a public endpoint, not your wallet. Use “Read again through your wallet” at the top of the page, check the figures, then try again.',
    // The copy's own wallet picker (ConnectKit's modal cannot run under its page policy).
    walletConnected: 'Wallet connected',
    disconnect: 'Disconnect',
    close: 'Close',
    connecting: tmpl('Connecting to {{wallet}}…', ['wallet']),
    connectFailed: 'The wallet did not connect. Check the wallet and try again.',
    noWallets: 'No wallet was found in this browser. This copy works with a desktop wallet extension, or on a phone inside your wallet app’s own browser: copy this link and open it there.',
    copyLink: 'Copy this link',
    linkCopied: 'Link copied',
    chartUnavailable: 'The rate chart is not part of this copy of the app. Its figures are below.',
    figure: 'Figure',
    value: 'Value',
    readAt: 'Read at',
    figureUnknown: 'Unknown',
    needsIndexer: 'Comes from our indexer, which this copy does not use',
    agreedRates: 'Agreed rates over the period',
  },
  wallet: {
    connect: 'Connect wallet',
    connectFirst: 'Connect a wallet to continue.',
    unsupportedNetwork: tmpl(
      `This network isn’t supported. Vaipakam is available on {{chainNames}}. Switch networks to continue.`,
      ['chainNames'],
    ),
    switchNetwork: 'Switch network',
    // UX2-005 — named-target variant for surfaces that know exactly
    // which chain has what the user came for (faucet mocks, VPFI
    // deposits): offer the remedy, don't just describe it.
    switchToChain: tmpl(`Switch to {{chain}}`, ['chain']),
  },

  checks: {
    sanctionsChecking: 'Checking compliance status…',
    sanctionsUnread: 'We couldn’t check compliance status just now. Checking again shortly.',
    walletConnected: 'Wallet connected',
    supportedChain: 'On a supported network',
    balanceSufficient: tmpl(`Enough {{asset}} in your wallet`, ['asset']),
    tokenValid: 'Asset recognised as a token',
    // Live payment-asset check row: "<Asset> recognised (SYMBOL)".
    recognised: tmpl('{{label}} recognised ({{symbol}})', ['label', 'symbol']),
    consent: 'Risk disclosures and terms accepted',
    // UX-010 — the inline remedy on a failing balance check (testnets
    // with deployed mocks only).
    getTestAssets: 'Get test assets',
    // UX-014 — surfaced on the first step so the wallet requirement
    // isn't a surprise at the final review.
    connectEarly:
      'Connect your wallet to continue — you’ll need it to sign, so it’s easiest to connect now.',
  },

  receipt: {
    heading: 'Review before you sign',
    youReceive: 'You receive',
    youLock: 'You lock',
    youMayOwe: 'You may owe',
    youCanLose: 'You can lose',
    fees: 'Fees',
    whenThisEnds: 'When this ends',
    gasNote: 'Network gas is separate from Vaipakam protocol fees.',
  },

  /** #1028 item 2 — the free pre-sign dry run under the review. Advisory
   *  only: it informs, it never blocks the sign button. */
  simulation: {
    running: 'Doing a free dry run of this transaction…',
    passed: 'Dry run passed — this transaction should go through as reviewed.',
    wouldFail:
      'Heads up — this transaction would fail if you signed it now. Nothing was sent and no gas was spent.',
    wouldFailNote:
      'You can adjust the details above and try again in a moment, or sign anyway.',
    approvalNeeded:
      'A token approval will be requested first — the dry run can’t see that step yet, so this is expected, not a problem.',
    nftSendFirst:
      'Your NFT is sent to your vault first — the dry run can’t see that step yet, so this is expected, not a problem.',
    unavailable:
      'The free dry run isn’t available right now. You can still continue — this check is only an extra heads-up.',
  },

  /** Help page (#1030). `disclaimer` is the EXACT wording the spec
   *  mandates (WebsiteReadme §29) — don't paraphrase or trim; the
   *  fork-tier spec asserts the full string. `risks` is the
   *  plain-language disclosure list the consent checkbox links to. */
  help: {
    title: 'Help',
    lede: 'Quick answers in plain language.',
    buildLabel: 'Build',
    buildDevFallback: 'dev',
    faq: {
      assetsHeld: {
        q: 'Where are my assets held?',
        a: 'In your own Vaipakam Vault — an on-chain account that only your wallet controls. Vaipakam never pools user funds and cannot spend them for you.',
      },
      missedRepayment: {
        q: 'What happens if I don’t repay a loan?',
        a: 'After the due date plus a grace period, the lender can receive your locked collateral. If the collateral has a live market price, it can also be sold automatically when its value falls too far — repaying on time avoids both.',
      },
      lenderInterest: {
        q: 'Is the interest I see guaranteed when I lend?',
        a: 'No. It is what you earn if the borrower repays on time. If they default, your recovery depends on the collateral they locked — the review screen spells this out before you sign.',
      },
      nftRental: {
        q: 'What is an NFT rental?',
        a: 'The NFT stays locked in its owner’s vault; the renter gets temporary use rights, never ownership. Rental fees are prepaid, with a small refundable buffer.',
      },
      vpfi: {
        q: 'Do I need VPFI?',
        a: 'No. You never need VPFI to borrow, lend, or rent. The platform token arrives with the rewards phase. Until it is installed on a network, no fee discount applies there and every fee is charged at its full rate. Once it is installed, holding it in your vault can reduce protocol fees on eligible loans. It never reduces network gas.',
      },
      modes: {
        q: 'What’s the difference between Basic and Advanced mode?',
        a: 'Basic keeps the guided Borrow, Lend, and NFT-rental journeys front and centre. Advanced additionally reveals the power surfaces — the Offer Book, the Rate Desk order book, VPFI discounts, and your full activity history. Switch any time from the mode toggle in the navigation; it never moves your positions.',
      },
      alerts: {
        q: 'How do I get alerts before a deadline or liquidation?',
        a: 'On the alerts card you can link Telegram to be warned as a loan nears its due date or a position’s health drops. Linking is a one-time signature; sending yourself a test alert shows whether the alert service accepts a message for your chat before you rely on it.',
      },
      claimCenter: {
        q: 'What is the Claim Center for?',
        a: 'When a loan you’re part of settles — a repayment you’re owed, or collateral from a default — the funds wait for you to claim them. The Claims page lists exactly what’s claimable and for which position, verified against the protocol’s own record, so nothing is stranded.',
      },
      wrongNetwork: {
        q: 'It says I’m on the wrong network — what do I do?',
        a: 'Offers, your vault, and the faucet are all per-network. If your wallet is on a chain Vaipakam isn’t deployed to, a banner offers a one-click switch to a supported network; the app never acts on an unsupported chain.',
      },
      positionLookup: {
        q: 'How do I check a position NFT before buying it off-platform?',
        a: '“Look up a position” (in the navigation) reads any Vaipakam position NFT straight from the chain: whether it exists on this network, who holds it, which loan it controls, and whether it can be transferred. Check before you trust a secondary-market sale.',
      },
      // #745 — the clone-verifier / wallet-drainer surface. What a user can
      // check for themselves, since a copied page can claim anything.
      fakeLookup: {
        q: 'How do I spot a fake lookup page or a fake position NFT?',
        a: 'Vaipakam’s position lookup only reads the blockchain. It never asks you to connect a wallet, sign a message, or approve a transfer, so a page that does is not ours, however it looks. Anyone can copy a token’s name and picture. What makes a token a Vaipakam position is the contract address it lives at, and those addresses are listed below for every network. Open Vaipakam by typing its address or from your own bookmark, not from a link inside an NFT, a message, or an email.',
      },
    },
    // #745 — the canonical contract per network, so "is this the real
    // contract?" has an answer a copied page cannot change for the reader.
    contractsTitle: 'Vaipakam contracts',
    contractsLede:
      'Every Vaipakam position NFT lives at one of these addresses, one per network. A token at any other address is not a Vaipakam position, whatever it is called.',
    disclaimer:
      'Vaipakam is a decentralized, non-custodial protocol. No KYC is required. Users are responsible for their own regulatory compliance.',
    risksTitle: 'Risk disclosures',
    risks: [
      'Borrowing: if you don’t repay by the due date plus the grace period, your locked collateral goes to the lender. Collateral without a live market price transfers in full.',
      'Borrowing: collateral with a live market price can be sold automatically (liquidated) before the due date if its value falls too far.',
      'Lending: interest is earned only if the borrower repays. On default, your recovery is whatever the locked collateral turns out to be worth.',
      'NFT rentals: renters receive temporary use rights, never ownership; the NFT stays in the owner’s vault. Rental fees are prepaid, with a small refundable buffer.',
      'Smart-contract risk: Vaipakam is code on a public network. Bugs, network failures, or extreme market conditions can cause loss — never commit funds you cannot afford to lose.',
    ],
  },

  /** Rendered by components/ConsentLabel.tsx with the two phrases as
   *  INLINE LINKS (#1030) — risk → /help#risks, terms → the marketing
   *  site's Terms. Kept in parts so the wording lives here while the
   *  link structure lives in the component. */
  consentParts: {
    prefix: 'I understand and agree to the ',
    risk: 'Risk Disclosures',
    mid: ' and ',
    terms: 'Vaipakam Terms',
    suffix: '.',
    // #1696 — beneath the box when a change to the review unticked it.
    withdrawn:
      'What you are reviewing changed after you ticked this, so the acknowledgement cleared. Check the review again and tick it to confirm against what is shown now.',
  },

  // #2725 — the lifecycle terms every accept signature binds, shown on every
  // accept review (`lifecycleRows` in contracts/acceptReview.ts). Each term is
  // stated even at its default, so nothing the signature binds is implied.
  acceptTerms: {
    heading: 'Terms of the loan for its whole life',
    checking: 'Reading the offer’s loan terms from the chain…',
    checkFailed:
      'Couldn’t read the offer’s loan terms from the chain, so there is nothing to sign yet.',
    interestLabel: 'Interest',
    interestFullTerm:
      'Full term: the whole term’s interest is owed even if the loan is repaid early.',
    interestProRata: 'Day by day: repaying early costs less.',
    scheduleLabel: 'Interest payments',
    cadenceNone: 'Once, when the loan is repaid.',
    cadenceMonthly:
      'Every month. A period left unpaid past its grace can be settled by anyone, selling collateral to cover what is owed.',
    cadenceQuarterly:
      'Every quarter. A period left unpaid past its grace can be settled by anyone, selling collateral to cover what is owed.',
    cadenceSemiAnnual:
      'Every six months. A period left unpaid past its grace can be settled by anyone, selling collateral to cover what is owed.',
    cadenceAnnual:
      'Every year. A period left unpaid past its grace can be settled by anyone, selling collateral to cover what is owed.',
    cadenceUnknown:
      'A payment schedule this app does not recognise. Do not sign until it is shown here.',
    partialRepayLabel: 'Repaying in parts',
    partialRepayAllowed: 'Allowed: the borrower may repay part of the loan before it is due.',
    partialRepayNotAllowed: 'Not allowed: the loan is repaid in one payment.',
    prepayListingLabel: 'Selling the collateral during the loan',
    prepayListingAllowed:
      'Allowed: the borrower may list the collateral for sale while the loan runs, and the sale repays the loan first.',
    prepayListingNotAllowed: 'Not allowed.',
    parallelSaleLabel: 'Selling the collateral before acceptance',
    parallelSaleAllowed:
      'Allowed: the borrower may list the collateral NFT for sale while the offer is open. A listing still open when the loan starts carries into the loan, and its sale repays the loan first.',
    parallelSaleNotAllowed: 'Not allowed.',
    liveListingLabel: 'Collateral listing on this offer',
    liveListing:
      'The collateral is listed for sale right now. The listing carries into the loan, and its sale repays the loan first.',
    // What the listing says, from the protocol's record of it. The record
    // does not show that a marketplace displays the listing.
    listingPrice: tmpl('Fixed price: {{price}}.', ['price']),
    listingPriceNotFixed: tmpl(
      'Price on record: {{price}}. This app does not recognise the kind of listing, so the price may change.',
      ['price'],
    ),
    listingPriceUnnamed: 'A price is on record, but its token could not be read, so the amount is not shown.',
    listingEnds: tmpl('It ends {{when}}.', ['when']),
    listingEnded: tmpl('It ended {{when}}, so nobody can buy through it now.', ['when']),
    listingNoEnd: 'It has no end date.',
    listingBuyerFirst:
      'Someone may buy the collateral before you accept; accepting is then refused.',
    listingChecking: 'Reading its price and end date…',
    listingNoLongerSells: 'It has ended and can no longer sell the collateral.',
    listingUnread: 'A listing is recorded on this offer. Whether it still stands, and its price and end date, could not be read.',
    listingNotFound: 'The protocol has no record of this listing now, so its price is not known.',
    refinanceLabel: 'Refinance',
    refinanceOf: tmpl('Accepting also pays off and closes loan #{{id}}.', ['id']),
    linkedLabel: 'Linked loan',
    linkedTo: tmpl('Accepting also settles against loan #{{id}}, as described above.', ['id']),
    // #4475 — the borrower's bound on the loan's opening stamp.
    stampHeading: 'Recorded when the loan opens',
    stampChecking: 'Reading the liquidation line and discount this loan would record…',
    stampCheckFailed:
      'Couldn’t read the liquidation line and discount this loan would record, so there is nothing to sign yet.',
    stampLineLabel: 'Liquidation line',
    stampLine: tmpl(
      '{{pct}} of the collateral’s value. Above it, the loan may be liquidated.',
      ['pct'],
    ),
    stampDiscountLabel: 'Liquidation discount',
    stampDiscount: tmpl(
      '{{pct}}. A discounted liquidation may buy the collateral this far below its price.',
      ['pct'],
    ),
    stampDiscountNone: 'None. The discounted liquidation is closed for this collateral.',
    stampBoundNote:
      'Both stay fixed for the life of the loan. Your signature accepts this line or higher and this discount or lower. If either moves the other way before the loan opens, the loan does not open.',
    stampSummary: tmpl(
      'Recorded when the new loan opens and fixed for its life: liquidation line {{line}} of the collateral’s value, liquidation discount {{discount}}. Your request accepts this line or higher and this discount or lower; if either moves the other way first, the loan does not open.',
      ['line', 'discount'],
    ),
    stampSummaryNoDiscount: tmpl(
      'Recorded when the new loan opens and fixed for its life: liquidation line {{line}} of the collateral’s value, and no liquidation discount (the discounted liquidation is closed for this collateral). Your request accepts this line or higher and no discount; if either moves the other way first, the loan does not open.',
      ['line'],
    ),
  },

  match: {
    borrowTitle: 'Lenders ready to fund you now',
    borrowLede:
      'These offers match your asset. Accepting one opens the loan immediately — you take the offer’s full amount and terms.',
    lendTitle: 'Borrowers waiting for funding',
    lendLede:
      'These requests match your asset. Funding one opens the loan immediately at the request’s terms.',
    wholeOfferNote: 'Offers are taken whole — the amount shown is what the loan will be.',
    choose: 'Choose',
    emptyBorrow: 'No matching offers right now.',
    emptyLend: 'No matching requests right now.',
    orPostBorrow: 'Post my own borrow request instead',
    orPostLend: 'Post my own lending offer instead',
    unavailable:
      'We couldn’t load matching offers right now. You can still post your own below.',
    loanOpened: 'Loan opened',
    borrowerNext:
      'The funds are in your Vaipakam Vault and your collateral is locked. Repay by the due date to get it back — everything is under My positions.',
    lenderNext:
      'Your funds are lent and the borrower’s collateral is locked. Track repayment under My positions; you’ll claim your funds back after they repay.',
    wrongSide:
      'That link points to the other side of the market — a lending offer is accepted from Borrow, a borrow request from Lend.',
    wrongKind:
      'That offer involves an NFT — open it from the NFT Rental page instead.',
    ownOffer:
      'That’s your own offer — you can cancel it from My positions, but you can’t accept it yourself.',
    offerGone:
      'That offer is no longer open. Browse current matches below or post your own.',
    // #3205 — an offer tied to a loan position that moved since it was posted.
    offerPositionMoved:
      'That offer can no longer be taken: the loan position it is tied to has moved to another wallet (or away and back) since it was posted, and it can complete only while that position has not moved. Browse current matches below or post your own.',
    counterpartyBlocked:
      'The other side of this offer can’t transact right now (compliance flag), so it can’t be accepted. Nothing was sent.',
    offerNotFound:
      'We couldn’t find that offer — the link may be old, or the data source is catching up. Browse current offers below.',
    wrongChainLink: tmpl(

        `That link points to an offer on {{chainName}}. Switch to that network (top of the page), then open the link again — offer numbers repeat across networks, so we won’t guess.`,

        ['chainName'],

      ),
    termsChanged:
      'This offer’s terms changed since you reviewed it. Nothing was sent — please review the updated offer.',
    // "Not priced" is broader than "no feed exists" — the protocol also
    // treats an asset as unpriced when its feed is stale/unhealthy or
    // its market is too thin to sell into (Codex #1166 r1).
    illiquidWarning:
      'One side of this deal isn’t priced by the protocol — it has no usable market price or deep-enough trading market right now. If it ends in default, the entire collateral transfers directly to the lender — nobody sells it for a fair market price first, and there is no automatic price-based liquidation. Only proceed if you accept that.',
    interestModeFullTerm:
      'Interest is full-term: the whole term’s interest applies even if the loan is repaid early.',
    interestModeProRata:
      'Interest builds up day by day — repaying early costs less.',
    interestModeProRataLender:
      'Interest builds up day by day — if the borrower repays early, you earn less.',
    // Linked-loan offers (position sales, preclose offsets) settle or
    // transfer an already-running loan — the fresh-loan review above
    // does NOT describe their real terms (a sale vehicle shows 0
    // collateral and a term that already partly elapsed), so accepting
    // them here is BLOCKED, not warned-past. See issue #951 / #927.
    linkedLoanAcceptBlocked: tmpl(

        `This offer is tied to already-running loan #{{loanId}} — accepting it would settle or transfer that loan's position, not start the fresh loan reviewed above. This app can't yet show you the real terms of that kind of deal, so accepting it here is disabled for now.`,

        ['loanId'],

      ),
    // #986 P3 — the honest buy-a-running-loan review. Sale vehicles get
    // a REAL review (loan-derived numbers) instead of the block above;
    // preclose-offset links get their own review (#2523, below). The block
    // stays for a link of neither shape.
    saleVehicleBanner: tmpl(
      `This is a position sale: you'd be buying the lender side of already-running loan #{{loanId}}, not starting a new loan. The borrower and their repayment obligations don't change — only the lender does. The borrower can repay early or post an offer that closes this loan, so you can be paid back before the due date. The numbers below come from that loan, live.`,
      ['loanId'],
    ),
    saleExitOfferOpen:
      'The borrower has such an offer open now: when someone takes it, this loan ends and you are paid what is owed then.',
    saleLoanChecking:
      'Reading the running loan behind this listing — the review must show its real numbers before you can sign.',
    saleLoanCheckFailed:
      'We couldn’t read the running loan behind this listing, and the review must show its real numbers — signing stays paused until it succeeds.',
    saleLoanNotActive:
      'The loan behind this listing is no longer active, so this purchase can’t complete. Nothing was sent or approved.',
    saleSettlementExceedsPayment:
      'Completing this sale would take more in settlement than the buyer’s payment covers, so the purchase would fail on the blockchain. Nothing was sent or approved — the seller can cancel the listing and list it again at a lower rate.',
    saleMaturityPassed:
      'This loan has reached its due date — the position can no longer be bought. Nothing was sent or approved.',
    saleBought: 'Position bought',
    saleBuyerNext: tmpl(
      `You\u2019re now the lender of loan #{{loanId}} \u2014 the loan keeps running unchanged for the borrower, and their repayment comes to you. Track it under My positions; when they repay you claim the loan amount and the remaining interest.`,
      ['loanId'],
    ),
    saleSelfBuy:
      'You are the borrower of this loan, so you can\u2019t also buy its lender side \u2014 the protocol rejects that. Repaying or closing early from My positions are your moves instead. Nothing was sent or approved.',
    // #2523 — a preclose OFFSET offer: the taker's loan is ordinary and on
    // the offer's own terms; the same transaction closes the poster's earlier
    // loan, paid from the poster's wallet. Each refusal names its reason.
    offsetVehicleBanner: tmpl(
      `This offer was posted by a borrower closing loan #{{loanId}} early. Taking it opens an ordinary new loan for you on the terms below, and the same transaction pays off and closes loan #{{loanId}} from the poster’s own wallet. You owe nothing toward that loan: what you owe is set by your new loan’s terms. If that close-out can’t complete when your transaction runs, the whole acceptance is refused and nothing moves, though the network fee is still spent.`,
      ['loanId'],
    ),
    offsetReceiptNote: tmpl(
      `The same transaction closes loan #{{loanId}}, paid from the poster’s wallet; if that can’t complete, your acceptance is refused and nothing moves.`,
      ['loanId'],
    ),
    offsetLoanChecking:
      'Checking the earlier loan this offer closes — the review must confirm that close-out can go through before you can sign.',
    offsetLoanCheckFailed:
      'We couldn’t read the earlier loan this offer closes, and accepting fails if that loan can’t be closed — signing stays paused until the check succeeds.',
    offsetLoanNotActive: tmpl(
      `Loan #{{loanId}}, which this offer was posted to close, is no longer active, so accepting it would fail. Nothing was sent or approved.`,
      ['loanId'],
    ),
    offsetTermPassed: tmpl(
      `This offer can’t be taken any more: a loan started now on its terms would end after loan #{{loanId}}’s due date, which the protocol refuses. Nothing was sent or approved.`,
      ['loanId'],
    ),
    offsetSwapOrder: tmpl(
      `Loan #{{loanId}}, which this offer closes, has a swap-to-repay order waiting, and the protocol won’t close the loan until that order is filled, is cancelled or passes its deadline. Accepting now would fail. Nothing was sent or approved.`,
      ['loanId'],
    ),
    offsetSwapOrderUnknown: tmpl(
      `We couldn’t check whether loan #{{loanId}}, which this offer closes, has a swap-to-repay order waiting — one would make accepting fail. Signing stays paused until the check succeeds.`,
      ['loanId'],
    ),
    offsetPosterNotCovered: tmpl(
      `The poster’s standing approval or wallet balance no longer covers the most that closing loan #{{loanId}} can take, so accepting could fail. Nothing was sent or approved — the poster needs to restore their approval or balance.`,
      ['loanId'],
    ),
    liquidityChecking:
      'Checking how these assets are priced by the protocol…',
    liquidityCheckFailed:
      'We couldn’t check how these assets are priced, and that check decides an important warning — signing stays paused until it succeeds.',
    linkedLoanCheckFailed:
      'We couldn’t check whether this offer is a position sale of a running loan, and that check decides an important disclosure — signing stays paused until it succeeds.',
    // #2421 — a borrow request tagged with a running loan: accepting it is
    // also the payoff and close of that loan, in the same transaction.
    refinanceRequestBanner: tmpl(
      `This is a refinance request for loan #{{loanId}}. Accepting it opens your loan and, in the same transaction, pays off and closes loan #{{loanId}}. The amount you lend, less the borrower’s loan-initiation fee, funds that loan’s payoff to its current lender, and the borrower’s wallet pays the rest. What you are owed is set by your new loan’s terms and collateral.`,
      ['loanId'],
    ),
    refinanceRequestChecking:
      'Checking whether this request refinances a running loan — the review must say so before you can sign.',
    refinanceRequestCheckFailed:
      'We couldn’t check whether this request refinances a running loan, and that changes what accepting it does — signing stays paused until it succeeds.',
    // Codex #2668 r1 — the acceptance check the contract re-runs refused
    // the request: the target loan closed or changed since it was posted.
    // `reason` is the decoded refusal, a full sentence.
    refinanceRequestUnavailable: tmpl(
      `This request asks to refinance loan #{{loanId}}, but it can’t be taken right now. {{reason}} Accepting it would fail, so there is nothing to sign.`,
      ['loanId', 'reason'],
    ),
    // A Diamond without the acceptance-check view: the app cannot vouch
    // that the request is still takeable, and says so.
    refinanceRequestUnchecked:
      'This app can’t check here whether the request can still be taken: the loan may have been repaid, closed or changed since it was posted. If it can’t, the accept fails on-chain and nothing is transferred, though the network fee for the attempt is still spent.',
    graceChecking:
      'Confirming the repayment grace window this deal is judged against…',
    graceCheckFailed:
      'We couldn’t confirm the repayment grace window, and the review must show the real one — signing stays paused until it succeeds.',
    riskGateBlocked:
      'The protocol’s risk-access rules block this acceptance for your wallet right now — it needs a standing on-chain acknowledgement or access level this app can’t collect yet. Nothing was sent or approved.',
    // Codex #1517 r4 — the RECOVERABLE tier-shortfall block gets its
    // own message pointing at the fix this app now ships, and a
    // CREATOR-side block is never presented as the acceptor's problem.
    riskGateTierTooLow:
      'This deal needs a higher risk level than your vault currently allows. You can raise it under Settings → Risk access, then come back and accept. Nothing was sent or approved.',
    riskGateCreatorBlocked:
      'The offer creator’s risk settings no longer cover this deal, so it can’t be accepted right now. Nothing was sent or approved.',
  },

  borrow: {
    title: 'Borrow assets',
    lede: 'Tell us what you need and what you can lock as collateral. We’ll show you exactly what you’d owe before anything is signed.',
    postRequest: 'Post borrow request',
    posted: 'Borrow request posted',
    postedNext:
      'Your collateral is locked while the request is open. Funds arrive only when a lender accepts — we’ll show the loan under My positions.',
    collateralWarning:
      'If you do not repay on time, the lender can receive your collateral.',
    lockNow:
      'Your collateral is locked when you post this request. You can cancel before a lender accepts to unlock it.',
    // #1112 — early inline lead-in shown above the terms-step "Continue"
    // button when a read-only pre-check finds the borrow under-collateralised,
    // so the user learns it here instead of only at the final review. The
    // specific next-step copy follows (decoded from the contract's own revert).
    collateralPrecheck: 'Before you continue —',
  },

  lend: {
    title: 'Earn by lending',
    lede: 'Choose what to lend and the return you want. Lending is choosing a risk, not just a yield — you’ll see the downside before you sign.',
    postOffer: 'Post lending offer',
    posted: 'Lending offer posted',
    postedNext:
      'Your tokens are locked while the offer is open. When a borrower accepts, the loan appears under My positions. You can cancel before acceptance to unlock your tokens.',
    yieldNotGuaranteed: 'Expected interest if the borrower repays on time.',
    defaultOutcome:
      'If the borrower defaults, your recovery depends on their collateral.',
  },

  rent: {
    // Rent browse-row sub-lines.
    browseRowPriced: tmpl(
      '{{daily}} {{pay}}/day · {{duration}} · {{total}} {{pay}} up front (incl. buffer)',
      ['daily', 'pay', 'duration', 'total'],
    ),
    browseRowUnpriced: tmpl('{{duration}} · listing #{{id}}', ['duration', 'id']),
    perDaySuffix: tmpl(' ({{symbol}} per day)', ['symbol']),
    // Duration field hint when the picked term exceeds the protocol cap.
    durationCap: tmpl(
      'The protocol currently caps listings at {{max}} — pick a shorter length.',
      ['max'],
    ),
    // Review-receipt lines (extracted from Rent.tsx inline templates).
    receiptListYouReceive: tmpl(
      '~{{fees}} in rental fees for the full {{term}} term — the renter prepays everything up front.',
      ['fees', 'term'],
    ),
    receiptListYouLock: tmpl(
      'Your NFT {{nft}} moves into your vault and stays there for the whole listing and rental.',
      ['nft'],
    ),
    receiptRentYouReceive: tmpl(
      'Use rights of {{nft}} for {{duration}}, starting now.',
      ['nft', 'duration'],
    ),
    receiptRentYouLock: tmpl(
      '{{total}} prepaid — the full term’s fees plus a {{buffer}} refundable buffer.',
      ['total', 'buffer'],
    ),
    receiptRentYouCanLose: tmpl(
      'The {{buffer}} buffer if the rental isn’t closed on time. Your use rights end at expiry either way.',
      ['buffer'],
    ),
    receiptRentWhenEnds: tmpl(
      'Rights reset automatically after {{duration}}. Close the rental on time from its detail page to get the buffer back.',
      ['duration'],
    ),
    stepYourNft: 'Your NFT & price',
    stepChooseNft: 'Choose an NFT',
    stepReview: 'Review & sign',
    stepDone: 'Done',
    nftTypeLabel: 'NFT type',
    nftTypeErc721: 'Single NFT (ERC-721)',
    nftTypeErc1155: 'Multi-edition NFT (ERC-1155)',
    contractLabel: 'NFT contract address',
    contractHint: 'Single NFTs that support ERC-4907 give renters use rights other apps can see; other NFTs still rent, tracked inside Vaipakam.',
    tokenIdLabel: 'Token id',
    quantityLabel: 'Quantity',
    prepayAssetLabel: 'Asset renters pay you in',
    prepayAssetHint: 'Renters prepay the whole rental in this token.',
    dailyFeeLabel: 'Daily fee',
    durationLabel: 'Rental length',
    continueToReview: 'Continue to review',
    beforeYouSign: 'Before you sign',
    preparingReview: 'Preparing your review…',
    back: 'Back',
    waitingForWallet: 'Waiting for wallet…',
    viewTransaction: 'View the transaction',
    viewPositions: 'View my positions',
    liveFeesLoaded: 'Live fee terms loaded',
    liveFeesLoading: 'Loading live fee terms…',
    liveRentalLoaded: 'Live rental terms loaded',
    liveRentalLoading: 'Loading live rental terms…',
    paymentAssetCheckFailed: 'We couldn’t verify the payment asset just now — please retry in a moment.',
    paymentAssetRecognised: 'Payment asset recognised',
    nothing: 'Nothing.',
    listYouCanLose: 'Temporary use of the NFT while it is rented — the renter can never transfer or sell it.',
    listWhenEnds: 'When the rental ends, the renter’s rights reset automatically; you claim your fees and reclaim the NFT from the rental’s detail page.',
    rentYouMayOwe: 'Nothing more — fees are prepaid.',
    rentFeesNote: 'The price shown is the rental fee; Vaipakam’s cut comes out of the rental fee the owner receives, not on top of yours.',
    listingsLoading: 'Loading rental listings…',
    tryAgain: 'Try again',
    title: 'Rent or lend an NFT',
    lede: 'NFT rentals give temporary use rights — never ownership. The NFT stays locked in its owner’s vault for the whole rental.',
    ownPath: 'I own an NFT to rent out',
    ownPathBlurb: 'Set a daily fee — renters prepay the whole rental up front.',
    wantPath: 'I want to rent an NFT',
    wantPathBlurb: 'Pay up front, use the NFT until the rental ends.',
    // "‹other path›? Switch" toggle beneath the chosen rent/lend path.
    switchPrompt: tmpl('{{path}}? Switch', ['path']),
    // Fallback label for the prepayment token in the security-gate banners.
    prepaymentTokenLabel: 'prepayment token',
    // #2938 — a rental listing that names collateral. A rental takes none
    // (only the prepayment), so the review refuses the listing by name.
    listingNamesCollateral:
      'This listing names a collateral asset, but a rental takes no collateral: a renter pays only the prepayment. The app does not accept a rental listing in this shape, because accepting it would mean acknowledging an asset the rental never uses.',
    // UX-047 — a direct browse action on the otherwise-sparse landing.
    browseCta: 'Browse NFTs available to rent',
    custodyNote:
      'The NFT stays in the owner\'s vault. The renter receives temporary use rights only — not ownership.',
    postListing: 'Post rental listing',
    listingPosted: 'Rental listing posted',
    listingPostedNext:
      'Your NFT is held in your vault while the listing is open. When a renter accepts, the rental appears under My positions; cancel the listing any time before that to get the NFT back.',
    acceptRental: 'Rent this NFT',
    rentalOpened: 'Rental started',
    rentalOpenedNext:
      'You now hold the use rights until the rental ends — the NFT itself stays in the owner’s vault. Your prepaid fees cover the whole term; close on time and the buffer comes back to you.',
    bufferNote: tmpl(
      `Renters prepay the full term plus a {{pct}} refundable buffer. Close the rental on time and the buffer is returned.`,
      ['pct'],
    ),
    checkOwnNft: 'You own this NFT',
    checkNftInVault: 'This NFT is free in your vault',
    checkNftSent: 'This NFT is in your vault, sent for this listing',
    checkNotOwner:
      'The connected wallet doesn’t own this NFT, and it isn’t free in your vault — check the contract address and token id.',
    // A protected account commits an NFT only by the send that brings it in.
    checkNftVaultProtected:
      'This NFT is already in your vault, and vault protection is on: a protected account lists an NFT only as it is sent in from your wallet. Withdraw it first (that waits your protection delay), then list it from your wallet.',
    sentNotListed:
      'Your NFT did reach your own vault: it is free there and not listed. Post the listing again here, or withdraw it from the Vault page.',
    listingUnknown:
      'We couldn’t confirm whether your listing was posted: it was sent, but its result didn’t reach us. Check the transaction in your wallet and your offers before posting again. Until then your NFT stays in your own vault.',
    sentUnknown:
      'We couldn’t confirm whether your NFT reached your vault. Check the transaction in your wallet before trying again.',
    browseTitle: 'NFTs available to rent',
    browseEmpty: 'No rental listings right now.',
    // UX-023 — the empty browse list points at the other side of the
    // market instead of dead-ending (the path switch sits right above
    // this flow).
    browseEmptyCta:
      'Own an NFT? Use the switch above to list it for rent instead — renters prepay the whole rental up front, so an empty market is an opportunity.',
    browseUnavailable:
      'We couldn’t load rental listings right now. Please try again in a moment.',
    notDebt:
      'A rental is not a loan: there’s nothing to repay — your fees are prepaid and your rights simply end when the term does.',
    no4907Warning:
      'Heads up: this NFT collection doesn’t support the on-chain rental standard (ERC-4907). Renting still works — Vaipakam tracks the renter’s use rights in your vault — but apps and games outside Vaipakam won’t recognise the renter.',
    no4907Unknown:
      'We couldn’t check whether this NFT collection supports the on-chain rental standard (ERC-4907). If it doesn’t, apps outside Vaipakam won’t recognise the renter — renting inside Vaipakam still works.',
    vpfiPrepayListing:
      'This listing asks to be paid in VPFI, which rentals don’t allow — it can’t be accepted. Please pick a different listing.',
    vpfiCheckRetry:
      'We couldn’t verify this listing’s payment asset just now — nothing was sent or approved. Please try again in a moment.',
    vpfiPrepayNotAllowed:
      'VPFI can’t be used as the rental payment asset — pick another token.',
  },

  // #126 — repay, or close early, every loan that came from one offer.
  batchClose: {
    title: tmpl('Loans from offer #{{offerId}}', ['offerId']),
    lede: tmpl(
      'Loans {{ids}} came from the same offer. You can repay them, or close them early, together: one approval for the total, then one transaction. Each loan is checked on its own first, and a loan that can’t close is skipped while the others go through.',
      ['ids'],
    ),
    repayAll: 'Repay all',
    closeAllEarly: 'Close all early',
    checking: 'Checking each loan…',
    phase: {
      approving: 'Approve the total in your wallet…',
      checking: 'Checking each loan again…',
      submitting: 'Confirm the transaction in your wallet…',
    },
    reviewRepay: 'Repay these loans',
    reviewPreclose: 'Close these loans early',
    dueNow: tmpl('Loan #{{id}}: {{amount}} due now', ['id', 'amount']),
    leftOut: tmpl('Loan #{{id}} is left out: {{reason}}', ['id', 'reason']),
    totalDue: tmpl('Total due now: {{amount}}.', ['amount']),
    approval: tmpl(
      'You’ll approve {{amount}}. That adds about two days of interest and one late-fee step, in case a day passes before the transaction runs. Each loan takes only what it owes when it runs, so the extra is never spent.',
      ['amount'],
    ),
    howItRuns:
      'After the approval, one transaction closes up to 30 loans. The amounts can rise slightly before it runs.',
    noneReady:
      'None of these loans can be closed together right now. Open each loan to see its options.',
    confirm: 'Confirm',
    cancel: 'Cancel',
    dismiss: 'Done',
    receiveEach:
      'Each closed loan’s collateral back — claimable from that loan right after it settles.',
    endsEach:
      'Each loan settles when the transaction runs. A loan that is skipped stays open, and the results say why.',
    pending: tmpl(
      'Loan #{{id}}: the transaction was sent but hasn’t confirmed yet. It may still go through, so check the loan in a few minutes.',
      ['id'],
    ),
    notSentPending:
      'Not sent, because an earlier transaction in this batch hasn’t confirmed yet. Close it from its own page once that settles.',
    repaid: tmpl('Loan #{{id}}: repaid.', ['id']),
    closed: tmpl('Loan #{{id}}: closed early.', ['id']),
    stillOpen: tmpl('Loan #{{id}}: still open. {{reason}}', ['id', 'reason']),
    unknown: tmpl(
      'Loan #{{id}}: we couldn’t read whether it closed. Open the loan to check.',
      ['id'],
    ),
    changedOtherwise: tmpl(
      'Loan #{{id}}: not closed by this batch. Its status changed another way, so open the loan to see where it stands.',
      ['id'],
    ),
    skippedRetry:
      'The transaction ran, but this loan was skipped. It can be closed now from its own page.',
    approvalLeft: tmpl(
      'Your token approval for the protocol now stands at {{amount}}. You can lower it under Standing token approvals in Settings.',
      ['amount'],
    ),
    approvalLeftUnread:
      'We couldn’t read your token approval after the batch. You can check it under Standing token approvals in Settings.',
    ownPageRental: 'Rentals are closed from their own page.',
    ownPageRefinance:
      'A refinance request is open on this loan. Close it from its own page, which shows what closing does to the request.',
    ownPageFallback:
      'This loan is in its fallback period. Repay it from its own page, which explains what that involves.',
  },
  // #126 slice 2 — "List all for sale" on a lender's loans from one offer.
  // Each listing is the loan page's own listing (same checks, same bound
  // minimum), sent together; the lock is disclosed before the consent.
  batchSale: {
    title: tmpl('Your lender positions from offer #{{offerId}}', ['offerId']),
    lede: tmpl(
      'Loans {{ids}} came from the same offer. You can list all of them for sale at once, at one rate and for one listing window, in one transaction. Each loan is checked on its own first, and a loan that can’t be listed is skipped while the others go through.',
      ['ids'],
    ),
    // Codex #3066 r2 — the network gate is disclosed, never a silent absence.
    unavailableNetwork: tmpl(
      'Loans {{ids}} came from the same offer. Listing them for sale isn’t available on this network yet: the listing tools aren’t published to this deployment.',
      ['ids'],
    ),
    windowNote:
      'Each listing expires on its own: at the end of the window, or at that loan’s due date, whichever comes first. Once a listing ends without a sale, that loan can’t be listed again for a day. If a borrower repays part of a loan while its listing is live, buyers’ attempts on that listing are refused; cancel it and list again.',
    listAll: 'Review listing all',
    checking: 'Checking each loan and reading its minimum…',
    phase: {
      checking: 'Checking each loan again…',
      submitting: 'Confirm the transaction in your wallet…',
    },
    review: 'List these positions for sale',
    loanFloor: tmpl(
      'Loan #{{id}}: if a buyer takes it at any time before its listing ends, you come out with at least {{amount}}. The listing records this minimum.',
      ['id', 'amount'],
    ),
    loanHeld: tmpl(
      '{{amount}} already set aside for the lender on this loan goes to the buyer with the position, apart from any interest you earned that is waiting in it.',
      ['amount'],
    ),
    loanSettlementNow: tmpl(
      'The settlement a buyer’s payment would carry right now: ~{{amount}}.',
      ['amount'],
    ),
    leftOut: tmpl('Loan #{{id}} is left out: {{reason}}', ['id', 'reason']),
    noneReady:
      'None of these positions can be listed together right now. Open each loan to see its options.',
    consentLabel:
      'I understand that moving a listed position NFT cancels its listing, and the settlement taken out of each buyer’s payment, and agree to them for every loan listed above.',
    confirm: 'Confirm — list these positions',
    cancel: 'Cancel',
    dismiss: 'Done',
    receiveEach:
      'For each listed loan, at least the minimum shown above once the settlement is taken, if a buyer takes it before its listing ends. Each listing records its own minimum, and is skipped rather than made if it would record less.',
    lockWarning:
      'Moving a listed lender position NFT cancels that listing: once it has moved, that sale can no longer complete and the listing can only be cancelled. Your claim rights are unaffected.',
    lockEach:
      'Nothing is locked. While each listing stands, moving that loan’s lender position NFT means its sale can no longer complete.',
    youMayOwe:
      'Nothing from your wallet, and no approval. When a buyer accepts a listing, the settlement is taken out of their payment before the rest reaches you: the rate difference for the remaining term, when your rate is above that loan’s own. Each loan’s figure right now is shown above. The interest you earned on each loan stays yours as a claim on that loan, paid as its borrower pays; Claims shows it after the sale.',
    endsEach:
      'Each listing ends when a buyer accepts it, when you cancel it from the loan’s page, or when it expires. One transaction lists up to 30 loans; a loan whose listing fails is skipped, and the results say why.',
    listed: tmpl(
      'Loan #{{id}}: listed as sale offer #{{offerId}}. Its page shows the listing and lets you cancel it.',
      ['id', 'offerId'],
    ),
    notListed: tmpl('Loan #{{id}}: not listed. {{reason}}', ['id', 'reason']),
    changedOtherwise: tmpl(
      'Loan #{{id}}: not listed. The loan is no longer active, so open it to see where it stands.',
      ['id'],
    ),
    unknown: tmpl(
      'Loan #{{id}}: we couldn’t read whether it was listed. Open the loan to check.',
      ['id'],
    ),
    pending: tmpl(
      'Loan #{{id}}: the transaction was sent but hasn’t confirmed yet. It may still list this loan, so check the loan in a few minutes.',
      ['id'],
    ),
    notSentPending:
      'Not sent, because an earlier transaction in this batch hasn’t confirmed yet. List it from its own page once that settles.',
    skippedRetry:
      'The transaction ran, but this listing was skipped. It can be listed now from the loan’s own page.',
    reviewAgain: 'Review the listing again to see the current figures.',
    changedSinceReview:
      'What this listing involves changed after your review. List it from its own page, which shows the current terms.',
    ownPageShape:
      'Only loans with token principal and token collateral can be listed for sale.',
  },
  // #126 slice 3 — "Refinance all" on a borrower's loans from one offer.
  // Each request is the loan page's own request (same checks, same payoff
  // approval bound, same hard expiry), posted together after one approval
  // for the sum; the shared approval is disclosed before the consent.
  batchRefinance: {
    action: 'Refinance all',
    lede: 'Post a refinance request for each of these loans, at one rate ceiling and one duration. Each request is the one its loan’s own page would post: the moment a lender accepts one, that loan is paid off and closed in the same transaction, and its collateral moves to the new loan. Each loan is checked on its own first, and a loan that can’t take a request is left out and named.',
    review: 'Review the requests',
    checking: 'Checking each loan and working out its payoff…',
    phase: {
      approving: 'Approve the total in your wallet…',
      checking: 'Checking each loan again…',
      committing: 'Sign each request in your wallet — a free signature that names exactly that request…',
      submitting: 'Confirm the transaction in your wallet…',
      signing: 'Sign each request’s payoff permit in your wallet…',
      attaching: 'Confirm the transaction that attaches the permits…',
    },
    reviewTitle: 'Post these refinance requests',
    terms: tmpl(
      'Each request asks for a new loan of {{days}} days at a yearly rate of at most {{rate}}.',
      ['days', 'rate'],
    ),
    loanPayoff: tmpl(
      'Loan #{{id}}: ~{{payoff}} to pay it off today, settled automatically when a lender accepts its request. The new loan’s money, less its initiation fee, covers most of it; the rest comes from your wallet.',
      ['id', 'payoff'],
    ),
    loanGrowth: tmpl(
      'If a lender accepts after this loan’s due date, the payoff grows (the late fee plus interest that keeps building up) by up to ~{{amount}} more before the request ends.',
      ['amount'],
    ),
    loanTopUp: tmpl(
      'Spare in your wallet when a lender accepts: about {{amount}}. That is the payoff’s interest and the new loan’s initiation fee; the new loan’s money covers the rest in the same transaction.',
      ['amount'],
    ),
    leftOut: tmpl('Loan #{{id}} is left out: {{reason}}', ['id', 'reason']),
    noneReady:
      'None of these loans can take a refinance request together right now. Open each loan to see its options.',
    totals: tmpl(
      'Together: about {{topUp}} spare in your wallet if every request is accepted. Your wallet holds enough for that now, or nothing is sent.',
      ['topUp'],
    ),
    approval: tmpl(
      'You’ll approve {{amount}}: the sum of each request’s largest possible payoff. Each payoff is pulled from this one approval when its request is accepted, and so is the payoff of any other refinance request you have open on the same token. A lender taking one request can therefore leave too little for another; each loan’s page says when its request’s approval runs short.',
      ['amount'],
    ),
    consentLabel:
      'I understand the payoff and wallet-balance terms below and agree to them for every loan listed above.',
    confirm: 'Confirm — post these requests',
    cancel: 'Cancel',
    dismiss: 'Done',
    receiveEach:
      'For each request a lender accepts, a new loan at your terms the moment it is accepted: that loan’s collateral moves to the new loan without ever unlocking, and the old loan closes in the same transaction.',
    youMayOwe:
      'Each loan’s payoff shown above, pulled from your wallet through the approval below when a lender accepts its request. Your wallet must hold that loan’s spare amount at that moment.',
    endsEach:
      'Each request ends when a lender accepts it, when you cancel it from its loan’s page, or when it expires; each loan’s line above says when. One transaction posts up to 15 requests. A request that fails is skipped, and the results say why; the guardrails written for it can stay set at your rate and end date, and they only limit what a request on that loan can complete at.',
    posted: tmpl(
      'Loan #{{id}}: request posted as offer #{{offerId}}. Its page shows the request and lets you cancel it.',
      ['id', 'offerId'],
    ),
    notPosted: tmpl('Loan #{{id}}: no request posted. {{reason}}', ['id', 'reason']),
    changedOtherwise: tmpl(
      'Loan #{{id}}: no request posted. The loan is no longer active, so open it to see where it stands.',
      ['id'],
    ),
    unknown: tmpl(
      'Loan #{{id}}: we couldn’t read whether its request was posted. Open the loan to check.',
      ['id'],
    ),
    pending: tmpl(
      'Loan #{{id}}: the transaction was sent but hasn’t confirmed yet. It may still post this request, so check the loan in a few minutes.',
      ['id'],
    ),
    notSentPending:
      'Not sent, because an earlier transaction in this batch hasn’t confirmed yet. Post its request from its own page once that settles.',
    skippedRetry:
      'The transaction ran, but this request was skipped. It can be posted now from the loan’s own page.',
    changedSinceReview:
      'What this request involves changed after your review. Post it from its own page, which shows the current terms.',
    ownPageRental: 'A rental can’t take a refinance request; only token loans can.',
    ownPageOpenRequest:
      'A refinance request is already open on this loan. Its own page shows it and lets you cancel it.',
    approvalLeft: tmpl(
      'Your token approval for the protocol now stands at {{amount}}. Your open refinance requests draw their payoffs from it, so lowering it can leave a request unable to complete.',
      ['amount'],
    ),
    // #1558 — the batch on a Diamond that pays the payoff through each
    // request's single-use payoff permit.
    permit: {
      total: tmpl(
        'Each request gets its own payoff permit, signed for the largest share of its payoff your wallet can owe ({{amount}} together); the new loan’s money, less its initiation fee, pays the rest straight to the old lender. A permit can be used once, only for its own loan’s payoff at the moment a lender accepts, and lapses when its request ends, so nothing stays approved to the protocol. If your wallet’s approval of Permit2 (Uniswap’s permit contract) doesn’t already cover that total, you approve it first; that approval moves nothing without one of your signatures.',
        ['amount'],
      ),
      youMayOwe:
        'Each loan’s payoff shown above, settled when a lender accepts its request: the new loan’s money, less its initiation fee, pays most of it straight to the old lender, and the rest is pulled from your wallet once, through that request’s payoff permit. Your wallet must hold that loan’s spare amount at that moment.',
      postedNoPermit: tmpl(
        'Loan #{{id}}: request posted as offer #{{offerId}}, but its payoff permit isn’t attached, so no lender can complete it yet. Open the loan’s page to sign it, or cancel the request there.',
        ['id', 'offerId'],
      ),
      postedPermitPending: tmpl(
        'Loan #{{id}}: request posted as offer #{{offerId}}. Its payoff permit was sent but isn’t confirmed yet, so whether a lender can complete the request isn’t known yet. Open the loan’s page to see where it stands.',
        ['id', 'offerId'],
      ),
    },
  },
  preclose: {
    title: 'Close this loan early',
    blurb:
      'Pay everything now and close the loan today — your collateral is released immediately after.',
    fullTermNote:
      'This loan uses full-term interest, so closing early still pays the whole term’s interest.',
    proRataNote:
      'Interest on this loan builds up day by day, so closing early pays only what has built up so far.',
    action: 'Close early',
    confirm: 'Confirm — pay and close now',
    done:
      'Loan closed early. Your collateral is ready — claim it below or from the Claim Center.',
    checking: 'Checking whether this loan can close early…',
    checkFailed:
      'We couldn’t read this loan’s close-early cost right now — retrying. Repaying normally stays available below.',
    // #1235 — closing stays open through the grace window (the
    // contract charges the same late fee repaying does there), so the
    // in-grace card must say the quote already includes that fee and
    // that the door closes when grace ends.
    graceNote:
      'This loan is past its due date. The amount below already includes the late fee for being late (it grows a little each day), and closing this way stays possible only until the grace window ends.',
    graceFeeReceiptNote:
      'The late fee for being past due is included in this amount — the same fee a normal repayment would charge.',
  },

  /** The borrower's early-repayment CHOOSER — one card that names
   *  every way out of an active loan before its due date, with each
   *  path's cost implication stated up front (FunctionalSpecs §8:
   *  "path-specific interest implication warning" before any preclose
   *  signature). Discoverability surface: the flows themselves live
   *  in their own cards below. */
  earlyRepay: {
    title: 'Ways to repay or exit early',
    blurb:
      'You don’t have to wait until the due date — and paying everything now isn’t the only way out. Pick the path that fits:',
    switchToAdvanced: 'Show these tools (switches to Advanced view)',
    switchNote:
      'These tools live in the Advanced view. Switching keeps you on this page — nothing is submitted.',
    jump: 'Go to this option',
    options: {
      repayFull: 'Repay in full',
      repayFullDesc:
        'Pay everything owed now — the loan amount plus interest — and the loan closes today. Your collateral is released for you to claim.',
      repayPartial: 'Repay part of it',
      repayPartialDesc:
        'Pay back part of the loan amount now. The loan stays open, but future interest is charged on the smaller balance. You also pay the interest built up so far in the same step, so the amount leaving your wallet is more than the paydown you type.',
      repayPartialUnavailable:
        'Not offered on this loan — the lender didn’t enable partial repayments.',
      closeEarly: 'Close early (pay and settle now)',
      closeEarlyDesc:
        'The same total as repaying in full — this tool shows you the exact on-chain figure before you sign and settles everything in one step.',
      closeEarlyCostChecking:
        'Checking this loan’s interest mode to price this option…',
      closeEarlyCostFullTerm:
        'Costs the full agreed term’s interest even though you’re closing early — that’s this loan’s interest mode.',
      closeEarlyCostProRata:
        'Interest on this loan builds up day by day, so closing now pays only the interest built up so far.',
      transfer: 'Hand the loan to another borrower',
      transferDesc:
        'Pick a borrow request posted for this loan. That borrower takes over the debt with their own collateral; your collateral is released.',
      transferCost:
        'Costs the interest built up so far, plus a top-up if the new borrower’s rate earns your lender less than they were promised.',
      transferSingleNftUnavailable:
        'Not available for this loan. A new borrower must pledge the same collateral, and this loan’s collateral is a single NFT that is already pledged to it.',
      offset: 'Exit by becoming a lender',
      offsetDesc:
        'Fund a new lending offer on the same assets. When someone accepts it, your old loan is paid off automatically and you become the lender of the new loan.',
      offsetCost:
        'You put up fresh money to lend now — and at completion your wallet also pays off this loan in full: its loan amount, the interest built up so far, and any rate top-up for your current lender. Plan for two loan-sized amounts, not one.',
      refinance: 'Refinance to a new lender',
      refinanceDesc:
        'Post a request for a new loan on better terms. When a lender accepts, the old loan is paid off and your collateral moves over automatically.',
      refinanceCost:
        'The payoff is the loan amount plus the remaining term’s interest. When a lender accepts, the new loan’s money, less its initiation fee, covers that much of it in the same transaction; your wallet covers the rest.',
      refinanceTransferredUnavailable:
        'Not available for this position — refinancing stays with the wallet that originally took the loan.',
    },
    checkingInterlocks:
      'Checking for linked requests on this loan…',
    onlyErc20Note:
      'NFT rentals don’t use these paths — close the rental from the button below instead.',
  },

  /** Preclose Option 2 — hand the obligation to a replacement
   *  borrower by consuming their standing Borrower Offer
   *  (PrecloseFacet.transferObligationViaOffer). */
  transferOb: {
    title: 'Hand this loan to another borrower',
    blurb:
      'Another borrower can take over this debt by posting a borrow request for this loan. They pledge their own collateral (the same asset, at least as much as yours), your collateral is released, and the lender keeps the same protection. You pay the interest built up so far, plus a top-up if their rate would earn your lender less than promised.',
    pickLabel: 'Borrow requests posted for this loan',
    candidateLine: tmpl(
      'Request #{{offerId}} — {{rate}} yearly for {{duration}}, pledging {{collateral}}',
      ['offerId', 'rate', 'duration', 'collateral'],
    ),
    yourCostLine: tmpl('Your cost today: about {{cost}}', ['cost']),
    collateralUnknown: tmpl(
      'collateral {{asset}} — amount unavailable right now',
      ['asset'],
    ),
    collateralChecking:
      'Reading this loan’s collateral details… the handover opens once they load.',
    select: 'Choose',
    selected: tmpl('Handing over to request #{{offerId}}.', ['offerId']),
    changePick: 'Pick a different request',
    noneFound:
      'No borrow request posted for this loan fits it right now (same assets, at least your collateral, and a term that ends before your due date). Only a request posted for this loan can take it over. Check back later — or use another path above.',
    checking: 'Looking for borrow requests posted for this loan…',
    bookUnavailable:
      'We couldn’t load the request book right now — retrying. The other paths above stay available.',
    action: 'Review handover',
    confirm: 'Confirm — hand over loan',
    done:
      'Loan handed over. You’re out of the debt, and your collateral was returned to your vault in the same transaction, ready to withdraw.',
    accruedLabel: 'interest built up so far',
    shortfallLabel: 'lender rate top-up',
    receiptReceive:
      'Your collateral back — returned to your vault in the same transaction, ready to withdraw — and you owe nothing further on this loan.',
    receiptLock: 'Nothing new.',
    receiptOwe: tmpl(
      'About {{total}} now ({{accrued}} interest so far + {{shortfall}} rate top-up). The exact figure is worked out on the blockchain when it runs.',
      ['total', 'accrued', 'shortfall'],
    ),
    receiptLose:
      'Nothing beyond the payment — if anything doesn’t check out, the whole handover fails and your loan continues unchanged.',
    receiptFees:
      'The protocol’s usual cut of the interest you pay settles inside the payment.',
    receiptEnds:
      'Immediately — the new borrower takes over, and your collateral comes back to your vault, in this same transaction.',
    offerGone:
      'That borrow request is no longer available (accepted, cancelled, or changed). Pick another.',
    offerNotEligible:
      'That borrower can’t take over this loan right now — their account no longer meets the requirements for this asset pair. Nothing was approved or sent. Pick a different request.',
    sameWalletNote:
      'A request from your own wallet can’t take over your loan.',
  },

  /** Preclose Option 3 — offset: the borrower funds a NEW lender
   *  offer pinned to this loan (PrecloseFacet.offsetWithNewOffer);
   *  acceptance settles the old loan automatically. */
  offset: {
    title: 'Exit by becoming a lender (offset)',
    blurb:
      'Fund a new lending offer on the same assets as this loan. The moment another borrower accepts it, your old loan is paid off automatically in the same transaction — your collateral is released, and you carry on as the lender of the new loan.',
    rateLabel: 'Yearly rate for your new lending offer',
    durationLabel: 'New offer length (days)',
    durationMax: tmpl(
      'Must end before this loan’s due date — at most {{max}} days.',
      ['max'],
    ),
    collateralLabel: tmpl(
      'Collateral to require from the new borrower ({{symbol}})',
      ['symbol'],
    ),
    collateralMin: tmpl(
      'At least {{min}} — the new borrower must pledge no less than your current loan holds.',
      ['min'],
    ),
    lockWarn:
      'While this offer is open, keep your borrower position NFT where it is: moving it means the offset can no longer complete, and the offer can then only be cancelled.',
    fundsNote: tmpl(
      'Posting locks {{principal}} from your wallet as the new offer’s lending money. Keep about {{completion}} more available: when someone accepts, the payoff of your current loan is pulled from your wallet automatically in that same transaction.',
      ['principal', 'completion'],
    ),
    consentLabel:
      'I understand the risk disclosures and the funding terms below and agree to them. My new offer charges the full term’s interest even on an early repayment and does not allow partial repayments.',
    action: 'Review offset offer',
    confirm: 'Confirm — fund and post offer',
    figuresMoved:
      'The figures moved while you were reviewing, so the acknowledgement cleared — tick it again to confirm against the current numbers.',
    done:
      'Offset offer posted. When a borrower accepts it, your current loan closes automatically — you don’t need to complete anything. Your collateral then becomes claimable (claim it from the Claim Center). You can cancel the offer below while it’s still open.',
    receiptReceive:
      'You become the lender of a new loan at your chosen terms, your old loan closes, and your collateral becomes claimable — claim it from the Claim Center afterwards.',
    receiptLock: tmpl(
      '{{principal}} now (your new offer’s lending money), locked until the offer is accepted or you cancel.',
      ['principal'],
    ),
    receiptOwe: tmpl(
      'At completion, about {{completion}} is pulled from your wallet automatically — your loan amount plus interest so far plus any rate top-up for your current lender. The exact figure is worked out on the blockchain when the offer is accepted.',
      ['completion'],
    ),
    receiptLose:
      'If your wallet can’t cover the payoff when someone accepts, their acceptance simply fails — nothing is taken and your loan continues unchanged.',
    receiptFees:
      'The protocol’s usual cut of the interest settles inside the payoff.',
    receiptEnds:
      'When a borrower accepts your offer (the offset completes in that transaction), or when you cancel it.',
    pendingTitle: 'Offset in progress',
    pendingBody:
      'A lending offer is live for this loan. As soon as a borrower accepts it, the offset completes automatically — your old loan closes and your collateral is released for you to claim. You don’t need to complete anything yourself; the one remaining step afterwards is claiming that collateral.',
    pendingLoanClosed:
      'This loan has already settled another way, so the linked offer can no longer complete. Cancel it to get your lending money back.',
    pendingTermUnfillable:
      'The offer’s replacement term can no longer finish before this loan’s due date, so no one can accept it any more. Cancel it to get your lending money back.',
    // #3205 — the borrower position moved since the offset was posted.
    pendingMoved:
      'This offset can no longer complete: your borrower position NFT moved (to another wallet, or away and back) after the offset was posted, and an offset completes only while the position has not moved since. No one can accept it any more. Anyone can cancel its offer to close it out; the lending money it holds then goes to the vault of whoever holds the offer’s position token, or is held for that holder to collect if it cannot be paid there at that moment.',
    movedUnknown:
      'The app can’t tell whether your borrower position NFT has moved since this offset was posted. If it has, the offset can no longer complete and only a cancel closes it out.',
    pendingOffer: tmpl('Linked offer: #{{offerId}}.', ['offerId']),
    pendingOfferUnknown:
      'This device doesn’t remember the linked offer’s number (it may have been created elsewhere). You can still find and cancel it from My positions → your offers.',
    pendingKeepFunded: tmpl(
      'Keep about {{completion}} available in your wallet — the payoff is pulled automatically when someone accepts.',
      ['completion'],
    ),
    pendingAllowanceShort:
      'Your standing approval no longer covers the payoff — an acceptance would fail. Restore it below.',
    pendingBalanceShort:
      'Your wallet balance no longer covers the payoff — an acceptance would fail until you top it up.',
    restoreApproval: 'Restore approval',
    restoreNoLongerLive:
      'This offset is no longer live — it was completed or cancelled elsewhere. Nothing was approved; refresh to see the current state.',
    restoreLoanClosed:
      'This loan has already settled another way, so the offset can no longer complete. Nothing was approved — cancel the offer to get your lending money back.',
    blockedByOtherLock:
      'This position is tied up by another live flow on this loan (such as a collateral listing). Nothing was approved or sent — clear that first, then post the offset.',
    approvalRestored: 'Approval restored — the offset can complete again.',
    cancel: 'Cancel offset offer',
    cancelCooldown:
      'Cancelling opens a few seconds after posting.',
    cancelled:
      'Offset offer cancelled. Your position is unlocked and your lending money is back in your vault as free balance; withdraw it from your vault to move it to your wallet.',
    cancelledApprovalKept:
      'Offset offer cancelled — your lending money is back in your vault as free balance. The spending approval you granted for the payoff is left in place, because other activity of yours may rely on the same approval; you can review or remove it from your wallet’s approvals view.',
    blockedOtherPaths:
      'While this offset is open, repaying or closing another way would strand the linked offer — cancel it first.',
    alreadyLive:
      'An offset offer is already live for this loan (it may have been posted on another device). Nothing was approved or sent — refresh to see it below.',
    durationOverCap: tmpl(
      'Offers can’t run longer than {{max}} days right now. Shorten the length and review again — nothing was approved or sent.',
      ['max'],
    ),
    onlyBeforeDue:
      'An offset needs a replacement term that ends before this loan’s due date — it’s no longer available this close to (or past) the due date.',
  },

  // #4068 — a refinance opens a new loan; the standing settings live on the
  // borrowing the old loan counted in, and act on the new loan only once its
  // holder adds it there.
  refinanceCarry: {
    title: 'Settings from your earlier loan',
    lead: tmpl(
      'This loan replaced loan #{{oldId}}. That loan’s standing settings belong to borrowing #{{id}}, and they do not act on this loan until you add it there. Nothing is copied or signed again: the borrowing’s own settings act on every loan in it.',
      ['oldId', 'id'],
    ),
    listHead: 'Adding this loan switches on:',
    exit: 'its exit instruction, which sells collateral to repay before liquidation',
    exitChange: tmpl('A change to the exit instruction is also waiting, from {{when}}.', ['when']),
    topUp: tmpl(
      'collateral top-ups from the reserve when the health factor falls below {{trigger}}, back up to {{target}}',
      ['trigger', 'target'],
    ),
    payInterest: 'interest paid from the reserve each period',
    repayAtDue: tmpl('repayment from the reserve {{lead}} before the loan falls due', ['lead']),
    repayOnDue: 'repayment from the reserve when the loan falls due',
    extend: tmpl('automatic extension at a rate from {{min}} to {{max}}', ['min', 'max']),
    extendBy: tmpl(
      'automatic extension at a rate from {{min}} to {{max}}, to a new due date no later than {{date}}',
      ['min', 'max', 'date'],
    ),
    extendOff: 'automatic extension switched off',
    extendOffNow: 'automatic extension, which is off now and switches on when the change below applies',
    extendChange: tmpl(
      'A change to the automatic extension is also waiting, from {{when}}, and acts on this loan too once it applies: {{next}}.',
      ['when', 'next'],
    ),
    extendChangeUnread: tmpl(
      'A change to the automatic extension fell due on {{when}}: {{next}}. We couldn’t read whether your protected vault is locked, which would cancel it, so it may already apply.',
      ['when', 'next'],
    ),
    reserves: 'The borrowing’s reserves pay for these runs. Adding the loan moves no funds.',
    gap: 'Until it is added, this loan has no standing settings: no collateral top-up, no exit instruction and no due-date plan.',
    leaves: tmpl(
      'This loan counts in borrowing #{{id}} now. Adding it here takes it out of that one, whose reserves stay where they are.',
      ['id'],
    ),
    willWait: tmpl(
      'Your account is protected and this change gives the loan a sale instruction or renewal limits it doesn’t have now, or looser ones, so it waits your protection delay ({{delay}}) and then needs one more step from you to complete. If your protected vault is locked before then, the change is cancelled and you can set it again here.',
      ['delay'],
    ),
    locked: 'Your protected vault is locked, so this can’t be set now. Once it is unlocked, set it again here.',
    protectionUnread: 'We couldn’t read your protection settings, so we can’t say yet whether this change would wait a delay.',
    setAgain: 'Set these again on this loan',
    setting: 'Setting…',
    joinedNow: 'Done. The borrowing’s settings now act on this loan.',
    waiting: tmpl(
      'Adding this loan to borrowing #{{id}} is waiting your protection delay. You can complete it from {{when}}.',
      ['id', 'when'],
    ),
    complete: 'Complete the change',
    completing: 'Completing…',
    notDue: 'Not due yet',
    moved: 'This loan’s borrower position moved after the change was scheduled, so it can’t complete. Cancel it and set it again.',
    cancel: 'Cancel the change',
    cancelling: 'Cancelling…',
    cancelledNow: 'Cancelled. This loan has no standing settings.',
    pairDiffers: tmpl(
      'This loan replaced loan #{{oldId}}, but it is on a different pair from borrowing #{{id}}, so those settings can’t act on it. Set what this loan needs on this loan.',
      ['oldId', 'id'],
    ),
    notOwner: tmpl(
      'Loan #{{oldId}}’s settings belong to borrowing #{{id}}, which another account owns, so they can’t be set again from this wallet.',
      ['oldId', 'id'],
    ),
    unknown: 'We couldn’t check whether this loan replaced an earlier one with standing settings. Try again later.',
  },
  // #4192 — new terms for a running loan, agreed by its two sides.
  // #3640 — a loan whose asset's price source ended: still repayable, and then
  // its whole collateral on sale at a falling price.
  lastSale: {
    title: 'No price for one of this loan’s assets',
    silent: tmpl('The price source of {{asset}} has stopped answering.', ['asset']),
    waits: 'This loan was opened with a price for each of its assets, so it can only be closed out at a price. While one is missing nobody can close it out, and the borrower can still repay it in part or in full. That can end in any block: once the price is back, repayment past the grace period ends.',
    counting: tmpl('If the silence goes on, the collateral can be put on sale from {{when}} at the earliest. Time in which the network was down or paused does not count.', ['when']),
    unconfirmed: 'The silence has lasted long enough and still needs a second confirmation before the collateral can be put on sale.',
    notYet: tmpl('The sale can’t start now. {{reason}}', ['reason']),
    openLead: 'The price source counts as ended, so the whole collateral can be put on sale at a falling price. Anyone may start the sale. Starting it moves nothing, and it ends any listing or order for this collateral.',
    length: tmpl('The sale lasts {{span}}.', ['span']),
    lot: 'For sale, all together:',
    amountRaw: tmpl('{{amount}} smallest units of {{token}}', ['amount', 'token']),
    start: 'Start the last sale',
    started: 'The last sale has started.',
    onSale: tmpl('The whole collateral is on sale. It costs {{price}} now, and the price only falls towards what the loan owes, {{owed}} today.', ['price', 'owed']),
    step: tmpl('{{price}} on {{when}}', ['price', 'when']),
    steps: 'If nobody buys before, the price is:',
    ends: tmpl('The sale ends on {{when}}. A pause or an outage of the network moves these times later.', ['when']),
    unsold: 'If nobody buys, the loan can be closed out without a price and the collateral goes to the lender’s side.',
    repayFirst: 'The borrower can repay until someone buys.',
    basketNote: 'The other assets of this collateral have a price that can move while the sale runs. The sale price does not follow it.',
    noValue: 'The app can’t say what this collateral is worth: one of its assets has no price.',
    inKind: 'The last sale ended without a buyer. The loan can now be closed out without a price, and the collateral goes to the lender’s side. The borrower can still repay until that happens.',
    review: 'Review the purchase',
    buy: 'Buy the collateral',
    receive: tmpl('All of it, in your wallet: {{lot}}.', ['lot']),
    lock: 'Nothing. This is a purchase, not a loan.',
    owe: 'Nothing after the purchase.',
    lose: 'What you pay. A price source stopped answering for a reason, and what you buy may be worth less than you pay, or nothing. There is no way back.',
    fees: tmpl('At most {{price}}, plus the network fee. The price falls while you sign, so you may pay a little less than you approve; what is left of that approval stays until you use it or remove it in your wallet.', ['price']),
    after: 'Your payment settles the loan: the treasury’s part of the interest first, then the lender’s side. What is left over is held for the borrower to claim. The loan is closed.',
    moved: 'The sale changed since you reviewed it. Nothing was sent. Review it again.',
    over: 'This sale is not running any more. Nothing was sent.',
    unread: 'The sale could not be read just now. Nothing was sent. Try again shortly.',
    bought: tmpl('Bought for {{paid}}: {{lender}} to the lender’s side, {{treasury}} to the treasury, {{held}} held for the borrower.', ['paid', 'lender', 'treasury', 'held']),
    boughtUnread: 'The purchase is confirmed. Its figures could not be read here; the activity of this loan shows them.',
  },
  loanChange: {
    title: 'Change the terms',
    how: 'You and the other side can agree on a new rate, a later due date, or both. The loan changes once both agreements count; the loan amount and the collateral stay as they are. The borrower’s vault then pays the interest and any late fee up to that moment, and an initiation fee for the days added.',
    unread: 'The agreements on this loan could not be read. Try again shortly.',
    closed: tmpl('This loan takes no new terms now. {{reason}}', ['reason']),
    sideBorrower: 'Borrower side',
    sideLender: 'Lender side',
    you: tmpl('{{side}} (you):', ['side']),
    them: tmpl('{{side}}:', ['side']),
    terms: tmpl('{{rate}} a year, due {{days}} later', ['rate', 'days']),
    termsRateOnly: tmpl('{{rate}} a year, same due date', ['rate']),
    standingNone: 'no agreement.',
    standingWaiting: tmpl('agreed to {{terms}}. Counts from {{from}} until {{until}}.', ['terms', 'from', 'until']),
    standingCounts: tmpl('agreed to {{terms}}. Counts now, until {{until}}.', ['terms', 'until']),
    standingEnded: 'an earlier agreement has ended.',
    standingUnknown: 'this app cannot tell where this agreement stands.',
    name: 'Name new terms',
    nameOther: 'Name other terms',
    accept: 'Agree to the other side’s terms',
    run: 'Complete the change',
    withdraw: 'Take my agreement back',
    acceptLead: tmpl('The other side’s terms: {{terms}}.', ['terms']),
    nameLead: 'Fill in what you want to change. The other side sees these terms here and can agree to them or name others.',
    rateLabel: 'New rate, % a year',
    rateHint: tmpl('The rate is {{rate}} now. Leave this empty to keep it.', ['rate']),
    errRate: 'Enter a rate above 0, with at most two decimals.',
    errRateHigh: 'The rate can be at most 100% a year.',
    errRateSame: 'That is the rate the loan has now.',
    daysLabel: 'Days to add to the due date',
    daysHint: 'Whole days; the due date can only move later. Leave this empty to keep it.',
    errDays: 'Enter a whole number of days, 1 or more.',
    daysHintLate: 'Whole days; the due date can only move later.',
    errDaysShort: tmpl('Too few days for this loan to be on time. Add at least {{days}}.', ['days']),
    lateNow: tmpl('This borrowing is late. Add at least {{days}}, so that it is on time again.', ['days']),
    lateNowWaits: tmpl('This borrowing is late, and an agreement has to wait before it counts. Add at least {{days}}, so that it is on time again after that wait.', ['days']),
    lateByThen: tmpl('This borrowing will be past due by the time both agreements count, because of an account’s protection delay. Add at least {{days}}, so that it is on time then.', ['days']),
    dueLine: tmpl('Due now: {{from}}. After the change: {{to}}.', ['from', 'to']),
    previewUnread: 'What this change would be could not be read, so it cannot be reviewed. Try again shortly.',
    maxLabel: tmpl('The most that may leave your vault ({{symbol}})', ['symbol']),
    maxHint: tmpl('It would be {{total}} now. It grows with the interest until the change is made.', ['total']),
    maxHintUnread: 'What it would be now appears once the terms are filled in.',
    errMaxLow: tmpl('The change would take {{total}} now, more than this. Enter a higher figure, or name other terms.', ['total']),
    standLabel: 'How long your agreement stands',
    standHint: 'You can take it back at any time before the change is made.',
    errStandWait: 'That ends before your agreement would start to count. Choose a longer time.',
    waits: tmpl('Your account has a protection delay: for these terms your agreement starts to count after {{span}}.', ['span']),
    waitTooLong: tmpl('Your account’s protection delay is {{span}}, longer than an agreement may stand, so you cannot agree to these terms from this account.', ['span']),
    review: 'Review',
    titleAgree: 'Agree to new terms',
    titleRun: 'Complete the change',
    fromTo: tmpl('{{from}} → {{to}}', ['from', 'to']),
    stays: tmpl('{{value}} (no change)', ['value']),
    rowSide: 'You act for',
    rowRate: 'Interest rate a year',
    rowDue: 'Due date',
    rowGrace: 'Grace period ends',
    rowOwedNow: 'Owed now, as it is',
    rowOwedBefore: 'Owed at the due date, as it is',
    rowOwedAfter: 'Owed at the new due date',
    rowInterest: 'Interest to now, paid at the change',
    rowLateFee: 'Late fee to now, paid at the change',
    rowOpeningFee: 'Initiation fee for the days added',
    rowTotalYou: 'Leaves your vault, if changed now',
    rowTotalOther: 'Leaves the borrower’s vault, if changed now',
    rowMax: 'The most you agree may leave',
    rowPaysFrom: 'Paid from',
    paysFrom: tmpl('This loan’s payment reserve first ({{reserve}}), then your other free balance ({{free}}).', ['reserve', 'free']),
    paysFromLater: tmpl('This loan’s payment reserve first ({{reserve}}). Your other free balance ({{free}}) can pay only from {{time}}.', ['reserve', 'free', 'time']),
    paysFromLocked: tmpl('This loan’s payment reserve only ({{reserve}}). Your other free balance ({{free}}) cannot pay while your account is locked.', ['reserve', 'free']),
    rowYouGet: 'Comes to your vault, if changed now',
    rowSellersGet: 'Goes to earlier sellers of this position',
    rowCounts: 'Your agreement counts',
    countsNow: 'From now',
    countsFrom: tmpl('From {{time}}, after your account’s delay', ['time']),
    rowUntil: 'Your agreement ends',
    rowEffect: 'What this does',
    effectNow: 'Changes the loan now.',
    effectRecords: 'Records your agreement only. The loan changes once both agreements count.',
    noteShare: 'What comes to you is after the platform’s share of the interest. A fee discount can only raise it.',
    noteOtherCompletes: 'Once both agreements count, the other side can complete the change without asking you again.',
    noteInterestGrows: 'Interest grows until the change is made, so more may leave your vault than shown, up to your limit.',
    noteKeepFunds: tmpl('Your vault cannot pay {{total}} now. The change is refused unless it can when the change is made.', ['total']),
    noteEndsItself: 'Your agreement ends early if either position moves, if a payment is made on the loan, or if your account is locked.',
    noteReplaces: 'This replaces the agreement you have on this loan now.',
    notePrincipal: 'The loan amount and the collateral stay as they are.',
    noteLenderLess: 'You would receive less interest from the change on.',
    noteLenderLater: 'You would be repaid later, and the risk that the borrower does not repay lasts longer.',
    noteBorrowerMore: 'You would owe more at the due date than under the terms you have now.',
    noteFinal: 'Once changed, the old terms come back only if both sides agree again.',
    farAbove: tmpl('The new rate, {{rate}} a year, is far above the average for the time left ({{average}}).', ['rate', 'average']),
    farBelow: tmpl('The new rate, {{rate}} a year, is far below the average for the time left ({{average}}).', ['rate', 'average']),
    farAck: tmpl('I have seen how far this rate is from the average and agree to {{rate}} a year.', ['rate']),
    consentAgree: 'I have read these terms and agree to them.',
    consentRun: 'I have read what changes and want to complete it.',
    confirmAgree: 'Sign and agree',
    confirmNow: 'Sign and change the loan',
    stopNotReady: 'The change cannot be completed now: both sides’ agreements to the same terms have to count.',
    stopUntilEarly: tmpl('Your agreement would end before it starts to count at {{time}}. Go back and choose a longer time.', ['time']),
    stopUntilLate: 'An agreement can stand for 14 days at most. Go back and choose again.',
    stopCeilingLow: tmpl('The change would take {{total}} now, more than your limit of {{max}}. Go back and raise the limit.', ['total', 'max']),
    stopCeilingYou: 'The change would now take more from your vault than you agreed to, because interest has grown. Agree again with a higher limit.',
    stopCeilingOther: 'The change would now take more than the borrower’s side agreed to, because interest has grown. The borrower has to agree again.',
    stopRateUnconfirmed: 'The new rate is now far from the average, and not every recorded agreement confirmed that. That side has to agree again and confirm it.',
    stopFundsYou: tmpl('The change would take {{total}} now, and your vault can pay {{pays}}. Add more to your vault first.', ['total', 'pays']),
    stopFundsOther: tmpl('The change would take {{total}} from the borrower’s vault now, and it can pay {{pays}}. It cannot be made until the borrower adds more.', ['total', 'pays']),
    movedLoan: 'The loan changed since you reviewed it: a position moved, or a payment was made. Check the figures again.',
    movedAgreement: 'An agreement on this loan changed. Check it again.',
    movedFigures: 'A date, a fee or a wait on this change moved. Check the figures again.',
    movedBand: 'How the rate compares with the average changed. Check it again.',
    movedWhen: 'Whether this step changes the loan at once is no longer as you reviewed it. Check it again.',
    doneAgreed: tmpl('Your agreement is recorded. It counts from {{from}} until {{until}}. The loan’s terms are unchanged so far.', ['from', 'until']),
    doneChanged: tmpl('The loan’s terms changed: {{terms}}.', ['terms']),
    donePaid: tmpl('{{total}} left the borrower’s vault: {{reserve}} from the payment reserve and {{free}} from the free balance.', ['total', 'reserve', 'free']),
    doneWithdrawn: 'Your agreement was taken back. The loan keeps its terms.',
    doneUnread: 'The transaction went through, but it shows no record of this step. Check the agreements above.',
  },
  // #4534 — the shared top-up of a borrowing: spare collateral of one of the
  // owner's loans covers another's top-up, inside the owner's own vault.
  /** #4534 step 3b — the refill rule on a borrowing's collateral reserve. */
  reserveRefill: {
    title: 'Reserve refill',
    lead: 'When a loan in this borrowing needs a collateral top-up and the reserve falls short, a refill can set aside more of the same asset from your vault’s free balance, within limits you sign. Nothing leaves your vault.',
    namedAsset: tmpl('It refills only {{symbol}}, the asset this reserve holds. Naming another asset for the reserve ends the rule.', ['symbol']),
    unsupported: 'This network’s contracts do not include the reserve refill.',
    unreadable: 'We couldn’t read this borrowing’s refill rule. Try again shortly.',
    noBorrowing: 'This loan is in no borrowing yet. Set a collateral top-up on it first: a refill serves that top-up.',
    switchOff: 'The reserve refill is switched off on this network now: no refill runs and no rule can be signed. You can still end a rule you have.',
    status: {
      none: 'No refill rule is set.',
      ended: 'Your last refill rule has ended.',
      expired: tmpl('Your refill rule ended on {{when}}, its end date.', ['when']),
      recovered: 'Your refill rule is over: your account was recovered to another wallet.',
      changed: 'Your refill rule is over: your vault’s owner or signers changed, or it paid out in a recovery, after you signed it.',
      locked: 'Your refill rule is set, but your vault is locked, so no refill runs. Refills can start again an hour after it is unlocked.',
      afterUnlock: tmpl('Your refill rule is set. Your vault was unlocked recently, so the next refill can run from {{when}}.', ['when']),
      spacing: tmpl('Your refill rule is set. After the last refill, the next one can run from {{when}}.', ['when']),
      otherAsset: 'Your refill rule names another asset than the reserve holds now, so no refill runs.',
      dayUsed: 'Your refill rule is set, but the most you allow in 24 hours is used for now.',
      atFloor: 'Your refill rule is set, but your free balance is at or below what you keep.',
      noTopUp: 'Your refill rule is set, but this borrowing has no collateral top-up for it to serve.',
      ready: 'Your refill rule is set.',
      other: tmpl('Your refill rule is recorded, but no refill can run now. The contract gives reason {{code}}, which this app does not name.', ['code']),
    },
    facts: {
      acts: tmpl('Acts below a health factor of {{trigger}}, back up to {{target}}', ['trigger', 'target']),
      perRefill: tmpl('Most per refill: {{value}}', ['value']),
      perDay: tmpl('Most in 24 hours: {{value}}', ['value']),
      floor: tmpl('Always kept free: {{value}}', ['value']),
      ends: tmpl('Ends: {{when}}', ['when']),
      reserve: tmpl('In the reserve now: {{value}}', ['value']),
      free: tmpl('Free in your vault now: {{value}}', ['value']),
      freeUnread: 'Free in your vault now: we couldn’t read it',
      dayLeft: tmpl('Left of the 24-hour most: {{value}}', ['value']),
    },
    dayShared: 'The 24-hour most counts every refill of this asset in your vault, across all your borrowings. Refills of one reserve are at least an hour apart.',
    due: tmpl('If run now, a refill would set aside {{value}}. Anyone may run it once it is due.', ['value']),
    dueBlocked: 'A refill is due now, but none would run as things stand.',
    dueNoFree: 'A refill is due now, but none of your vault’s free balance of this asset can be used.',
    // Why a refill that was due did not run, in the past tense: the inbox.
    skipped: {
      noRule: 'No refill rule was in force.',
      expired: 'The rule had passed its end date.',
      locked: 'Your vault was locked.',
      recovered: 'Your account was recovered to another wallet.',
      changed: 'Your vault’s owner or signers changed after you signed the rule, or it paid out in a recovery.',
      unlockWait: 'Your vault was unlocked less than an hour before.',
      spacing: 'The last refill was less than an hour before.',
      amount: 'The amount was nothing, or over the most your rule allows per refill.',
      perDayUsed: 'The most you allow in 24 hours was already used.',
      atFloor: 'Your free balance was at or below what you keep.',
      otherAsset: 'The reserve held another asset than the one your rule names.',
      nothingSpendable: 'None of your vault’s free balance of this asset could be used.',
      refused: 'The vault refused the refill.',
      other: tmpl('The contract gave reason {{code}}, which this app does not name.', ['code']),
    },
    // Why the platform ended a rule: the inbox.
    endedWhy: {
      holderChanged: 'A loan in this borrowing changed holder, which ends the rule.',
      assetChanged: 'Another asset was named for this reserve, which ends the rule.',
      other: tmpl('The contract gave reason {{code}}, which this app does not name.', ['code']),
    },
    // What set a refill's amount below the need.
    bound: {
      perRefill: 'Your most per refill limited the amount.',
      perDay: 'Your most in 24 hours limited the amount.',
      floor: 'What you always keep free limited the amount.',
      spendable: 'Your free balance limited the amount.',
    },
    refusal: {
      notSetter: tmpl('Only {{addr}}, which owns this borrowing, can set its refill rule.', ['addr']),
      noSetter: 'This borrowing’s owner moved to another wallet, so no refill rule can be set for it.',
      accountLocked: 'Your account is locked or was replaced, so no refill rule can be set now.',
      noTopUp: 'Set a collateral top-up on this borrowing first: a refill serves it.',
      legNotNamed: 'Choose the asset this loan’s reserve holds first. A refill adds only that asset.',
      notPriced: 'The platform has no price for this asset now, so no refill rule can be set for it.',
      collateralElsewhere: tmpl('The collateral of loan #{{id}} is in the vault of {{addr}}, so a refill from this vault can’t serve this borrowing.', ['id', 'addr']),
      targetAboveMax: tmpl('The target can be at most {{max}}.', ['max']),
      triggerNotBelowTarget: 'The starting level must be below the target.',
      zeroLimit: 'Both limits must be above zero.',
      endPassed: 'Choose an end date in the future.',
    },
    form: {
      set: 'Set a refill rule',
      replace: 'Replace the rule',
      replaceHint: 'A new rule replaces this one. It does not restart the 24-hour count.',
      trigger: 'Refill below a health factor of',
      target: 'Back up to a health factor of',
      levelsHint: tmpl('Your top-up starts at {{trigger}} and tops up to {{target}}. A refill never goes past those levels. The highest target allowed is {{max}}.', ['trigger', 'target', 'max']),
      perRefill: tmpl('Most per refill ({{symbol}})', ['symbol']),
      perDay: tmpl('Most in 24 hours ({{symbol}})', ['symbol']),
      floor: tmpl('Always keep free ({{symbol}})', ['symbol']),
      floorHint: 'Enter 0 to keep nothing back.',
      ends: 'End date',
      endsHint: tmpl('The rule ends on {{when}}.', ['when']),
      review: 'Review the rule',
      sign: 'Sign the rule',
      metaUnread: 'We couldn’t read this asset’s details, so no amount can be entered yet.',
    },
    receipt: {
      receive: 'Nothing now. When a refill is due, your reserve grows within these limits.',
      lock: tmpl('Up to {{perRefill}} per refill and {{perDay}} in 24 hours, from your vault’s free balance into this reserve. {{floor}} always stays free.', ['perRefill', 'perDay', 'floor']),
      owe: 'Nothing. The rule adds no debt.',
      lose: 'What a top-up adds to a loan becomes its collateral and can be sold if that loan is liquidated. A refill does not rule out a liquidation.',
      fees: 'Only the network fee.',
      ends: tmpl('On {{when}}, or earlier: when you end it, when your vault is recovered or its owner or signers change, or when a loan of this borrowing moves to another holder.', ['when']),
    },
    end: 'End the rule',
    ending: 'Ending…',
    endHint: 'Ending it takes effect at once, also while the switch is off. What is in the reserve stays there until you take it back.',
    onlyEnder: tmpl('Only the vault’s owner, {{addr}}, can end this rule.', ['addr']),
    doneSet: 'Done. Your refill rule is set.',
    doneEnded: 'Done. Your refill rule has ended.',
    doneUnread: 'The transaction went through, but we couldn’t confirm the change from it. Check the rule above.',
    legWarning: 'You have a refill rule for the asset named now. Naming another asset ends that rule.',
  },

  sharedTopUp: {
    title: 'Shared top-up',
    coverOn: tmpl(
      'The borrower’s shared top-up may move spare collateral from this loan to their other loans in borrowing #{{id}}, while this loan’s health factor stays at or above {{keep}}. It never moves more than a collateral withdrawal could release.',
      ['id', 'keep'],
    ),
    coverOff: 'No shared top-up acts on this loan, so its collateral cannot move to the borrower’s other loans.',
    coverSwitchOff: 'The shared top-up switch is off on this network now, so no move runs while it stays off.',
    coverUnknown: 'We couldn’t read whether this loan’s collateral may move to the borrower’s other loans.',
    unsupported:
      'This network’s contracts do not include the shared top-up, so this loan’s collateral cannot move to the borrower’s other loans.',
    noTokensMove: 'A move changes which loan the collateral backs inside the borrower’s own vault. No tokens leave it.',
    ownerLead: tmpl(
      'When a loan in borrowing #{{id}} needs a collateral top-up, the shared top-up can cover it with spare collateral from your other loans there ({{count}} count in it now), after your reserve. A move changes which loan the collateral backs inside your vault. No tokens leave it.',
      ['id', 'count'],
    ),
    switchOff:
      'The shared top-up switch is off on this network, so it can’t be turned on now and no move runs. You can still turn yours off.',
    needsTopUp: 'Set a collateral top-up on this borrowing first: the shared top-up serves it.',
    topUpLine: tmpl('Your collateral top-up acts below a health factor of {{trigger}}, back up to {{target}}.', [
      'trigger',
      'target',
    ]),
    statusOff: 'Off: no collateral moves between your loans.',
    statusOn: tmpl('On: a loan gives collateral only while its health factor stays at or above {{keep}}.', ['keep']),
    statusWaiting: tmpl(
      'A change to keep level {{keep}} waits your protection delay and applies from {{when}}.',
      ['keep', 'when'],
    ),
    statusLapsed: 'A lock of your account ended your shared top-up, so it is off. Set it again to turn it back on.',
    keepLabel: 'Keep level (health factor)',
    keepHint: tmpl(
      'A loan gives collateral only while it stays at or above this level. The lowest you can set now is {{floor}}: your top-up target plus a margin.',
      ['floor'],
    ),
    keepInvalid: 'Enter a health factor such as 1.80.',
    keepTooLow: tmpl('The keep level must be at least {{floor}}.', ['floor']),
    willWait: tmpl(
      'Your account is protected and this turns the shared top-up on or lowers its keep level, so it waits your protection delay ({{delay}}). What is in force now stays meanwhile.',
      ['delay'],
    ),
    locked: 'Your protected vault is locked, so this can’t be set now.',
    protectionUnread: 'We couldn’t read your protection settings, so we can’t say yet whether this change would wait a delay.',
    turnOn: 'Turn on',
    saveKeep: 'Save keep level',
    saving: 'Saving…',
    turnOff: 'Turn off',
    turningOff: 'Turning off…',
    turnOffHint: 'Turning it off applies at once and drops any waiting change.',
    notOwner: tmpl('Only the owner of borrowing #{{id}} can change its shared top-up.', ['id']),
    noBorrowing: 'This loan counts in no borrowing, so its collateral cannot move to another loan.',
    unknown: 'We couldn’t read the shared top-up of this loan’s borrowing. Try again shortly.',
    doneOn: 'Done. The shared top-up is on.',
    doneQueued: 'Done. The change waits your protection delay.',
    doneOff: 'Done. The shared top-up is off.',
  },
  refinance: {
    // #126 slice 3 — a loan in its fallback period is not settled, and no
    // request can be posted on it.
    inFallback:
      'This loan is in its fallback period, so it can’t take a refinance request. Its own page explains its options.',
    /** Shown when the request transaction was sent but its outcome could
     *  not be observed. The spending approval is deliberately LEFT IN
     *  PLACE here — if the request did land, a lender accepting it needs
     *  that approval to collect the payoff, and revoking it would break
     *  a commitment they are entitled to act on. */
    postedButUnconfirmed:
      'Your request was sent, but we could not confirm whether it went' +
      ' through. Check your open requests before trying again — if it did' +
      ' land, requesting a second time would create a duplicate. The' +
      ' spending approval has been left in place, because a lender' +
      ' accepting the request needs it to collect the payoff.',
    // Composed receipt lines (extracted from RefinanceFlow.tsx); catalog
    // refs (payoffNote, walletNote, guardrailNote, …) stay composed at
    // the call site.
    receiptYouMayOwe: tmpl(
      '~{{payoff}} to pay off this loan, settled automatically when a lender accepts. The new loan’s money, less its initiation fee, covers most of it; the rest comes from your wallet.',
      ['payoff'],
    ),
    feesTreasuryNote: tmpl(
      'The protocol’s {{cut}} cut of the payoff interest settles inside the payoff.',
      ['cut'],
    ),
    whenEndsComposed: tmpl(
      'When a lender accepts your request, when you cancel it, or {{branch}}.',
      ['branch'],
    ),
    // #3311 — the request is posted with the expiry the review fixed, so
    // its window counts from the review, not from the later send.
    expiresAfterDays: tmpl('when it expires {{days}} days after this review', ['days']),
    // #3311 — a review fixes the request's expiry; past this age (chain
    // time) the send refuses rather than post a shorter window.
    reviewStale: tmpl(
      'This review is more than {{minutes}} minutes old, so the request it describes would no longer run for the window it showed. Nothing was sent — review the request again.',
      ['minutes'],
    ),
    durationRange: tmpl('Between 1 and {{max}} days.', ['max']),
    consentLabel: 'I understand the payoff and wallet-balance terms below and agree to them.',
    receiptReceive: 'A new loan at your chosen terms the moment a lender accepts — your collateral moves to it automatically and this loan closes in the same transaction.',
    receiptLock: 'Nothing new — your existing collateral carries over to the new loan without ever unlocking.',
    title: 'Refinance this loan',
    blurb:
      'Post a request for a new loan on better terms. The moment a lender accepts it, your current loan is paid off and closed automatically in the same transaction — your collateral moves to the new loan without ever unlocking.',
    rateLabel: 'Highest yearly rate you’d accept',
    durationLabel: 'New loan length (days)',
    action: 'Review refinance request',
    confirm: 'Confirm — post refinance request',
    // The payoff wording is deliberately ALWAYS full-term: the
    // contract pays the exiting lender principal + full-term interest
    // on the remaining committed term REGARDLESS of the loan's stored
    // interest mode, and no rate shortfall applies (it was removed —
    // full-term is the lender's maximum entitlement).
    payoffNote:
      'The old loan’s payoff is always the loan amount plus the full remaining term’s interest — even if interest on the loan normally builds up day by day. That is the exiting lender’s fixed entitlement on an early exit.',
    walletNote: tmpl(
      `When a lender accepts, the new loan’s money, less its initiation fee, covers most of the payoff in the same transaction, so keep about {{topUp}} in your wallet (the interest portion plus the new loan’s initiation fee) while the request is open.`,
      ['topUp'],
    ),
    shortIsSafe:
      'If your wallet is short when a lender tries to accept, the acceptance simply fails — nothing is taken and your current loan continues unchanged.',
    // #544 — posting a request changes nothing about the loan until a
    // lender takes it; no match is guaranteed.
    noGuarantee:
      'A refinance request is not a guarantee that a lender will take it. Until one accepts, this loan keeps its due date and grace window; if none accepts in time, the loan can still default like any other. Be ready to repay it yourself if the request isn’t taken.',
    /** #2349 / #2355 r5-r6 — the order matcher cannot fill the request:
     *  the auto-refinance switch or the matcher's own master switch is off.
     *  Says only that the SETTING does not stop a direct accept — never
     *  that an accept will succeed (other things can stop it). */
    autoMatchOff:
      'Automatic matching of refinance requests is switched off on this deployment, so the order matcher will not fill your request. This setting does not stop a lender from accepting it directly.',
    /** #2355 r6 — the protocol is paused: every refinance completion,
     *  including a lender's direct accept, reverts until it resumes. */
    autoMatchPaused:
      'The protocol is paused right now, so no lender can accept your refinance request and the order matcher cannot fill it until the pause ends.',
    /** #2355 r1/r5/r6 — no current answer: still loading, or the latest read
     *  failed. Stated as unknown rather than omitted, so silence never
     *  implies matching is available. */
    autoMatchUnknown:
      'We can’t confirm this deployment’s refinance status right now, so whether the order matcher may fill your request, and whether the protocol is paused, stays unknown until the status loads.',
    /** #2355 r5-r6 — unpaused and both matcher switches on. Stated too, so
     *  every posture is a sentence and none is silence. */
    autoMatchOn:
      'Automatic matching of refinance requests is switched on for this deployment, so the order matcher may fill your request, as well as a lender accepting it directly.',
    periodicWarning:
      'This loan pays interest on a periodic schedule. If a payment period becomes overdue while the request is open, a lender’s acceptance will fail until the period is settled — keep the loan’s payments current.',
    done:
      'Refinance request posted. When a lender accepts it, this loan closes automatically — you don’t need to do anything else. You can cancel the request below (cancellation opens a few minutes after posting).',
    pending: tmpl(
      `Refinance request #{{offerId}} is live. When a lender accepts it, this loan closes automatically in the same transaction.`,
      ['offerId'],
    ),
    pendingChecking: tmpl(
      `Checking the state of refinance request #{{offerId}}…`,
      ['offerId'],
    ),
    pendingExpires: tmpl(
      `The request expires on {{date}} if nobody accepts it.`,
      ['date'],
    ),
    pendingAccepted:
      'Your refinance request was accepted — this loan is being replaced by the new one. Refresh in a moment to see the final state.',
    pendingLoanClosed:
      'This loan has since closed another way, so the request can no longer complete — cancel it to also remove its standing payoff approval.',
    pendingExpired: tmpl(
      `This refinance request expired on {{date}} — no lender can accept it any more, and it no longer holds up your other actions here. Cancel it below to also remove its standing payoff approval; the loan continues unchanged.`,
      ['date'],
    ),
    cancel: 'Cancel refinance request',
    cancelSoon:
      'Cancellation opens a few minutes after posting — try again shortly.',
    cancelled:
      'Refinance request cancelled and the payoff approval removed — this loan continues unchanged. If you have other listings or requests using the same token, restore their approvals from their cards.',
    cancelledRevokeFailed:
      'Refinance request cancelled — this loan continues unchanged. The standing payoff approval couldn’t be removed automatically; you can revoke it from your wallet’s token-approvals view.',
    allowanceShort:
      'The payoff approval no longer covers everything this request could pull — a lender’s acceptance could fail (an acceptance after the due date also pulls the late fee and extra interest). Restore it below or cancel the request.',
    balanceShort: tmpl(
      `Your wallet holds less than the ~{{topUp}} spare this request needs — a lender’s acceptance would fail right now. Top up your wallet or cancel the request.`,
      ['topUp'],
    ),
    reapprove: 'Restore the payoff approval',
    reapproved: 'Payoff approval restored — the request can complete again.',
    reapproveAborted:
      'This request is no longer completable (accepted, cancelled, or the loan closed) — nothing was approved. Refresh to see the latest state.',
    guardrailNote:
      'Your request carries its own expiry and on-chain guardrails: it can only complete at or below the rate you set here, and never after the expiry you see in this review.',
    // #1236 — a refinance can complete inside the grace window, and
    // the accept-time payoff then includes the same late fee repaying
    // charges. The disclosure and the past-due banner keep the quoted
    // figures honest; the approval covers the fee so a grace-window
    // acceptance can't fail on a short allowance.
    graceNote:
      'This loan is past its due date. A lender can still accept this request until the grace window ends, and the payoff already includes the late fee for being late (it grows a little each day).',
    lateFeeDisclosure: tmpl(
      `If a lender accepts after the loan’s due date, the payoff grows — the late fee for being late plus interest that keeps building up — by up to ~{{maxGrowth}} more for this request. The approval you grant covers that too, so a late acceptance can’t fail on it.`,
      ['maxGrowth'],
    ),
    expiresAtGraceEnd: tmpl(
      `when it expires with this loan’s grace window ({{date}}) — a refinance request can’t outlive the loan it replaces`,
      ['date'],
    ),
    // #2429 r2 — the record answered but the search for an older request it
    // does not name did not.
    leftoversFailed:
      'We couldn’t check this wallet’s offers just now for an older refinance request on this loan (one posted before the protocol kept a record of requests). Such a request can never be accepted and doesn’t hold the loan back, but it may still carry a standing payoff approval. If one is still open, you can cancel it under “Your open offers” on the Rate Desk; remove the token approval it relied on under “Standing token approvals” in Settings (Advanced mode) if nothing else needs it.',
    leftoversCapped:
      'This wallet has posted more offers since this loan’s offer was made than we can check here, so an older refinance request on this loan (one posted before the protocol kept a record of requests) may not be shown. Such a request can never be accepted and doesn’t hold the loan back, but it may still carry a standing payoff approval. If one is still open, you can cancel it under “Your open offers” on the Rate Desk; remove the token approval it relied on under “Standing token approvals” in Settings (Advanced mode) if nothing else needs it.',
    pendingUntakeable:
      'This refinance request can never be accepted: it isn’t the request the protocol has on record for this loan (it was posted before that record existed, or a newer request replaced it). It does not hold the loan back. Cancel it below to remove it. Its payoff approval is not removed with it, because the same approval serves every refinance request this wallet posts on this token; if nothing else needs it, remove it under “Standing token approvals” in Settings (Advanced mode).',
    // #3205 — the borrower position moved since the request was posted.
    pendingMoved:
      'This refinance request can no longer be accepted: the borrower position NFT moved (to another wallet, or away and back) after it was posted, and a request completes only while the position has not moved since. It does not hold the loan back. Only the wallet that posted it can cancel it before it expires; after that, anyone can. The position’s current holder can post a new request.',
    // #3205 — the chain says the request no longer stands, reason unnamed.
    pendingNotStanding:
      'The protocol no longer counts this refinance request as standing, so no lender can accept it: since it was posted, the borrower position NFT has moved, or another wallet now holds it. It does not hold the loan back. Only the wallet that posted it can cancel it before it expires; after that, anyone can.',
    // #2429 r3 — cancelling a leftover never revokes the shared approval.
    cancelledLeftoverApprovalKept:
      'Request cancelled. Its payoff approval was left in place, because the same approval serves every refinance request this wallet posts on this token. If nothing else needs it, remove it under “Standing token approvals” in Settings (Advanced mode).',
    pendingPastGrace:
      'This loan has passed its due date and grace window, so no lender can accept this request any more — it no longer holds up your other actions here. Cancel it below to also remove its standing payoff approval.',
    cadenceChangeNote:
      'Your current loan pays interest on a schedule. The replacement loan will NOT — its interest settles when it closes. Make sure that cash-flow change is what you want.',
    multiStepNote:
      'Posting takes up to three wallet confirmations (guardrails, payoff approval, the request itself). If you stop partway, the earlier steps stay in place on-chain until you finish posting or cancel — cancelling also removes the approval.',
    partialBlockedByPending:
      'A refinance request is live for this loan. A partial repayment would change the amount and make that request permanently unacceptable — cancel the refinance request first.',
    precloseBlockedByPending:
      'A refinance request is live for this loan. Closing early now would strand it — cancel the refinance request first.',
    // #2406 r1 — the live check just before a borrower action that would
    // change or settle the loan found an open request.
    // #2406 r2 — posting a second request while one is already open.
    alreadyOpen:
      'A refinance request is already open on this loan — perhaps from another device — so nothing was posted. The protocol allows one request per loan: cancel this one first, or wait until a lender takes it. Waiting for it to expire is not enough — an expired request still has to be cancelled before a new one can be posted.',
    // #2424 r7 — posting a new request while the holder's own expired one
    // was never cancelled: the protocol refuses the new one until it is.
    expiredBlocksNew:
      'Your earlier refinance request for this loan has expired but was never cancelled, so a new one can’t be posted yet. Cancel the expired request first — it may still hold collateral or a token approval — then post again.',
    liveBlocksSettlement:
      'A refinance request is open on this loan. This would change or settle the loan and leave the request impossible to fill, so nothing was sent — cancel the refinance request first.',
    // #2391 — requests are found on chain from the borrower's own offers;
    // when that check could not answer, the surfaces a request would be
    // stranded by hold back rather than guess "none".
    uncheckedBlocks:
      'We couldn’t check whether a refinance request is open on this loan, so changing the loan here is held back for now — a request made for the loan as it stands would be stranded. Please try again in a moment.',
    // #2406 r3 — the check was cut short by its page cap, which a retry
    // will not change, so it must not say "try again".
    cappedBlocks:
      'This wallet has posted more offers since this loan’s offer was made than we can check here, so we can’t confirm that no refinance request is open on this loan. Changing the loan here is held back — a request made for the loan as it stands would be stranded. Full repayment stays open.',
    // #2406 r3 — a chooser row whose card is held back by an open request.
    heldByPending:
      'A refinance request is open on this loan, and this would leave it impossible to fill — cancel the refinance request first.',
    // #2406 r3 — the full-repayment review while the check has not answered.
    repayWarnUnchecked:
      'We haven’t confirmed whether a refinance request is open on this loan — one may have been posted from another device. If one is, repaying settles the loan and the request can never complete; cancel it afterwards from the wallet that posted it, which also removes its standing payoff approval.',
    // #2406 r4 — the confirm-time live check found a request (or could not
    // answer) after the review had said nothing; the review now says it.
    repayRecheck:
      'We just checked again and a refinance request may be open on this loan, so nothing was sent yet. The review now says what repaying would do to it — confirm again to repay.',
    // #2406 r4 — the viewer's own scan (they are not the holder) hit its
    // page cap, so a request they posted could exist unseen.
    ownScanCapped:
      'This wallet has posted more offers since this loan’s offer was made than we can check here. If it posted a refinance request for this loan while it held the borrower position, this page can’t show it. If it is still open, you can cancel it under “Your open offers” on the Rate Desk (an expired request is not listed there); either way, remove the token approval it relied on under “Standing token approvals” in Settings (Advanced mode) if nothing else needs it.',
    // #2406 r5 — the viewer's own scan failed (may answer on retry).
    ownScanFailed:
      'We couldn’t check this wallet’s own offers just now. If it posted a refinance request for this loan while it held the borrower position, this page can’t show it yet — try again in a moment. If it is still open, you can cancel it under “Your open offers” on the Rate Desk (an expired request is not listed there); either way, remove the token approval it relied on under “Standing token approvals” in Settings (Advanced mode) if nothing else needs it.',
    repayWarnPending:
      'A refinance request is still live for this loan. Repaying settles the loan, after which the request can never complete — cancel it from its card afterwards (that also removes its standing payoff approval); until then it just sits until it expires.',
    // #1558 — the payoff is paid through the request's single-use payoff
    // permit. Used wherever the Diamond has the permit entry; the approval
    // wording above serves a Diamond deployed before it (#3074).
    permit: {
      signDisclosure: tmpl(
        'You’ll sign a payoff permit for at most {{amount}}: your wallet’s share of the payoff if a lender accepts at the last moment this request allows. The new loan’s money, less its initiation fee, pays the rest of the payoff straight to your current lender. Whoever completes the refinance can use the permit once, only for your share at that moment, so the rest of it is never taken. It lapses when the request ends, and nothing stays approved to the protocol.',
        ['amount'],
      ),
      permit2ApprovalNote:
        'If your wallet hasn’t approved Permit2 (Uniswap’s permit contract) for this token for at least that amount, you approve it first. That approval moves nothing on its own: Permit2 pays only against a signature you make.',
      growthDisclosure: tmpl(
        'If a lender accepts after the loan’s due date, the payoff grows (the late fee plus interest that keeps building up) by up to ~{{maxGrowth}} more for this request. The permit covers that too, so a late acceptance can’t fail on it.',
        ['maxGrowth'],
      ),
      multiStepNote:
        'Posting takes up to five wallet steps: the guardrails, the Permit2 approval if needed, the request, your signature on the payoff permit, and the transaction that attaches it. If you stop after the request is posted, it stays open without a permit and no lender can complete it; sign the permit from the request’s card, or cancel the request.',
      done:
        'Refinance request posted with its payoff permit. When a lender accepts it, this loan closes automatically — you don’t need to do anything else. You can cancel the request below (cancellation opens a few minutes after posting).',
      postedWithoutPermit:
        'Your refinance request is posted, but its payoff permit isn’t attached, so no lender can complete it yet. Sign the permit from the request’s card below, or cancel the request.',
      postedButUnconfirmed:
        'Your request was sent, but we could not confirm whether it went through. Check your open requests before trying again — if it did land, requesting a second time would create a duplicate. If it landed, sign its payoff permit from the request’s card.',
      quoteUnavailable:
        'We couldn’t read this loan’s payoff from the protocol just now, so the request can’t be reviewed yet. Please try again in a moment.',
      issue: {
        missing:
          'No payoff permit from this wallet is attached to this request, so a lender’s acceptance would fail. Sign one below or cancel the request.',
        unread:
          'We couldn’t check whether this request’s payoff permit is still unused, so we can’t say that a lender’s acceptance would go through. Check again in a moment, or sign a new one below.',
        spent:
          'This request’s payoff permit has already been used, so a lender’s acceptance would fail. Sign a new one below or cancel the request.',
        expired:
          'This request’s payoff permit has expired, so a lender’s acceptance would fail. Sign a new one below or cancel the request.',
        lapsesEarly:
          'This request’s payoff permit expires before the request does, so a later acceptance would fail. Sign a new one below or cancel the request.',
        short:
          'This request’s payoff permit allows less than your wallet’s share of the payoff can reach before the request ends (an acceptance after the due date also pulls the late fee and extra interest, and a raised initiation-fee rate raises the share), so a later acceptance could fail. Sign a new one below or cancel the request.',
        permit2Short:
          'Your wallet’s approval of Permit2 for this token no longer covers your wallet’s share of the payoff, so a lender’s acceptance would fail. Sign the payoff permit again below; it raises that approval first.',
      },
      sign: 'Sign the payoff permit',
      attaching:
        'Your refinance request is posted. Approve Permit2 if your wallet asks, then sign the payoff permit and confirm the transaction that attaches it. Until the permit is attached, no lender can complete the request.',
      attachFailed: tmpl(
        'The payoff permit wasn’t attached, so no lender can complete this request on it yet ({{reason}}). Sign it again below or cancel the request.',
        ['reason'],
      ),
      quoteUnread: 'the figure to sign for could not be read',
      // The figure is above the one last shown: nothing was signed.
      shareRaised:
        'Nothing was signed: the most your wallet can owe for this request is now higher than the figure you were shown. The new figure is below. Sign the permit for it if you agree, or cancel the request. Until a permit is attached, no lender can complete the request.',
      signed: 'Payoff permit attached — the request can complete.',
      // #3042 — the wallet's share of the payoff is zero (nothing to pay
      // beyond what the new loan's money covers), so no permit is asked for.
      notNeeded:
        'Your refinance request is posted. Your wallet owes nothing when a lender accepts it, so no payoff permit is needed and the request can complete as it is.',
      attachUnconfirmed:
        'Your refinance request is posted and its payoff permit was sent, but whether the permit attached isn’t confirmed yet. The request’s card shows the permit once the chain does; sign again only if the card still says it is missing.',
      signAborted:
        'This request is no longer completable (accepted, cancelled, or the loan closed), so nothing was signed. Refresh to see the latest state.',
      cancelled:
        'Refinance request cancelled — this loan continues unchanged. Its payoff permit named this request, so it can never be used, and nothing stays approved to the protocol for it.',
      pendingLoanClosed:
        'This loan has since closed another way, so the request can no longer complete. Cancel it to remove it.',
      pendingExpired: tmpl(
        `This refinance request expired on {{date}} — no lender can accept it any more, and it no longer holds up your other actions here. Cancel it below to remove it; the loan continues unchanged.`,
        ['date'],
      ),
      pendingPastGrace:
        'This loan has passed its due date and grace window, so no lender can accept this request any more — it no longer holds up your other actions here. Cancel it below to remove it.',
      pendingUntakeable:
        'This refinance request can never be accepted: it isn’t the request the protocol has on record for this loan (a newer request replaced it). It does not hold the loan back. Cancel it below to remove it.',
    },
  },

  approvals: {
    title: 'Standing token approvals',
    blurb:
      'These are the spending permissions your wallet has granted Vaipakam’s contract for tokens your loans and offers touch. Some flows set them on purpose (such as a sale listing’s settlement); anything left over from an abandoned attempt can be removed here.',
    revokeWarning:
      'Careful: if a live request on one of your loans depends on a token’s approval, revoking it makes that flow fail until you restore it from its card — the card will warn you within moments.',
    scopeNote:
      'This list covers tokens seen in your Vaipakam loans and offers on this network. Approvals granted to other apps or for other tokens aren’t shown — your wallet’s own token-approvals view remains the complete picture.',
    none: 'No standing approvals to Vaipakam found for your known tokens.',
    // #1247 PAG-006 — the checked-token window's widen affordance.
    // Same one-click honesty as lists.showMore.
    checkMore: tmpl(`Check {{count}} more tokens`, ['count'], {
      one: `Check {{count}} more token`,
    }),
    checkMoreUnchecked: tmpl(
      `Check {{next}} more tokens ({{total}} unchecked)`,
      ['next', 'total'],
    ),
    loading: 'Reading your standing approvals…',
    unavailable:
      'We couldn’t read your approvals right now — please try again in a moment.',
    sourcesUnavailable:
      'We couldn’t load your loans and offers just now, so this list can’t be built completely — rather than show a partial picture, try again in a moment.',
    // #2536 — the lists answered, but from the slower backup source:
    // the rows shown are real, a just-changed position's token may not be.
    sourcesDegraded:
      'Your loan or offer list was read from the backup source just now, which can trail the chain by a minute or two, so a token from a position opened or received very recently may be missing from this list. It appears once the backup source catches up.',
    // #2536 — a part of the offer list neither source could read (held
    // offers on an older deployment, with the backup source down too).
    sourcesPartial:
      'Part of your offer list could not be read just now, so tokens from offers you hold may be missing from this list, however old those offers are. Try again in a moment.',
    revoke: 'Revoke',
    staleNote:
      'We couldn’t refresh this list just now — the rows shown may be slightly stale. Revoking still works.',
    revoked: tmpl(
      `Approval removed for {{symbol}}. If a live request or listing needed it, its card will warn and offer a restore.`,
      ['symbol'],
    ),
  },

  positionLookup: {
    title: 'Look up a position',
    // #4358 — one paste box: a token link or a wallet address, never a bare id.
    lede2:
      'Vaipakam position NFTs carry real claim rights: whoever holds one controls that side of its loan. Paste a token’s link, or the wallet offering it, to check it straight from the blockchain.',
    placeholder2: 'Paste a token link or a wallet address',
    check: 'Check',
    pasteHelp:
      'A token link is the token’s page on a marketplace or a block explorer. A wallet address lists the Vaipakam positions that wallet holds on every one of our networks.',
    pasteBareTokenId:
      'A token number alone can’t say which token you were offered: the same number exists on every network and on every NFT contract. Paste the token’s link from the marketplace or explorer instead.',
    pasteBadChecksum:
      'This address fails its checksum: a letter has the wrong case, so it was mistyped or changed. Copy it again from where you found it.',
    pasteUnknownLink: tmpl(
      `We can’t read a token from this {{site}} link. Paste the token’s page on OpenSea, Magic Eden, Rarible or a block explorer, or the holder’s wallet address.`,
      ['site'],
    ),
    pasteUnreadable: 'That isn’t a token link or a wallet address.',
    // The red verdict for a link to a token that is not ours.
    notOursTitle: 'Not a Vaipakam position',
    foreignContractBody: tmpl(
      `This link points to a token at another contract on {{chain}}. Vaipakam positions on {{chain}} live only at the contract below. Whatever its name or picture, this token is not a Vaipakam position.`,
      ['chain'],
    ),
    foreignNetworkBody: tmpl(
      `This link points to a token on {{chain}}, where this site has no Vaipakam contract. It is not a Vaipakam position here.`,
      ['chain'],
    ),
    linkContractLabel: 'Contract in the link',
    // A wallet's positions, network by network.
    walletTitle: 'Vaipakam positions in this wallet',
    walletLabel: 'Wallet',
    networkChecking: tmpl(`{{chain}}: checking…`, ['chain']),
    networkPositions: tmpl(`{{chain}}: {{count}} positions`, ['chain', 'count'], {
      one: '{{chain}}: {{count}} position',
    }),
    networkNone: tmpl(`{{chain}}: none`, ['chain']),
    networkFailed: tmpl(`Couldn’t check {{chain}} right now`, ['chain']),
    networkLimited: tmpl(`{{chain}}: too many checks, try again in a minute`, ['chain']),
    networkUnverified: tmpl(`{{count}} more couldn’t be confirmed on the blockchain right now`, ['count'], {
      one: '{{count}} more couldn’t be confirmed on the blockchain right now',
    }),
    networkTruncated: 'more than one check covers, so only the first are shown',
    tooManyChecks: 'Too many checks, try again in a minute.',
    // Every negative here is what the indexer's record shows, never a
    // verdict on a token: the record can trail the chain (Codex r4, r6).
    noneAnywhere: 'Our record shows no Vaipakam positions held by this wallet on any of our networks.',
    noneAnywhereOffer:
      'Our record can trail the blockchain, as shown below. To check a token you were offered from this wallet, paste its link: that reads the token itself on the blockchain.',
    nonePartial:
      'Our record shows no Vaipakam positions on the networks we could check. Some networks couldn’t be checked, as listed above, so check again before relying on this.',
    onlyOursNote:
      'Only Vaipakam positions appear here. A position received in the last few minutes may not be listed yet. To check one token, paste its link.',
    lagNote:
      'Positions are found from our record of each network, which can trail the blockchain by a few minutes, and each one is checked on the blockchain before it is shown. A position received in the last few minutes may not appear yet.',
    lagAges: tmpl(`Our record was last updated: {{list}}.`, ['list']),
    lagAgeUnderMinute: tmpl(`{{chain}} under a minute ago`, ['chain']),
    lagAgeMinutes: tmpl(`{{chain}} {{count}} minutes ago`, ['chain', 'count'], {
      one: '{{chain}} {{count}} minute ago',
    }),
    lagUnknown: 'We couldn’t read how far our record trails the blockchain right now.',
    // One card per position; tapping it opens the full check.
    cardTitle: tmpl(`Position #{{id}}`, ['id']),
    cardOpen: tmpl(`Open the full check of position #{{id}} on {{chain}}`, ['id', 'chain']),
    sideLender: 'Lender side',
    sideBorrower: 'Borrower side',
    sideUnknown: 'Side not read',
    statusOffer: 'Offer open',
    statusActive: 'Loan running',
    statusRepaid: 'Loan repaid',
    statusDefaulted: 'Loan defaulted',
    statusLiquidated: 'Loan liquidated',
    statusClosed: 'Loan closed',
    statusFallback: 'Collateral sale pending',
    statusUnknown: 'Status not read',
    cardLoan: tmpl(`Loan #{{id}}`, ['id']),
    loanOnNetwork: tmpl(`#{{id}} on {{chain}}`, ['id', 'chain']),
    cardOffer: tmpl(`Offer #{{id}}`, ['id']),
    cardRouteOpen: 'A protocol route is open',
    cardRouteUnknown: 'Route not read',
    cardLocked: 'Holder lock on',
    cardLockUnknown: 'Holder lock not read',
    // The full check of one token on a named network.
    tokenNetwork: tmpl(`Checked on {{chain}}.`, ['chain']),
    unknownNetworkRoute: 'This site has no Vaipakam contract on that network.',
    badTokenRoute: 'That isn’t a position token number.',
    checking: 'Checking this token on-chain…',
    checkFailed: 'We couldn’t check this token right now — please try again in a moment.',
    liveTitle: tmpl(`Token #{{id}} is live on this network`, ['id']),
    ownerLabel: 'Current holder',
    roleLabel: 'Side it controls',
    roleLender: 'Lender side — its holder collects the repayment or recovery.',
    roleBorrower: 'Borrower side — its holder repays and reclaims the collateral.',
    roleUnknown: 'We couldn’t read this token’s role details right now.',
    loanLabel: 'Linked loan',
    offerLabel: 'Created for offer',
    offerValue: tmpl(
      `#{{offerId}} — this token was minted for an offer that hasn’t become a loan yet.`,
      ['offerId'],
    ),
    positionRowLabel: 'Your position NFT',
    positionRowNote: tmpl(
      `— holds this loan’s {{role}} rights; verify any position NFT before trusting it.`,
      ['role'],
    ),
    // #3205: an open route does not stop a transfer; a transfer stops the
    // route from completing.
    routeLabel: 'Open protocol route',
    routePrecloseOffset:
      'A preclose-by-offset is open on this token. It can still be transferred, but after a transfer the offset can no longer complete and can only be cancelled.',
    routeSale:
      'A position sale listing is open on this token. It can still be transferred, but after a transfer the sale can no longer complete and the listing can only be cancelled.',
    routePrepayListing:
      'A collateral listing is open on this token. It can still be transferred, but after a transfer the listing can no longer complete and can only be cancelled.',
    routeSwapToRepayIntent:
      'A repay-from-collateral auction is open on this token: collateral is committed to a live order to repay the loan. The token can still be transferred, but after a transfer the auction can no longer settle and can only be cancelled.',
    routeUnrecognized:
      'A protocol route this app version doesn’t recognise is open on this token. A transfer may stop it from completing.',
    routeUnknown:
      'We couldn’t read whether a protocol route is open on this token right now — re-check before relying on a transfer leaving it intact.',
    // #4245 — this token's own verdict, from the chain's dead-route read.
    routeDead:
      'This token has moved since the route opened, so the route can no longer complete. Anyone can now cancel it to close it out.',
    routeDeadUnknown:
      'We couldn’t check whether this route can still complete. If the token has moved since the route opened, it can’t, and it can only be cancelled.',
    holderLockLabel: 'Holder lock',
    holderLocked:
      'The current holder’s position NFTs are held in place, by a lock of their own or by their vault: this token can’t be transferred until that ends, and an unlock waits.',
    holderLockUnknown:
      'We couldn’t read whether the current holder’s position NFTs are locked — don’t rely on this token being transferable until this reads clean.',
    sanctionsLabel: 'Compliance status',
    sanctionsFlagged:
      'The current holder is compliance-flagged: this NFT cannot be transferred in or out of their wallet, and its claims stay frozen until the flag clears. Do not buy this token expecting delivery.',
    sanctionsUnknown:
      'We couldn’t check the holder’s compliance status right now — a flagged holder would mean the token can’t be transferred, so re-check before relying on it.',
    collateralLabel: 'Collateral locked now',
    collateralUnknown: 'We couldn’t read this token’s collateral right now.',
    inKindLabel: 'Default payout',
    inKindBasketNote:
      'At least one of these collateral assets has no market the platform can sell it in right now. If the borrower of the linked loan defaults, this claim can be paid partly or fully in the collateral assets themselves instead of the lent asset. Value what you would actually receive before buying this position.',
    inKindNote:
      'If the borrower of the linked loan defaults, this claim pays out the loan’s raw collateral in kind — the protocol does not price or sell it for you. Value what you would actually receive before buying this position.',
    liveNote:
      'Live means exactly this: the token exists here and its holder controls the linked position. It does not vouch for the loan’s health or the other side’s behaviour.',
    // #745 — a copied verifier can render any verdict and add a "connect
    // to confirm" step that drains the wallet. The real one never asks.
    readOnlyTitle: 'This check never needs your wallet',
    readOnlyBody:
      'It only reads the blockchain. Nothing on this page asks you to connect a wallet, sign a message, or approve a transfer. If a page claiming to look up Vaipakam positions asks for any of those, it is not ours: close it.',
    // #4358 — one plain line a reader can hold any copy of this page to.
    fakePageLine:
      'Vaipakam never asks you to connect a wallet or sign anything to look up a position. If a lookup page does, it is fake.',
    contractLabel: tmpl(`Vaipakam contract on {{chain}}`, ['chain']),
    contractWhy:
      'That address is what makes a token a Vaipakam position. A token’s name and picture can be copied by anyone; its contract address cannot.',
    explorerLink: tmpl(`See token #{{id}} on {{explorer}}`, ['id', 'explorer']),
    explorerNote:
      'An independent view of the same contract, run by the block explorer rather than by Vaipakam. It can lag a few blocks behind this page.',
    // #2529 — the three-way verdict. "Retired by the protocol" stays
    // generic on purpose: a position token stops existing for more than
    // one reason, and without a history lookup the page must not name one.
    retiredTitle: tmpl(`Token #{{id}} was retired on this network`, ['id']),
    retiredBody:
      'This token existed here and has since been retired by the protocol, so it no longer carries any claim or role. Treat any offer to sell or transfer it as worthless.',
    neverMintedTitle: tmpl(`Token #{{id}} has never been minted on {{chain}}`, ['id', 'chain']),
    neverMintedBody2: tmpl(
      'No position NFT with this id has been created on {{chain}}. A link to a token on another network opens the check on that network.',
      ['chain'],
    ),
    goneTitle: tmpl(`Token #{{id}} does not currently exist on this network`, ['id']),
    // This network's contracts predate the view that tells the two apart.
    goneBody:
      'Either it was retired by the protocol, or it was never minted here at all — this network’s contracts don’t record which. Treat any offer to sell or transfer this token id as worthless on this network.',
    goneBodyUnchecked:
      'Either it was retired by the protocol, or it was never minted here at all — we couldn’t check which just now; reloading retries. Treat any offer to sell or transfer this token id as worthless on this network.',
  },

  // T-054 stuck-token recovery — deliberately UNLISTED (no nav or
  // Settings entry; reachable only from the Help explainer below and a
  // direct URL): a user dust-poisoned by a stranger must read WHY
  // recovering unknown dust is dangerous before they can find the
  // button — accidental recovery of sanctioned dust locks the feature
  // for their vault. The literal CONFIRM the user types is a UI
  // friction constant, not translatable copy (same rule as signing
  // text).
  recover: {
    title: 'Claim stuck tokens',
    lede:
      'For tokens that were sent straight to your vault address outside the app. Until you claim them they aren’t part of your vault balance and can’t be used or withdrawn. This flow adds them to your vault balance after you declare where they came from; you can then withdraw them like anything else in your vault.',
    // Same alignment as the Help card (Codex #1547 r2): the
    // consequence is a wallet-wide new-position block, not a
    // feature-level lock.
    helpFirst:
      'If you haven’t read the Help page’s explainer on stuck tokens yet, start there — recovering tokens you don’t recognise can get your wallet blocked from all new positions.',
    wrongChain: 'Switch your wallet to a supported network to use recovery.',
    // Fail-safe blocked state (spec: "if sanctions-oracle checks are
    // unavailable the app should surface a fail-safe blocked state"):
    // recovery HARD-REQUIRES the screening oracle on-chain
    // (SanctionsOracleUnavailable) — with it unset, every attempt
    // reverts, so don't let anyone sign into that.
    unavailableTitle: 'Recovery isn’t available on this network yet',
    unavailableBody:
      'This flow depends on the screening service that decides a recovery’s outcome, and it isn’t configured on this network. Nothing can be recovered until it is — your tokens stay exactly where they are.',
    // A FAILED availability check is not the same statement as a
    // confirmed-missing screening service (Codex #1547 r6): the first
    // is a temporary read problem the user can retry out of, the
    // second is a permanent property of the network. Both still fail
    // CLOSED (no form), but only this one is recoverable in place.
    unavailableUnreachableTitle: 'We couldn’t check whether recovery is available',
    unavailableUnreachableBody:
      'The check that decides whether recovery can run on this network didn’t answer — most likely a passing network problem, not anything about your tokens. Nothing has been sent and nothing has moved. Try the check again in a moment.',
    retryCheck: 'Check again',
    checkingAvailability: 'Checking whether recovery is available here…',
    formTitle: 'What arrived, and from where',
    tokenLabel: 'Token contract address',
    tokenMeta: tmpl('{{symbol}} · {{decimals}} decimals', ['symbol', 'decimals']),
    maxRecoverable: tmpl('Recoverable surplus: {{amount}}', ['amount']),
    tokenLookupFailed:
      'We couldn’t read this token’s details — check the address and try again.',
    // Asset kinds (#3096): the one flow adopts every kind the contract
    // takes. An NFT is named by its collection and token id; an ERC-721
    // is one of a kind, so it has no amount to type.
    collectionLabel: 'Collection contract address',
    tokenIdInvalid: 'Enter the token ID as a whole number.',
    nftMeta: tmpl('{{label}} · Recoverable: {{amount}}', ['label', 'amount']),
    // Both NFT standards require the contract to say which standard it
    // follows; one that does not say so is not read under the kind the
    // user picked.
    wrongStandard: tmpl(
      'This contract doesn’t report itself as {{standard}}, so nothing can be added under that kind. Check the kind and the address.',
      ['standard'],
    ),
    nftAmountFixed: 'An ERC-721 token is one of a kind, so the amount is always 1.',
    multiAmountNote: 'Enter a whole number of copies of this token ID.',
    reviewKind: 'Kind',
    // The zero address passes a plain address check but is nobody's
    // wallet (Codex #1547 r9) — it is the burn / "not set" sentinel, and
    // declaring it would have the user sign an ownership statement about
    // an address no one controls.
    errZeroAddress:
      'That’s the all-zero address (0x0000…0000) — it belongs to no one and can’t be used here. Enter the real address.',
    sourceLabel: 'Sender address (a wallet you control)',
    sourceHint:
      'The address these tokens actually came from. Declaring it here asserts on-chain that it belongs to you or acted with your permission.',
    amountLabel: 'Amount to recover',
    overMax: 'That’s more than the recoverable surplus for this token.',
    // Excess fractional digits are REJECTED before parsing (Codex
    // #1547 r2) — parseUnits would silently ROUND them into a
    // different base-unit amount than the user typed.
    errTooManyDecimals: tmpl(
      'That amount has more decimal places than this token supports ({{decimals}} max) — trim the extra digits.',
      ['decimals'],
    ),
    // Metadata-optional tokens (Codex #1547 r1): decimals() is OPTIONAL
    // in ERC-20 — when the token doesn't report it, amounts are taken
    // as raw base units (integers) rather than blocking recovery.
    rawUnitsNote:
      'This token doesn’t report a decimal format, so enter the amount in raw base units — whole numbers only.',
    review: 'Review recovery',
    warningTitle: 'Read this before recovering',
    // The first warning states the REAL consequence of a sanctioned
    // declaration (Codex #1547 r2): the wallet is flagged protocol-wide
    // and every new-position action is blocked — not just this feature.
    warnings: [
      'If the sender you declare is on the sanctions list, your wallet is flagged and every new-position action is blocked — creating or accepting offers, adding to your vault, recovery and the like. Existing loans can still be repaid or closed. The flag lifts only if that address is later removed from the sanctions oracle.',
      'Nothing leaves your vault here: the tokens are added to your vault balance, and from then on they can only leave through an ordinary withdrawal from your vault.',
      'If you did not send these tokens yourself, do not recover them. Unsolicited “dust” never affects your balances or deals — leaving it in place costs you nothing.',
    ],
    reviewTitle: 'Confirm your declaration',
    reviewToken: 'Token',
    reviewSource: 'Declared sender',
    reviewAmount: 'Amount',
    reviewWarnSanctions:
      'Declaring a sanctions-listed sender locks recovery for your vault until that address leaves the oracle’s list — the same lock the protocol applies to any sanctioned address.',
    reviewWarnOwnership:
      'Signing asserts, as a typed wallet signature, that the declared sender is a wallet you control or that acted with your permission.',
    // Introduces the verbatim on-chain declaration text on the review
    // card (Codex #1547 r1). The declaration ITSELF is deliberately NOT
    // in this catalog — it is contract-fixed English whose keccak256
    // must equal the on-chain RECOVERY_ACK_TEXT_HASH, so it must never
    // be translated or reworded (see RECOVERY_ACK_TEXT in Recover.tsx).
    ackTextIntro: 'You are signing this exact declaration:',
    // The declaration itself is contract-fixed English — its keccak256
    // must equal the on-chain RECOVERY_ACK_TEXT_HASH, so translating
    // the signed bytes is impossible. Rendering ONLY English left a
    // non-English reader attesting, in a language they may not read,
    // that they understood what they were attesting to (Codex #1563
    // r8). These two keys add a clearly-labelled reading aid beside it;
    // the label must keep saying which of the two is authoritative.
    ackTextTranslationLabel:
      'In your language, so you can read what it says. The English above is the exact text you sign:',
    // NOT a second copy of the declaration — the declaration itself,
    // imported from its single definition. Two independent literals
    // could silently diverge, leaving the aid explaining the OLD text
    // while the user signs the new one (Codex #1563 r11). Translators
    // overwrite this per locale; English is the signed text verbatim,
    // which is what makes each locale's value a translation OF what is
    // being signed.
    ackTextTranslation: RECOVERY_ACK_TEXT,
    // The declaration asserts the user has read the Advanced User
    // Guide's stuck-token section — so the review card (and the Help
    // explainer) must LINK it (Codex #1547 r5). Named exactly as the
    // signed text calls it so the two are unmistakably the same thing.
    guideLinkLabel: 'Read the Advanced User Guide section on stuck tokens',
    confirmPrompt: 'Type CONFIRM to enable signing',
    sign: 'Sign & add to vault',
    // Distinct busy label for the pre-sign checks + wallet-signature
    // window (Codex #1547 r1): the review controls lock from the moment
    // the sign button is pressed, before the transaction exists.
    signing: 'Waiting for your wallet…',
    submitting: 'Submitting…',
    successTitle: 'Tokens added to your vault',
    // Nothing moves on an adoption: the tokens are already in the
    // vault, and the vault balance rises by exactly the amount adopted.
    successBody: tmpl(
      '{{amount}} {{symbol}} is now part of your vault balance. Withdraw it from your vault whenever you like.',
      ['amount', 'symbol'],
    ),
    // The outcome the network recorded names a DIFFERENT token from the
    // one this attempt looked up (Codex #1547 r10) — the shape a
    // wholesale wallet replacement can produce. We hold no decimals or
    // symbol for that token, so the honest statement is the raw amount
    // plus the address, never this attempt's formatting applied to
    // someone else's numbers.
    successBodyUnknownToken: tmpl(
      '{{amount}} of the token at {{token}} is now part of your vault balance. That isn’t the token this page looked up — your wallet appears to have replaced the transaction — so the amount is shown in the token’s smallest units. Open the transaction to see the full detail.',
      ['amount', 'token'],
    ),
    viewTx: 'View the transaction',
    // The completed-recovery card's way back to a blank form (Codex
    // #1547 r15). Named for what it actually starts — a wallet can hold
    // more than one unsolicited token, and this outcome is decoded from
    // the receipt, so nothing about the finished attempt is unresolved.
    recoverAnother: 'Recover another token',
    // The BANNED outcome card must state the WHOLE consequence (Codex
    // #1547 r14). This card renders ahead of the generic sanctioned-
    // wallet gate (the r2 ordering rule), so it is the only
    // post-transaction status this user sees — a body that named only
    // "recovery is locked" left them to discover the protocol-wide
    // block by hitting it on some other page. Worded to match the
    // standing warning and the Help explainer (both fixed in r2) so all
    // three surfaces say the same thing.
    bannedTitle: 'Your wallet is flagged — new positions are blocked',
    bannedBody: tmpl(
      'The sender you declared ({{source}}) is on the sanctions list, so your wallet is flagged and every new-position action is blocked — creating or accepting offers, adding to your vault, recovery and the like. Existing loans can still be repaid or closed. Nothing moved — the tokens stayed where they were.',
      ['source'],
    ),
    bannedAutoUnlock:
      'The block lifts automatically if that address is later removed from the sanctions oracle.',
    errTitle: 'Recovery didn’t go through',
    // Terminal unknown-outcome card (Codex #1547 r3): a success receipt
    // whose logs carry NO decodable outcome event must NOT bounce back
    // to review with the sign button re-armed — the recovery may
    // already have completed, and signing again would double-submit.
    // The card is terminal: transaction link + start over, never
    // sign-again.
    //
    // The body must not contradict the card it sits on (Codex #1547
    // r10). This variant is a CONFIRMED receipt: the record has already
    // been cleared and Start over is rendered right below, so the old
    // "do not sign again / refresh the page" wording told the user the
    // opposite of what the card offers. Starting over here is
    // deliberately permitted — the transaction's fate is settled — so
    // the copy sends the user to the transaction first and then frames
    // the action honestly as a SEPARATE new recovery.
    unknownOutcomeTitle: 'Transaction confirmed — outcome unknown',
    unknownOutcomeBody:
      'The transaction went through, but we couldn’t read from it what the recovery actually did. Open the transaction to see what happened before deciding anything. Starting over below does not repeat or undo it — it begins a completely separate recovery, and it can only move what is still sitting in your vault.',
    // Broadcast-but-unconfirmed variant (Codex #1547 r4): the wallet
    // returned a transaction hash but the confirmation couldn't be
    // read (RPC drop, wallet disconnect mid-wait). The tx may still
    // mine, so this must NOT claim it "went through" — and must not
    // bounce the user back to a re-armed sign button either.
    unknownOutcomePendingTitle: 'Transaction submitted — result unconfirmed',
    // Points at the reconcile button rather than "refresh the page"
    // (Codex #1547 r5): a page refresh would DISCARD the transaction
    // hash, and a fresh attempt over an already-mined recovery would
    // recover a second time.
    unknownOutcomePendingBody:
      'The transaction was submitted, but we couldn’t read its confirmation — it may still complete in the background. Do not sign again: check it again below once it has had a moment to settle, or open the transaction link to see what happened.',
    // HASHLESS variant (Codex #1547 r8): the app asked the wallet to
    // authorise and send the recovery and the wallet never came back
    // with an answer — so we have no transaction reference at all. That
    // is NOT the same as "it wasn't sent": a send whose reply was lost
    // is still out there. Treated as pending until the network can say
    // otherwise, and it must not re-arm the sign button.
    //
    // Deliberately does NOT assert that the user signed (Codex #1547
    // r10): the attempt is now reserved BEFORE the wallet prompt opens,
    // so a hashless record can also belong to a prompt that was closed
    // with the tab. Both readings are covered by describing what the
    // app knows — it asked, nothing came back — instead of claiming a
    // signature it cannot see.
    unknownOutcomeSignedTitle: 'We don’t know whether this was sent',
    unknownOutcomeSignedBody:
      'Your wallet was asked to authorise and send this recovery, and it never confirmed back — so we can’t tell whether anything went out. Don’t start another one: check below in a moment and we’ll read the network directly. Your wallet’s own activity list is the other place to look.',
    // The pending/terminal cards normally link the transaction; on the
    // hashless variant there is nothing to link to, so say so rather
    // than render a dead link.
    noTxLink:
      'There’s no transaction link to open — your wallet never returned one. Check your wallet’s activity list instead.',
    // Cross-tab / re-entry guard (Codex #1547 r8): another tab (or an
    // earlier attempt in this one) already has a recovery in flight or
    // a processed attempt on record for this wallet. Signing a second
    // declaration over that is exactly the double recovery this flow
    // exists to prevent, so the sign is refused and the existing card
    // is shown instead.
    errAttemptInFlight:
      'Nothing was signed and nothing was sent: this wallet already has a recovery attempt on record on this network. Resolve that one first — it’s shown above.',
    // Degraded-state honesty (Codex #1547 r8): this browser refused to
    // store the safety record (private mode, storage full, storage
    // disabled). The flow still works, but the record that would let
    // the app pick a recovery back up after a reload does not exist.
    persistFailedWarning:
      'This browser won’t let the app save its safety record for this recovery, so if you close or reload this tab we won’t be able to pick it back up. Nothing is wrong with your tokens — but before you try again, check your wallet’s activity list to see whether the recovery already went out.',
    // The pending card's ONLY way forward (Codex #1547 r5) — re-reads
    // the receipt for the stored hash. A plain "start over" here would
    // throw the hash away while the transaction may still be mining.
    reconcile: 'Check the transaction again',
    reconciling: 'Checking…',
    reconcileStillPending:
      'Still no confirmation for this transaction — it may not have been mined yet. Wait a moment and check again, or open the transaction link to follow it on the block explorer. Do not start a new recovery until this one resolves.',
    // The transaction is positively ABSENT from the network but the
    // approval it carries has not expired yet (Codex #1547 r7) — so
    // "it never went through" is not yet a fact: a wallet can still
    // re-broadcast it, and it would still be accepted. Say when we
    // WILL be able to answer instead of guessing now.
    reconcileAwaitingDeadline: tmpl(
      'We can’t find this transaction on the network right now, and nothing has been recovered for your wallet yet — but the approval you signed stays usable for about another {{minutes}} minutes, so it could still be sent and go through. Don’t start a new recovery: check again after that and we’ll be able to say for certain.',
      ['minutes'],
    ),
    // Receipt-less landings (Codex #1547 r6). A transaction the wallet
    // REPLACED can never be found by its original hash, so the check
    // falls back to the account's own recovery counter on-chain: it
    // moves once, and only once, per processed attempt. A moved
    // counter therefore settles the question "did my attempt run?"
    // even when the transaction itself is unreadable — but not WHICH
    // of the two outcomes it had, so this must say both.
    recoveryLandedTitle: 'Your recovery attempt went through',
    recoveryLandedBody:
      'We still can’t read the transaction itself, but the network shows your attempt was processed — so do not sign again. Check your vault: if the tokens now show in your vault balance, you’re done. If they don’t, the sender you declared was on the sanctions list, which blocks your wallet from new positions until that address is de-listed; existing loans can still be repaid or closed.',
    // TERMINAL LOCK (Codex #1547 r7): a processed attempt must NOT
    // unlock a fresh recovery from this card. We can't read how much
    // of the surplus it moved, so a blind second attempt over whatever
    // is left is exactly the double recovery this whole flow exists to
    // prevent. The lock is remembered per wallet + network, so a
    // reload can't step around it; the only way out is the two-step
    // acknowledgement below.
    executedLockNote:
      'Starting another recovery from here is switched off on purpose: the attempt that was processed used up the approval you signed, and we can’t read how much it added. Check your vault balance before you do anything else.',
    executedAck: 'I’ve checked my vault',
    executedAckPrompt:
      'One more tap to confirm. This begins a completely separate recovery — a new declaration, a new signature, and it can only move what is still sitting in your vault. The earlier attempt stays done; nothing here undoes or repeats it.',
    executedAckConfirm: 'Start a new recovery',
    // Receipt-less "never ran" landing (Codex #1547 r6): the counter
    // has NOT moved, so the attempt was never processed. Whether the
    // wallet replaced the transaction or it was simply dropped from
    // the queue is not knowable here, so — unlike replacedCancelledBody,
    // which is used only when a replacement was actually OBSERVED —
    // this states the outcome without asserting a cause.
    notProcessedTitle: 'This recovery never went through',
    // Only stated once the evidence is POSITIVE (Codex #1547 r7): the
    // transaction is genuinely absent from the network, nothing has
    // been recovered for the wallet, AND the approval it carried has
    // expired — so it can never be sent again. Until all three hold
    // the card stays pending instead of claiming this.
    notProcessedBody:
      'The network shows this recovery attempt was never processed — your wallet either replaced the transaction or dropped it — and the approval you signed has since expired, so that transaction can no longer go through. Nothing was recovered and your tokens stayed exactly where they were. It’s safe to start over below.',
    // Labels the STORED hash honestly on the receipt-less cards: it is
    // what the user submitted, which is not necessarily what mined.
    viewOriginalTx: 'View the transaction you submitted (your wallet may have replaced it)',
    // Wallet-CANCEL outcome (Codex #1547 r5, narrowed in r8): the
    // wallet cancelled the original transaction and the one that
    // actually mined carries no recovery event — so NOTHING was
    // recovered. Must not read as "the recovery may have completed".
    //
    // Deliberately NOT used for a generic "replaced" replacement any
    // more (Codex #1547 r8): a replacement only means the destination,
    // value or input differ from the original — it can still be
    // another recovery with different parameters. Only a CANCEL is
    // proof that nothing was recovered; everything else falls back to
    // the outcome-unknown card.
    replacedTitle: 'Your wallet cancelled the transaction',
    replacedCancelledBody:
      'Your wallet cancelled this recovery and sent an empty transaction in its place, so no recovery was performed. Nothing was recovered and your tokens stayed where they were. You can start over below.',
    startOver: 'Start over',
    // Pre-sign abort reasons (Codex #1547 r1) — each one blocks BEFORE
    // the wallet signature so the user never signs against stale or
    // unverifiable on-chain state. All of them leave everything as it
    // was ("nothing was sent").
    errSurplusMoved:
      'The recoverable surplus for this token changed after you reviewed — nothing was sent. Go back and check the amount against the new surplus.',
    errAckTextDrift:
      'The declaration text this network expects doesn’t match the one this app shows, so signing is blocked — nothing was sent. Reload the app; if this keeps happening, the app needs an update.',
    errDomainDrift:
      'This network’s signing configuration doesn’t match what the app expects, so signing is blocked — nothing was sent. Reload the app; if this keeps happening, the app needs an update.',
    // The last-moment re-check of the screening service, in its two
    // DISTINCT shapes (Codex #1547 r7). Both block the signature, but
    // "confirmed not configured here" is a permanent property of the
    // network while "we couldn't reach it" is a passing read failure
    // the user can retry out of — collapsing them into one message
    // told someone on a flaky connection that recovery would never
    // work on this network. Short on purpose: the blocked-state card
    // that appears alongside carries the full explanation.
    errOracleUnset:
      'Nothing was signed and nothing was sent: the screening service this recovery depends on isn’t configured on this network, so a recovery’s outcome couldn’t be decided.',
    errOracleUnreachable:
      'Nothing was signed and nothing was sent: the check that decides whether recovery can run here didn’t answer just now. Try the check again in a moment.',
    // #4319 — the declared sender is screened before the signature and again
    // before sending. The platform's own list bars the vault; a flag from the
    // second screen alone refuses and records nothing.
    errSourceBars:
      'Nothing was sent: the sender you declared is on the sanctions list. Recovering from it would add nothing to your vault balance and would lock your vault until that address leaves the list.',
    errSourceRefused:
      'Nothing was sent and nothing was recorded: a second sanctions screen, asked only when new money comes in, flags the sender you declared, so this recovery is refused. Your wallet and your vault are not affected.',
    errSourceUnread:
      'Nothing was sent: whether the sender you declared is on a sanctions list couldn’t be read just now, and a recovery can’t be decided without it. Try again in a moment.',
    // Shown INSTEAD of the recovery form when the connected wallet
    // itself is flagged by the sanctions oracle (Codex #1547 r1) —
    // recovery is a fund-moving Tier-1 surface, so a flagged wallet
    // must not be walked into a doomed signature. Full sanctions
    // wording stays off marketing surfaces (retail-deploy policy);
    // this renders only to the flagged wallet.
    sanctionedBlockedBody:
      'This wallet is flagged by Vaipakam’s sanctions screen, so recovery is blocked for it. Nothing moved — the tokens stay where they are, and repaying or closing existing positions stays open.',
    // The tx mined but REVERTED — waitForTransactionReceipt resolves on
    // reverted receipts too (Codex #1547 r1), and decoding events from
    // a reverted receipt would misread the outcome.
    errTxReverted:
      'The network rejected the transaction after it was submitted — nothing was recovered and the tokens stayed where they were. Please try again.',
    helpSection: {
      title: 'Tokens stuck in your vault?',
      body1:
        'Sometimes tokens land in a vault address outside the app — a mistaken direct transfer, or “dust” a stranger sent. They aren’t part of any deal and never affect your balances or positions.',
      // States the REAL consequence, not an understated "locks the
      // recovery feature" (Codex #1547 r2): a sanctions-listed
      // declaration flags the WALLET and blocks every new-position
      // action until the address is de-listed.
      body2:
        'If you sent them yourself (or the sender acted for you), a careful flow can add them to your vault, from where you withdraw them as usual. If a stranger sent them, leave them alone: if the sender you declare turns out to be sanctions-listed, your wallet is flagged and every new-position action is blocked — creating or accepting offers, adding to your vault, recovery and the like — until that address is de-listed (existing loans can still be repaid or closed). It’s a trap known as dust poisoning.',
      link: 'Open the recovery flow',
    },
  },

  // The asset-kind picker, shared by every surface that names an asset by
  // its standard (the vault card and the adoption page), so one asset has
  // one name everywhere.
  assetKind: {
    label: 'Asset type',
    token: 'Token (ERC-20)',
    nft: 'NFT (ERC-721)',
    multi: 'Multi-token (ERC-1155)',
    tokenId: 'Token ID',
  },
  // #671/#728 progressive risk access — the self-sovereign /risk-access
  // page. Every vault starts at the safest level and only opts UP with
  // explicit consent; wording stays plain-language (Basic-first) while
  // keeping the contract semantics honest (cooldown, terms re-affirm,
  // strict-mode linger).
  // Protected account mode — /vault/protection. Wording states what the
  // contract does and does not do: a delay protects against a stolen key
  // only while someone watches the queue, and a lock never stops loan
  // servicing.
  // Depository vault card on /vault. States the free figure the contract
  // reports, says a protected withdrawal is queued before the user signs,
  // and points untracked assets to adoption instead of counting them.
  depository: {
    title: 'Add or withdraw',
    body: 'Keep any token or NFT in your vault without a loan. You can take out what you added or were paid into the vault, unless an offer or a queued payout is holding it. What the protocol keeps in your vault for a loan, an offer or a claim stays out of reach here.',
    managedTitle: 'Withdraw from the account you manage',
    managedBody: 'This account was moved to your wallet. You can withdraw what is its owner’s to take out. It is paid to your wallet after the account’s delay.',
    assetLabel: 'Contract address',
    amountLabel: 'Amount',
    tooPrecise: 'This token doesn’t have that many decimal places.',
    freeNow: tmpl('Yours to withdraw now: {{amount}}', ['amount']),
    freeUnknown: 'We couldn’t read the amount you can withdraw just now.',
    decimalsUnknown: 'We couldn’t read this token’s decimal places just now, so no amount can be checked yet.',
    decimalsRetry: 'Check again',
    retiredNote: tmpl(
      'This wallet’s account was moved to {{controller}}. That wallet manages it now: this wallet can no longer add to it or withdraw from it.',
      ['controller'],
    ),
    rawUnitsNote: 'This token doesn’t report its decimal places, so amounts here are in its smallest raw units.',
    untrackedNote: 'Part of this asset reached your vault outside the app, so it can’t be withdrawn yet.',
    untrackedLink: 'Add it to your vault',
    untrackedRetiredNote:
      'This account was replaced, so nothing can add it to the vault balance yet. It stays in the vault, untouched.',
    // Disowning (#3096): the public "this is not mine" record the
    // contract offers beside adoption. Event-only: nothing moves and
    // nothing is credited, and it asks for no declaration.
    disownTitle: 'Don’t recognise it? Disown it instead',
    disownBody:
      'Disowning records on-chain, publicly, that this asset reached your vault without your consent. Nothing moves and nothing is added to your vault balance: the asset stays where it is, out of your balance, and nothing about your loans or offers changes. It needs no declaration and no signature beyond the transaction.',
    disownButton: 'Disown it',
    disowning: 'Disowning…',
    disownDone: tmpl(
      'Recorded on-chain: you disowned {{amount}} of {{asset}} in your vault. Nothing moved.',
      ['amount', 'asset'],
    ),
    // The receipt carried no readable disowning record (a replaced
    // transaction can do that): say it went through without an amount.
    disownDoneUnread: tmpl(
      'The transaction went through, but we couldn’t read the disowning record from it. Open your wallet’s activity to check what was recorded for {{asset}}. Nothing moved.',
      ['asset'],
    ),
    disownViewTx: 'View the transaction',
    // No transaction hash came back, which is not proof nothing was sent
    // (a wallet's reply can be lost); a second disowning is harmless.
    disownFailed:
      'We can’t show the disowning as recorded: your wallet didn’t report sending it. If you approved it, check your wallet’s activity before trying again. A second disowning only adds a second record.',
    // Settled as not run: the chain says nothing was recorded.
    disownNotTaken:
      'The disowning didn’t take effect: the transaction reverted, or was cancelled or replaced in your wallet, so nothing was recorded. You can try again.',
    // Sent, but the receipt could not be read: it may be recorded already.
    disownUnconfirmed:
      'The disowning was sent, but we couldn’t read its result. It may already be recorded, or may still be. Check the transaction before disowning again; a second disowning only adds a second record.',
    deposit: 'Add to vault',
    withdraw: 'Withdraw to my wallet',
    withdrawQueue: 'Queue withdrawal to my wallet',
    withdrawRecovery: 'Withdraw to the recovery address',
    depositDone: 'Added. It can take a moment to show in your vault.',
    leastSummary: 'The least that has to arrive',
    leastLabel: 'At least this much has to arrive',
    leastHint: 'Left empty, the whole amount has to arrive, or nothing is paid. Name less only for a token that takes a part of every transfer or rounds its amounts.',
    leastInvalid: 'Enter an amount above zero and no more than you withdraw.',
    shortStopped: 'Nothing was sent: less than the figure you named would arrive.',
    shortNothing: 'Nothing was sent: this token would deliver nothing to your wallet right now.',
    shortNote: tmpl(
      'This token takes a part on the way, or rounds its amounts: of {{amount}}, {{arrives}} would arrive. Withdraw only if you agree to that.',
      ['amount', 'arrives'],
    ),
    shortAgree: tmpl('Withdraw, at least {{arrives}} arrives', ['arrives']),
    nftSendNote:
      'You send the NFT from your wallet to your own vault yourself: one confirmation, and no approval to anyone.',
    nftSendFirstNote:
      'You send the NFT from your wallet to your own vault yourself, with no approval to anyone. This wallet has no vault yet, so the first confirmation creates it and the second sends the NFT.',
    nftNotHeld: 'This wallet doesn’t hold that token (or not that many), so there is nothing to add.',
  },
  // Where the account's own withdrawal goes, said the same way on every step
  // that takes an asset out of the vault to a wallet (`lib/withdrawalText.ts`).
  withdrawal: {
    protectionUnknown: 'We couldn’t read the protection settings or the queue of waiting payouts, so withdrawing is off until we can tell whether a withdrawal pays now, waits or is refused.',
    escapeUnknown: 'We couldn’t check whether the emergency exit is open, so withdrawing is off until we can tell which route pays you.',
    recoveryUnknown: 'The emergency exit is open, but we couldn’t read whether this account has a recovery address, which would be paid instead of your wallet. Withdrawing is off until we can tell.',
    limitUnknown: 'We couldn’t check the platform’s withdrawal limit, so withdrawing is off until we can tell whether this pays now or waits.',
    retired: tmpl(
      'This wallet’s account was moved to {{controller}}. Only that wallet can withdraw from it now.',
      ['controller'],
    ),
    locked: 'This account is locked, so nothing can be withdrawn until it is unlocked.',
    queueFull: 'This account has 16 payouts and transfers waiting, the most it can hold, so no new withdrawal can be queued until one is paid or cancelled.',
    paused: 'The platform is paused, so nothing can be withdrawn now. Withdrawing works again when the pause ends.',
    pausedExit: tmpl('If the pause goes on until {{when}}, the emergency exit opens then. This page will say where it pays.', ['when']),
    escape: 'The protocol has been paused for longer than its emergency-exit period, so the emergency exit is open: your withdrawal goes straight to your own wallet.',
    recovery: tmpl(
      'The platform is paused and its emergency exit is open. Until the pause ends, a withdrawal pays this account’s recovery address, {{address}}, at once, and not your wallet.',
      ['address'],
    ),
    queued: tmpl('Protection is on, so a withdrawal waits {{delay}} before it is paid to your wallet. You or your recovery signers can cancel it meanwhile.', ['delay']),
    queuedPaused: 'The platform is paused. You can ask for this withdrawal now, but nothing leaves your vault until the pause ends or the emergency exit opens, even if the wait is over before then.',
    limitLonger: 'The platform’s withdrawal limit applies too. Its wait is longer than your own delay, so that is how long this waits.',
    cosign: 'This account also needs a recovery signer to co-sign each payout: after the delay, it is paid only once a signer has co-signed it.',
    limited: tmpl(
      'The platform’s withdrawal limit applies, so the whole amount waits {{delay}} in your account’s queue and none of it is paid now. After the wait it can be released to your wallet. A release can pay part of it while the limit has little room, and the rest stays queued. You can cancel it meanwhile.',
      ['delay'],
    ),
    toWallet: tmpl('{{amount}} back in your wallet.', ['amount']),
    toQueue: tmpl('{{amount}}, queued for your wallet.', ['amount']),
    toRecovery: tmpl('{{amount}}, paid to this account’s recovery address, not your wallet.', ['amount']),
    changed: 'Where this withdrawal goes, or how long it waits, is no longer what was shown, or couldn’t be read again. Nothing was sent. Check it and try again.',
    batchVpfi: 'About the VPFI withdrawal in this batch:',
    batchVpfiSkipped: 'The VPFI withdrawal in this batch did not go through, so that VPFI is still in your vault.',
    done: 'Withdrawn to your wallet.',
    doneQueued: 'Withdrawal queued. Find it under Vault protection, with its request code.',
    doneUnread: 'The withdrawal went through, but we couldn’t read its record. Check your vault, and Vault protection for a queued payout.',
    doneRecovery: tmpl('Withdrawn to this account’s recovery address, {{address}}.', ['address']),
  },


  // #4064 — the protection offer on a vault's first deposit, and the one
  // later reminder on /vault. Facts only: protection is a choice (VLT-460),
  // it needs a recovery address that signs for itself, and with it on a
  // withdrawal to a wallet waits the account's delay. The three-signer fast
  // route to Ready is not on chain yet, so it is not named here.
  protectOffer: {
    title: 'Protect this account?',
    lead: 'This is the first time you add to your vault. Protection is your choice: you can switch it on now, later, or never.',
    off: 'As things are, what you add can be used at once, and withdrawn to your wallet at once. Only a withdrawal over the platform’s withdrawal limit waits.',
    on: 'With protection on, what you add would be your Protected balance: a withdrawal to a wallet waits your protection delay. Your Ready balance would be none.',
    // VLT-460 / VLT-470: what the wait does not cover (positions).
    positions:
      'The withdrawal wait covers withdrawals from your vault. It does not hold your positions: without the position NFT lock, anyone with your wallet’s key, or an approval it signed, can move a position at once, with the collateral or the repayments it carries. Switching protection on also locks your position NFTs unless you untick it; it is a separate approval in your wallet. Unlocking waits your delay. If neither protection nor the position NFT lock is on, anyone with your wallet’s key can also open a position with the money in your vault and then move it, so the withdrawal wait does not keep that money from them either.',
    ready: 'Your Ready balance is what your own steps on the platform may spend at once. You add to it straight from your wallet at once, or from the Protected balance after the delay. It never pays a wallet.',
    recovery: 'Protection needs a recovery address, which you set with that address’s own signature.',
    setUp: 'Set up now',
    later: 'Remind me later',
    // {{unit}} is the numeraire's symbol, or `unitNoSymbol` when unread.
    laterNote: tmpl('Nothing changed. You will be reminded once, if this vault reaches 1,000 {{unit}}.', ['unit']),
    reminder: tmpl('This vault is worth at least 1,000 {{unit}} and protection is off. This reminder shows once; protection stays your choice.', ['unit']),
    hide: 'Hide',
    unitNoSymbol: 'in the protocol’s reference currency',
  },

  protection: {
    title: 'Vault protection',
    lede: 'Make every payout from your vault to your wallet wait the delay you choose, so there is time to cancel one you did not ask for.',
    unsupported: 'Vault protection isn’t available on this network’s deployment yet.',
    unavailable: 'We couldn’t read your protection settings right now, so no controls are shown. Try again in a moment.',
    loading: 'Reading your protection settings…',
    vaultLink: 'Vault protection',
    claimPaysVault: 'A loan claim pays into your vault as free balance, not to your wallet. Withdraw it from your vault to move it to your wallet. With vault protection on, that withdrawal waits your delay.',
    payoutRouteRewardsToVault: 'Protection is on, so interaction rewards in this batch are credited to your vault rather than your wallet. They do not queue.',
    payoutRouteCreditedManaged: tmpl('This account was moved to a new wallet, so what this pays is credited to its vault rather than this wallet. Only {{manager}}, which now manages the account, can withdraw it.', ['manager']),
    vaultCardBody: 'Delay payouts to your wallet, add recovery signers, and lock your vault in an emergency.',
    statusOn: 'Protection is on',
    statusOff: 'Protection is off',
    statusLocked: 'Your vault is locked',
    offExplainer:
      'With protection on, every payout from your vault to your wallet waits the delay you choose, and only you or your recovery signers can cancel it in that time. Payments to the other side of a loan are never delayed, and a lock never stops loan servicing.',
    positionsNote:
      'The withdrawal wait covers withdrawals from your vault. It does not hold your positions: without the position NFT lock, anyone with your wallet’s key, or an approval it signed, can move a position at once, with the collateral or the repayments it carries. Switching protection on also locks your position NFTs unless you untick it; it is a separate approval in your wallet. Unlocking waits your delay. If neither protection nor the position NFT lock is on, anyone with your wallet’s key can also open a position with the money in your vault and then move it, so the withdrawal wait does not keep that money from them either.',
    watchNote:
      'A delay only helps if someone sees the request in time. Link Telegram alerts and add recovery signers who will act on them.',
    delayLabel: 'Payout delay',
    delayDays: tmpl('{{count}} days', ['count'], { one: '1 day' }),
    enable: 'Turn on protection',
    summaryDelay: tmpl('Payouts wait {{delay}}.', ['delay']),
    summaryCosignOn: 'Each payout needs a recovery signer’s co-signature.',
    retiredNote: tmpl('This account was moved to a new wallet. It is now managed by {{controller}}.', ['controller']),
    lockedNote: tmpl('Locked at {{when}}. Queued payouts were cancelled and nothing can leave the vault until it is unlocked. Loans keep being serviced; anything paid to you stays in the vault.', ['when']),
    lockedWaitingNote: tmpl('Locked at {{when}}. Nothing can leave the vault until it is unlocked. The platform’s side is still waiting: payouts and changes that were queued before the lock are not cancelled there yet. Anyone can finish it.', ['when']),
    finishLock: 'Finish the platform’s side',
    lockSideUnread: 'We couldn’t read whether the platform’s side of the lock is finished. The vault’s own lock stands either way.',
    changesTitle: 'Changes waiting the delay',
    changeDelay: tmpl('Delay becomes {{delay}}', ['delay']),
    changeDisable: 'Protection turns off',
    changeUnlock: 'Vault unlocks',
    changeCosignOff: 'Co-signing requirement turns off',
    // #3204 — pins moved to the VaultBeacon; the vault page (#3281) will show them.
    pinMovedNote:
      'Vault version pins are no longer part of these protection settings. A pin, and the wait before a pin change takes effect, will show on the vault page, which is not built yet.',
    changePositionUnlock: 'Your position NFTs unlock',
    changeReplaceDelay: tmpl('The wait of a move started by your signers becomes {{delay}}', ['delay']),
    changeClaim: tmpl('Your recovery address may ask for the account, after a wait of {{delay}}', ['delay']),
    unknownWait: 'a wait we couldn’t read',
    changeAt: tmpl('Can be applied from {{from}} until {{until}}', ['from', 'until']),
    changeDue: tmpl('Ready to apply, until {{until}}', ['until']),
    changeLapsed: tmpl('Ended at {{when}} because it was not applied. Ask for it again if you still want it.', ['when']),
    changeHeld: 'While the account is locked or its new wallet’s first wait runs, it can’t be applied.',
    changesNote: 'A change does not take effect by itself: once it has waited, you apply it. One that is not applied in time ends, and has to be asked for again.',
    changesUnknown: 'We couldn’t read every change that is waiting on this account just now, so one may be missing here. Try again in a moment.',
    changeDisableWaitsForRows: tmpl('Protection turns off only once no payout or position transfer is open ({{count}} open now). Let them finish, or cancel them.', ['count']),
    changeDisableRowsUnknown: 'We couldn’t read your open payouts and transfers, so we can’t say whether protection can turn off yet. It turns off only once none is open.',
    applyChange: 'Apply',
    cancel: 'Cancel',
    settingsTitle: 'Settings',
    setDelay: 'Change delay',
    cosignOn: 'Require a co-signature on payouts',
    cosignOff: 'Stop requiring co-signatures',
    disable: 'Turn off protection',
    tightenNote: 'Tightening takes effect at once. Loosening waits the delay, can be cancelled meanwhile, and takes effect when you then apply it.',
    lockTitle: 'Emergency lock',
    lockBody: 'Lock at once if you think your wallet key is compromised. Every queued payout is cancelled and nothing new can be queued. While your vault is locked, your position NFTs can’t be moved either. To unlock, you ask, wait the delay, and then apply the unlock.',
    payoutRawUnits: tmpl('{{amount}} raw base units of {{token}} (its symbol or decimals could not be read)', ['amount', 'token']),
    lockOverBody: 'The account is locked by the owner’s wallet. Lock it again as a signer: only a signer’s lock stops the owner’s wallet from cancelling or redirecting a replacement.',
    lockNow: 'Lock my vault now',
    requestUnlock: 'Ask to unlock',
    payoutsTitle: 'Queued payouts',
    payoutsEmpty: 'No payouts are waiting.',
    payoutsUnknown: 'We couldn’t read the payout queue just now. Don’t assume it is empty; try again in a moment.',
    payoutLine: tmpl('{{amount}} to {{recipient}}', ['amount', 'recipient']),
    requestCode: tmpl('Request code {{code}}', ['code']),
    requestCodeUnknown: 'Request code unavailable',
    statusWaiting: tmpl('Waits until {{when}}', ['when']),
    statusDue: 'Ready to release',
    statusNeedsCosign: 'Needs a co-signature',
    statusCosignUnknown: 'Whether a co-signature is needed could not be read',
    cosignAnother: 'A co-signature is in. You can add yours too.',
    statusLockedRow: 'Held by the lock',
    payoutLeast: 'At least this has to arrive:',
    releaseShort: 'Nothing was sent: less would arrive than this payout names, because the token takes a part on the way or rounds its amounts. Cancel the payout, then ask for it again and name a lower least amount.',
    release: 'Release',
    statusEndsUnpaid: 'No longer valid: releasing it only closes it, and nothing is paid',
    statusDueUnread: 'Ready to release. We couldn’t check whether it would still pay; it may only be closed',
    closeUnpaid: 'Close it',
    cosign: 'Co-sign',
    codeHint: 'Every alert names the request code. If you see a code here you don’t recognise, cancel it and lock your vault.',
    payoutsLimitNote:
      'With vault protection off, a withdrawal waits here only when it goes over the platform’s withdrawal limit. Once it is ready, anyone can release it to the address shown. If the limit has little room at that moment, part is paid and the rest keeps waiting. Cancelling keeps the asset in your vault.',
    cooldownNote: tmpl(
      'This wallet took over the account recently. Until {{at}} it cannot ask for any change that loosens protection: an unlock, a shorter delay, co-signing or NFT protection off, a new payout address or signer, a signer removal, or switching off. Each of those then waits the delay as usual.',
      ['at'],
    ),
    lockedLoosenNote:
      'While the account is locked, no change that loosens protection can be asked for. Request the unlock first; tightening changes still apply at once.',
    signerLockHoldsMove:
      'A recovery signer has locked this account, so this wallet cannot cancel the proposed move or propose another. The recovery signers can cancel it.',
    // #3205 — the PositionNFT holder lock (networks whose position NFTs live
    // in the standalone PositionNFT contract). It replaces the NFT queue.
    protectNftsLockLabel: 'Also lock my position NFTs now (unlocking them later waits the delay)',
    summaryNftLockOn: 'Your position NFTs are locked.',
    summaryNftLockOff: 'Your position NFTs are not locked.',
    nftLockTitle: 'Position NFT lock',
    nftLockOn: 'Your position NFTs are locked: none of them can be transferred, and no transfer approval can be given, until they are unlocked.',
    nftLockOff: 'Your position NFTs are not locked: anyone with your wallet’s key, or an approval it signed, can move a position at once, with the collateral or the repayments it carries.',
    nftLockDelay: tmpl('Unlocking waits {{delay}} after you ask.', ['delay']),
    nftLockNoDelay: 'Unlocking takes effect as soon as you ask.',
    nftOwnLockOff: 'Your own lock on your position NFTs is off.',
    nftHeldByVault: 'Your position NFTs can’t be moved now: your vault holds them while it is locked, or because this account was moved to a new wallet or taken to its recovery address.',
    nftVaultUnread: 'Your vault did not answer the position NFT contract, so your position NFTs can’t be moved until it does.',
    nftUnlockPending: tmpl('An unlock was asked for. It can be applied from {{when}} until {{until}}; cancel it if you did not ask for it.', ['when', 'until']),
    nftUnlockDue: tmpl('The unlock you asked for can be applied until {{until}}. Anyone can send it.', ['until']),
    nftUnlockAtVault: 'An unlock of your position NFTs is waiting at your vault. Apply or cancel it under “Changes waiting the delay” above.',
    nftUnlockVaultFirst: 'Unlock your vault first. Your position NFTs can be unlocked after that.',
    nftUnlockCooling: tmpl('This wallet took over the account recently. It can ask for this unlock from {{when}}.', ['when']),
    nftUnlockRetired: 'This account was moved to a new wallet, so its position NFTs can’t be unlocked from this one.',
    nftUnlockUnknown: 'We couldn’t read where this lock is ended just now, so no unlock is offered. Try again in a moment.',
    nftLowerPending: tmpl('A shorter unlock wait of {{delay}} was asked for. It can be applied from {{when}} until {{until}}.', ['delay', 'when', 'until']),
    nftApplyLower: 'Apply the shorter wait',
    nftLockNow: 'Lock my position NFTs now',
    nftCancelUnlock: 'Cancel the unlock',
    nftExecuteUnlock: 'Apply the unlock',
    nftLockUnknown: 'We couldn’t read your position NFT lock just now. Don’t assume your NFTs are unlocked.',
    nftLockNote:
      'This lock is kept by the position NFT contract. While protection is on, its unlock is asked for at your vault and waits your payout delay there. With protection off, you ask at the position NFT contract itself.',
    allowlistTitle: 'Payout addresses',
    allowlistBody: 'Payouts may go only to your own wallet or to up to five addresses listed here. A new address waits the delay; you then apply it, and it becomes usable.',
    allowlistRetired: 'This account was moved to a new wallet, so its payouts go only to that wallet. No payout address can be added to it.',
    allowlistEmpty: 'Only your own wallet is allowed.',
    allowlistUnknown: 'We couldn’t read your payout addresses just now.',
    addressPlaceholder: '0x… address',
    addAddress: 'Add address',
    remove: 'Remove',
    signersTitle: 'Recovery signers',
    signersBody: 'Up to five wallets you trust, each accepting from its own key. Any of them can cancel a payout, co-sign one or lock your vault. A majority of three or more can move your account to a new wallet after the delay.',
    signersEmpty: 'No recovery signers yet.',
    signersUnknown: 'We couldn’t read your recovery signers just now.',
    pendingUnknown: 'We couldn’t read the waiting additions just now, so one may be missing here. Try again in a moment.',
    signerNotAccepted: '(not yet accepted from the signer’s own key)',
    signerRemoval: tmpl('Removal: {{status}}', ['status']),
    inviteSigner: 'Invite signer',
    removeSigner: 'Remove',
    signersMinNote: 'Moving the account to a new wallet needs at least three signers.',
    replacementTitle: 'Move to a new wallet',
    replacementNone: 'No move is proposed.',
    replacementUnknown: 'We couldn’t read whether a move to a new wallet is proposed, so its controls are hidden. Try again in a moment.',
    replacementLine: tmpl('Proposed: move to {{nominee}}, {{approvals}} of {{threshold}} approvals.', ['nominee', 'approvals', 'threshold']),
    replacementReady: tmpl('The new wallet can complete it from {{from}} until {{until}}, on the vault protection page, under “Act for another account”.', ['from', 'until']),
    replacementLapsed: 'This move was not completed in time, so it can no longer complete. Propose it again if it is still wanted.',
    replacementAfterNote: tmpl('Completing makes this wallet the one that manages the account. If the account is locked it stays locked: you can ask to unlock it {{delay}} after completing, and the unlock then waits the delay too.', ['delay']),
    moveNomineeBody: 'This account is proposed to move to your wallet. Only your wallet can complete the move.',
    replacementQuorumLost:
      'This move no longer has the majority it needs among the signers active now (or fewer than three signers remain), so it cannot complete until enough current signers approve it.',
    replacementNomineeIsSigner:
      'The proposed wallet has since become one of this account’s signers, so the move cannot complete. Cancel it and propose a wallet that is not a signer.',
    replacementStageUnknown: 'We couldn’t read the signer list just now, so we can’t say whether this move can complete.',
    finalizeReplacement: 'Complete the move',
    escapeTitle: 'Escape route open',
    escapeBody: 'The protocol has been paused for longer than its emergency-exit period. Payouts already queued keep releasing when they are due. Protection still applies to you: a new withdrawal is queued and waits your delay as usual.',
    signerViewTitle: 'Act for another account',
    signerViewBody: 'Enter an account you are a recovery signer of, were invited to be one of, or are taking over with this wallet.',
    accountPlaceholder: 'Account address',
    loadAccount: 'Open account',
    acceptRole: 'Accept the signer role',
    lockAccount: 'Lock this account',
    nomineePlaceholder: 'New wallet address',
    proposeReplacement: 'Propose a move',
    approveReplacement: 'Approve the move',
    replacementByNominee: tmpl('Only the new wallet completes the move, with its own key: {{address}}.', ['address']),
    notSigner: 'Your wallet has no part in this account: it is not a recovery signer, not invited to be one, and no move to it is proposed.',
    nomineeBody: 'This account has invited your wallet to be one of its recovery signers. Accept from this wallet to take the role, or withdraw from the invitation. It becomes active once you have accepted, the delay has passed and the account’s owner has applied it.',
    signerRoleUnknown: 'We couldn’t read this account’s signers just now, so we can’t yet tell whether your wallet is one of them.',
    invalidAddress: 'Enter a valid address.',
    working: 'Working…',
    done: 'Done. It can take a moment to show here.',
    unknownWhen: 'an unknown time',
    managedAccountTitle: tmpl('Account you now manage: {{account}}', ['account']),
    managedAccountUnknown: 'We couldn’t check whether your wallet manages a moved account. If it does, that account is not shown here yet.',
    recoveryTitle: 'Recovery address',
    recoveryBody:
      'Your recovery address is the one place your vault can be sent if your account is ever locked: a clawback moves the vault’s free balance there and nowhere else. Use a wallet you control and keep apart from this one, such as a hardware wallet. Protection can be turned on only once a recovery address is set.',
    recoverLink: 'Someone else may have the key? Recover the account',
    recoveryNoVault: 'A recovery address belongs to your vault, and you don’t have one yet. Create it first; the recovery wallet then signs for that vault.',
    recoveryCreateVault: 'Create my vault',
    recoveryUnread: 'We couldn’t read your recovery address just now, so it can’t be changed here. Try again in a moment.',
    recoveryNone: 'No recovery address is set.',
    recoveryInForce: tmpl('Recovery address in force: {{address}}', ['address']),
    recoveryPending: tmpl('Waiting: {{address}} comes into force on {{when}}.', ['address', 'when']),
    recoveryPendingKeepsCurrent: 'Until then the address in force stays in force.',
    recoveryCancel: 'Cancel the waiting address',
    recoveryRecovered: tmpl('This account was clawed back to {{address}}. It stays locked and protected for good.', ['address']),
    recoveryStepName: 'Name your recovery address',
    recoveryChangeTitle: 'Change the recovery address',
    recoveryAddressPlaceholder: 'Recovery wallet address',
    recoveryMakeLink: 'Make the signing link',
    recoveryRequestLinkBody:
      'Open this link in the recovery wallet. It signs a proof that the wallet is yours (no transaction, nothing moves) and gives you a link back. Open that link here, from this wallet, to ask for the address.',
    recoveryRequestLinkLabel: 'Link for the recovery wallet',
    recoveryCopyLink: 'Copy the link',
    recoveryLinkCopied: 'Copied',
    recoveryWaitFirst: tmpl('A first recovery address comes into force {{wait}} after you ask for it.', ['wait']),
    recoveryWaitFirstUnknown: 'A first recovery address comes into force after twice your payout delay (twice the shortest delay while protection is off).',
    recoveryWaitChange: tmpl('A change comes into force {{wait}} after you ask for it. The address in force now stays in force until then.', ['wait']),
    recoveryReplacesPending: 'Asking for this address replaces the one still waiting.',
    recoveryProofReceivedTitle: 'Proof received',
    recoveryProofReceived: tmpl('{{address}} has signed to be your recovery address.', ['address']),
    recoverySubmit: 'Ask for this recovery address',
    recoveryDiscardProof: 'Discard',
    recoveryProofWrongAccount: 'This proof was signed for a different account, vault or network. Make a new signing link from this wallet.',
    recoveryProofExpired: 'This proof has expired. Ask the recovery wallet to sign a new one.',
    recoveryProofBadSig: 'The signature in this link does not come from the recovery wallet it names. Make a new signing link.',
    recoveryProofUsed: 'This proof has already been used or replaced by a newer one. Ask the recovery wallet to sign a new one.',
    recoverySelf: 'The recovery address must be a different wallet from the account itself.',
    recoveryNotContract: 'The recovery address can’t be the vault or the platform contract. Use a wallet you control.',
    recoveryAlreadyInForce: 'This address is already your recovery address.',
    recoveryHasRole: 'This address is already one of your signers or payout addresses. A recovery address must hold no other role on the account.',
    recoveryFrozen: 'While the account is locked, the recovery address can’t be changed.',
    proofTitle: 'Sign as a recovery address',
    proofBody:
      'If an account asked your wallet to be its recovery address, sign here from that wallet. Signing sends no transaction and moves nothing; it only proves the wallet is yours. You then get a link to send back to the account’s owner.',
    proofRequested: tmpl('Account {{account}} asks your wallet to be its recovery address.', ['account']),
    proofWrongChain: 'This link is for another network. Switch your wallet to that network and open the link again.',
    proofWrongWallet: tmpl('This link asks {{address}} to sign. Connect that wallet and open the link again.', ['address']),
    proofNoVault: 'That account has no vault yet. Ask its owner to create it first.',
    proofSign: 'Sign the proof',
    proofLinkBody: 'Send this link back to the account’s owner. They open it from their own wallet to ask for your address.',
    proofLinkLabel: 'Link for the account’s owner',
    proofExpires: tmpl('The proof can be used once, until {{when}}.', ['when']),
    enableNeedsRecovery: 'Set a recovery address first (above). Protection can be turned on once one is set or waiting.',
    enableRecoveryUnknown: 'We couldn’t read your recovery address, so protection can’t be turned on from here just now.',
  },

  /** /vault/recover-account: an account whose key someone else may have. */
  recoverAccount: {
    title: 'Recover an account',
    lede: 'For an account whose key is lost, or that someone else may have the key to. If someone else may have it, lock the account first: nothing can leave a locked account, and a lock can be undone. Then move the account to a new wallet, or send its balance to its recovery address.',
    whichTitle: 'Which account?',
    whichBody: 'Open your own account, or enter the address of an account you are a signer for.',
    whichMine: 'Open my own account',
    lostKey: 'A recovery address asking for the account by itself is not in the app yet. The account’s own wallet or one of its signers has to act here.',
    accountTitle: tmpl('Account {{account}}', ['account']),
    role: {
      owner: 'You are connected with this account’s own wallet.',
      newWallet: 'You are connected with the wallet this account was moved to.',
      formerOwner: 'This account was moved to another wallet, so yours can no longer act for it.',
      signer: 'You are one of this account’s signers.',
      recovery: 'You are connected with this account’s recovery address. It receives the balance; it can’t lock the account or start the send.',
      none: 'Your wallet has no role on this account. You can read this page, and take the steps marked as open to anyone.',
      unknown: 'We couldn’t read this account’s signers just now, so we can’t tell what your wallet may do.',
    },
    stateNoVault: 'This account has no vault on this network, so there is nothing to lock or send here.',
    stateOff: 'Protection is off.',
    stateOpen: 'Protection is on. The account is not locked.',
    stateLocked: tmpl('Locked since {{when}}.', ['when']),
    stateRecovered: 'This account was sent to its recovery address. That is final: it stays locked for good, and whatever it still receives can only go to that address.',
    offTitle: 'No recovery address can receive this balance',
    offBody: 'The balance can be sent to a recovery address only while protection is on. Turning it on now would not help in time, because it needs a recovery address that comes into force only after a wait.',
    offLock: 'If you still have the key, withdraw what is free to a wallet nobody else has the key to. If that would take too long, lock the account. A lock stops every withdrawal at once, yours too. It is not final: whoever has the key can ask to unlock, and can apply the unlock after a wait.',
    offLocked: 'While the account is locked nobody can withdraw, you included. Whoever has the key can ask to unlock it, and has to apply the unlock after a wait.',
    offUnlock: 'Go to vault protection to unlock',
    offWithdraw: 'Go to your vault to withdraw',
    lockFirst: 'Lock the account first. It takes one signature and moves nothing. The next steps show once it is locked.',
    lockEndsClaim: 'The recovery address has asked for this account. A lock ends that request.',
    claimUnread: 'We couldn’t check whether the recovery address has asked for this account. A lock would end such a request.',
    atOnce: 'Or lock and send everything out in one step',
    signsLabel: 'Who signs',
    moneyLabel: 'Where the money goes',
    signsGuard: 'The account’s own wallet, or one of its signers',
    signsAnyone: 'Any wallet. It pays only the network fee.',
    moneyNone: 'No money moves.',
    moneyRecovery: tmpl('Only to the recovery address in force, {{address}}. It can’t be changed here.', ['address']),
    moneyVault: tmpl('Into the account’s own vault. From there it can go only to {{address}}.', ['address']),
    moneyVaultOnly: 'Into the account’s own vault.',
    lockedTitle: 'The account is locked',
    unlockEarliest: tmpl('Whoever has the account’s key could unlock it on {{when}} at the earliest, by asking now.', ['when']),
    unlockAsked: tmpl('An unlock was asked for. The account’s manager can apply it from {{when}}.', ['when']),
    unlockSignerCancels: 'A signer can cancel an unlock while it waits.',
    unlockNoSigner: 'No signer is known to be able to cancel an unlock while it waits, so don’t leave the next step until later.',
    unlockCancel: 'Cancel the unlock',
    moveTitle: 'Keep the account and move it to a new wallet',
    moveBody: 'Its signers can name a new wallet, which then takes over the account with its loans and its balance. Nothing is final about the lock, so this is worth trying first if the signers can be reached.',
    moveTooFew: 'This needs at least three signers, and this account has fewer.',
    moveUnread: 'We couldn’t read this account’s signers just now, so we can’t say whether they can move it to a new wallet.',
    lockOnlyIfShared:
      'Have you only lost the key, and can nobody else have it? Then you don’t need the lock: the signers can name a new wallet below. A lock can add one more wait at the end.',
    moveSigns: 'A majority of at least three signers names the new wallet. That wallet then completes the move with its own key.',
    planIntro: 'The earliest dates, if every step is taken on its first possible day from now:',
    planComplete: tmpl('{{when}}: the new wallet can complete the move.', ['when']),
    planSettled: tmpl('{{when}}: the new wallet’s first wait ends, and it can ask for the account’s positions.', ['when']),
    planPositions: tmpl('{{when}}: the positions can move to the new wallet.', ['when']),
    planUnlock: tmpl('{{when}}: the same, if the account is still locked by then and has to be unlocked first.', ['when']),
    planLapse: 'Take each step soon after its date. A step left too long has to be asked for again, and waits again.',
    planUnread: 'We couldn’t read this account’s waits just now, so we can’t show the dates.',
    moveLoansDue: 'Loans go on in the meantime. One that falls due still has to be repaid on its date.',
    movePaused: 'Vaipakam is paused, so a move can’t be completed until the pause ends.',
    movedTitle: 'This account was moved to a new wallet',
    movedBody: tmpl('{{address}} now manages it.', ['address']),
    movedFree: 'Withdraw what is free in its vault',
    movedLoans: 'Repay its loans, collect what they pay and cancel its offers',
    posTitle: 'Its loans and offers',
    posStay: 'This account was sent to its recovery address, so its positions stay in it for good.',
    posSettling: tmpl('They are still in the account. The new wallet can ask for the next step from {{when}}. Until then there is nothing to do.', ['when']),
    posLocked: tmpl('They are still in the account, which is locked. The new wallet asks for the unlock first. That waits {{delay}}.', ['delay']),
    posUnlocking: tmpl('An unlock was asked for. It can be applied from {{when}}. Until then there is nothing to do.', ['when']),
    posUnlockDue: tmpl('The unlock can be applied now, until {{until}}.', ['until']),
    posAsk: tmpl('They are still in the account. The new wallet can ask to move them. That waits {{delay}}.', ['delay']),
    posLapsed: tmpl('The last request was not carried out in time. The new wallet can ask again. That waits {{delay}}.', ['delay']),
    posWaiting: tmpl('The move was asked for. It can be carried out from {{when}}. Until then there is nothing to do.', ['when']),
    posOpen: tmpl('They can be moved now, until {{until}}. Any wallet can send this. They go only to {{address}}.', ['address', 'until']),
    posUnread: 'We couldn’t read where its positions stand just now. Try again in a moment.',
    posLeave: 'Once moved, the positions are the new wallet’s own. The protection of this account no longer covers them.',
    posNewWalletOnly: tmpl('Only the new wallet can do this: {{address}}.', ['address']),
    posAskButton: 'Ask to move the positions',
    posCancel: 'Cancel the request to move the positions',
    posListLoading: 'Reading the account’s positions…',
    posListUnread: 'We couldn’t read the account’s positions just now. Try again in a moment.',
    posListPart: 'Some positions couldn’t be read just now, so they may be missing here.',
    posListNone: 'We found no positions left in this account.',
    posRefused: tmpl('Can’t move just now: {{reason}}', ['reason']),
    posMove: tmpl('Move positions ({{n}}) to {{address}}', ['n', 'address']),
    positionLent: tmpl('Loan {{id}}, lender side', ['id']),
    positionBorrowed: tmpl('Loan {{id}}, borrower side', ['id']),
    positionOffer: tmpl('Offer {{id}}', ['id']),
    positionToken: tmpl('Position {{id}}', ['id']),
    sendTitle: 'Send everything to the recovery address',
    sendNone: 'This account has no recovery address, so its balance can’t be sent out this way.',
    sendNoneYet: tmpl('The account’s first recovery address comes into force on {{when}}. Its balance can be sent there from then on.', ['when']),
    sendBody: 'Sends what is free in the vault. Payouts still waiting are cancelled, and their amounts are sent too.',
    sendNothingFree: 'Nothing is free to send right now. You can still send: it cancels waiting payouts and settles that later arrivals go only to the recovery address.',
    sendMore: tmpl('This signature sends the first {{n}} assets. {{left}} more need another one after it.', ['n', 'left']),
    sendFinal: 'This can’t be undone. The account stays locked for good and can’t open anything new.',
    sendLoans: 'Its open loans go on. What they pay reaches the recovery address once it has been collected into the account’s vault and sent on.',
    guardOnly: 'Only the account’s own wallet or one of its signers can do this.',
    tickHolds: tmpl('I have checked that the key of {{address}} is still in the right hands.', ['address']),
    tickReplaced: tmpl('I know the money goes to {{address}}, not to {{pending}}, which is still waiting to replace it.', ['address', 'pending']),
    tickFinal: 'I understand that this is final.',
    sendButton: tmpl('Send everything to {{address}}', ['address']),
    blockPaused: 'Vaipakam is paused, so nothing can be sent until the pause ends.',
    blockPausedUntil: tmpl('Vaipakam is paused. Sending works again when the pause ends, or from {{when}} at the latest.', ['when']),
    blockRecoveryFlagged: 'The recovery address is on a sanctions list this network checks, so nothing can be sent to it.',
    blockOwnerFlagged: 'The account’s own wallet is on a sanctions list this network checks, so nothing can be sent from this account.',
    blockCallerFlagged: 'Your wallet is on a sanctions list this network checks, so it can’t send this. Another of the account’s wallets can.',
    blockScreenUnread: 'The sanctions list can’t be read just now, so this step has to wait. The account’s own wallet or a signer can still send.',
    blockUnread: 'We couldn’t check on chain whether this can be sent now. Try again in a moment.',
    assetsNone: 'We found no assets in this vault.',
    assetsLoading: 'Reading what the account holds…',
    assetsUnread: 'We couldn’t read what the account holds just now, so nothing can be sent from here yet. Try again in a moment.',
    assetGoes: tmpl('Will be sent: {{amount}}', ['amount']),
    assetNothing: tmpl('{{amount}}: nothing of it is free to send now', ['amount']),
    assetUnread: tmpl('{{amount}}: we couldn’t read how much of it is free just now, so it is left out of this send', ['amount']),
    assetQueued: tmpl('Includes {{amount}} from payouts that are cancelled.', ['amount']),
    assetReady: tmpl('Includes {{amount}} from the Ready balance, which ends with the lock.', ['amount']),
    assetStays: tmpl('{{amount}} stays: it backs loans or offers, or is set aside.', ['amount']),
    assetsMore: tmpl('{{n}} more listed assets are not shown here. Name one below to include it.', ['n']),
    assetsCollections: tmpl('This vault has held NFTs of {{list}}. The chain doesn’t list their numbers, so name each one below to include it.', ['list']),
    assetsNote: 'Amounts can change until you sign. The receipt states what was sent.',
    nameAsset: 'Token or NFT address',
    nameNumber: 'NFT number',
    nameAdd: 'Add to the list',
    nameNeedsNumber: 'This is an NFT collection. Enter the NFT’s number too.',
    movedTo: tmpl('Sent to {{address}}:', ['address']),
    movedNothing: 'Done. Nothing was free to send, so no money moved.',
    movedUnknown: 'The transaction went through, but its receipt doesn’t tell us what moved. Check the recovery address and the list below.',
    laterTitle: 'Send on what arrives later',
    laterBody: 'What the account receives from now on, such as a repayment collected into its vault, can be sent to the recovery address at any time.',
    laterButton: 'Send it to the recovery address',
    asideTitle: 'Bring back what was set aside',
    asideBody: 'Money set aside for lending or for a loan, and what backs an offer until it is cancelled, is not part of the free balance. Bring it back into the vault first, then send it on above.',
    asidePaused: 'Vaipakam is paused, so some of these steps have to wait until the pause ends.',
    asideNone: 'Nothing is set aside.',
    asideUnread: 'We couldn’t read what is set aside just now. Try again in a moment.',
    asideLending: 'Set aside to lend',
    asidePayment: tmpl('Payment reserve of borrowing {{id}}.', ['id']),
    asideCollateral: tmpl('Collateral reserve of borrowing {{id}}.', ['id']),
    asideReserveKept: 'Its loans are still open, so this reserve keeps paying them.',
    asideReturn: 'Return to the vault',
    asideReservesUnread: 'We couldn’t list the loan reserves just now, so some may be missing here.',
    asideReservesPart: 'Some loan reserves couldn’t be read just now, so they are missing here.',
    asideOffer: tmpl('Open offer {{id}}', ['id']),
    asideOfferNote: 'Cancelling returns what backs it.',
    asideOfferExpired: tmpl('Expired offer {{id}}', ['id']),
    asideOfferExpiredNote: 'It can’t be taken any more. Cancelling returns what backs it.',
    asideCancelOffer: 'Cancel the offer',
    asideOffersUnread: 'We couldn’t read the account’s offers just now, so some may be missing here.',
  },

  riskAccess: {
    title: 'Risk access',
    lede:
      'Choose how risky the assets in your deals are allowed to be. You start at the safest level, and nothing moves up unless you explicitly raise it here.',
    unsupported:
      'This network’s deployment doesn’t have the risk-access controls yet.',
    wrongChain:
      'Switch your wallet to a supported network to view and change your risk level.',
    loading: 'Checking your current risk level…',
    readFailed:
      'We couldn’t read your current risk level, so the controls are hidden — changing it blind could restart a cooldown or pick the wrong level.',
    partialReadWarning:
      'Part of this page couldn’t be read just now, so a note below may be missing. Any change you make still applies normally.',
    currentLevel: tmpl('Your active level: {{tier}}', ['tier']),
    heldHigher: tmpl(
      'You’ve chosen {{tier}}, but it isn’t active yet — see the note on that option below.',
      ['tier'],
    ),
    enforcementOn:
      'This choice is enforced on this network: offers you create or accept are checked against it.',
    // Careful wording (Codex #1517 r2): what enforcement would honour
    // is the ACTIVE (effective) level — a saved-but-cooling/stale
    // higher choice does NOT spring into force when the gate turns on.
    enforcementOff:
      'Not enforced on this network yet — your choice is saved on-chain, and whatever level is active at the time applies once enforcement is switched on.',
    enforcementUnknown:
      'We couldn’t tell whether this choice is currently being enforced on this network.',
    tierHeading: 'Your risk level',
    tiers: {
      blueChip: {
        label: 'Blue-chip only',
        hint: 'Safest. Only the most established, deepest-liquidity assets.',
      },
      broadLiquid: {
        label: 'Broad liquid',
        hint: 'Also allows mid-tier liquid assets. Deals stay protected by the collateral and loan-health checks.',
      },
      illiquid: {
        label: 'Illiquid / custom',
        // Honest about this app's limits (Codex #1517 r1): accepting
        // an illiquid deal is covered by the acceptance consent you
        // sign in the accept flow, but CREATING one needs a standing
        // per-pair consent this app can't record yet — don't promise
        // "each pairing asks", the create flow here won't.
        hint: 'Also allows NFTs and assets without a reliable price — on a default the lender receives the asset itself rather than a sale. Accepting such a deal collects your consent in the accept flow; creating one needs a separate standing consent this app can’t record yet, so those creations stay unavailable here while enforcement is on.',
      },
    },
    coolingNote:
      'Chosen — becomes active once the safety cooldown finishes.',
    staleNote:
      'Not active: the protocol’s risk terms changed since you chose this. Confirm it again below to restore it.',
    unknownHeldNote:
      'Chosen, but not active yet — either a cooldown is still running or the risk terms changed. If it doesn’t activate, pick a lower level and then re-choose this one.',
    reaffirm: 'Confirm my level again',
    reaffirming: 'Confirming…',
    // Codex #1517 r4 — pre-write live revalidation aborts. A same-tier
    // re-submit RESTARTS the raise cooldown on-chain, so a click over a
    // stale page must abort, refresh, and say why instead of writing.
    alreadySelectedAbort:
      'That level is already set for your vault — this page was showing older information and has refreshed. Nothing was sent.',
    noLongerStaleAbort:
      'Your level no longer needs re-confirming — it was already brought up to date (perhaps from another device). This page has refreshed; nothing was sent.',
    directionNote:
      'Choosing a safer level applies instantly. Choosing a riskier level may wait out a short safety cooldown before it becomes active.',
    // Never claims current use (Codex #1547 r4): with a cooldown
    // configured, the riskier level is SAVED but not yet active —
    // "now using" would misstate the vault's effective state for the
    // whole cooldown window.
    raisedMsg:
      'Riskier level saved. It applies immediately — or, if a safety cooldown is configured, once the cooldown finishes.',
    loweredMsg: 'Level updated.',
    reaffirmedMsg:
      'Level confirmed against the latest risk terms. If a safety cooldown is configured, it becomes active once the cooldown finishes.',
    strict: {
      title: 'Strict mode',
      // "whose overall risk level is mid-tier", NOT "involving a
      // mid-tier asset" (Codex #1517 P2): the riskier side of a deal
      // decides its level, so a deal that pairs a mid-tier asset with
      // an illiquid one counts as illiquid — it uses the per-deal
      // consent path, and strict mode adds nothing there.
      blurb:
        'An opt-in that makes every deal whose overall risk level is mid-tier (liquid, but not blue-chip — decided by the riskier side of the deal) require one extra, deliberate per-deal confirmation on top of your level above.',
      on: 'Strict mode is ON — click to turn off',
      // Enabling is deliberately NOT offered here (Codex #1517 r1):
      // strict mode demands a fresh per-deal acknowledgement this app
      // can't collect yet, so switching it on from here would lock the
      // user out of their own mid-tier accepts once enforcement is on.
      // Turning it OFF is always offered as the recovery path for a
      // vault that enabled strict mode elsewhere — but note it is a
      // risk-INCREASING change (it removes the extra per-pair
      // acknowledgement requirement), which is exactly why the
      // contract's disable-linger cooldown keeps that requirement in
      // force for a window after the disable.
      offLocked:
        'Strict mode is OFF. Turning it on isn’t offered here yet: while on, every deal whose overall risk level is mid-tier needs an extra confirmation this app can’t collect yet — you’d be locking yourself out of those deals. Turning it off always works here.',
      updating: 'Updating…',
      disabledMsg:
        'Strict mode is off. If a safety cooldown is configured, the extra confirmation keeps applying until it finishes.',
      lingerNote:
        'You turned this off recently — the extra confirmation keeps applying until the safety cooldown finishes.',
      lingerUnknown:
        'We couldn’t check the turn-off cooldown, so a recent turn-off may still be keeping the extra confirmation active.',
      unreadable: 'We couldn’t read the strict-mode setting right now.',
    },
    // Advanced-mode detail line — raw protocol context for DEX-versed
    // users; Basic mode never shows these numbers.
    advancedDetail: tmpl(
      'risk-terms version {{terms}} · your anchor {{anchor}} · raise cooldown ends {{until}}',
      ['terms', 'anchor', 'until'],
    ),
    advancedNoCooldown: tmpl(
      'risk-terms version {{terms}} · your anchor {{anchor}} · no cooldown pending',
      ['terms', 'anchor'],
    ),
    // A FAILED unlock read must not read as "no cooldown" (Codex
    // #1517 r2) — the tier may simultaneously show as cooling.
    advancedCooldownUnknown: tmpl(
      'risk-terms version {{terms}} · your anchor {{anchor}} · cooldown state couldn’t be read',
      ['terms', 'anchor'],
    ),
  },

  keepers: {
    title: 'Keeper permissions',
    blurb:
      'Keepers are third-party services (or your own bot) you can allow to act FOR you. Today you can grant one action here: locking your protected account when you send LOCK from your linked chat. Extending a loan, closing it early and selling a position need no keeper permission: an extension both sides agreed to can be run by anyone, and the rest you start yourself or through your own instructions. Everything here is off until you turn it on, and two switches must both agree before a keeper can act: the master switch and the action on that keeper.',
    safetyNote:
      'A keeper can never receive your money — payouts always go to whoever holds the position. You can revoke any keeper (or flip the master switch off) at any time, and the protocol can pause all keepers at once. If a position changes hands, these permissions apply to the new holder’s settings, not yours.',
    masterLabel:
      'Allow my approved keepers to act (master switch — nothing runs while this is off)',
    addressPlaceholder: '0x… keeper address',
    // One entry per grantable action, keyed by name so the bit table
    // in data/keepers.ts can never drift by reordering.
    actions: {
      lock: {
        label: 'Lock my protected account for me',
        side: 'acts on your account',
        blurb:
          'Lock your protected account at once when you send LOCK from your linked chat. It works only while protection is on, and it can never unlock or move anything.',
      },
    },
    enabledOn:
      'Keeper access enabled. Keepers can now act where you granted permissions.',
    enabledOff:
      'Keeper access disabled — no keeper can act for you anywhere while this stays off.',
    addTitle: 'Approve a keeper',
    add: 'Approve keeper',
    added: 'Keeper approved.',
    alreadyListed:
      'That keeper is already approved — edit its permissions above instead.',
    save: 'Save permissions',
    updated: 'Keeper permissions updated.',
    revoke: 'Revoke',
    revoked: 'Keeper revoked — it can no longer act for you anywhere.',
    maskUnreadable:
      'We couldn’t read this keeper’s current permissions, so editing is disabled (saving now could silently overwrite them). Retry in a moment; revoking still works.',
    retiredBitsNote:
      'This keeper still holds older permissions (early close, offset close, listing or completing a position sale, extending a loan, or putting repaid money back into your offers) that no longer let it do anything. Saving clears them.',
    extraBitsNote:
      'This keeper also holds advanced permissions not shown here — they are preserved unchanged when you save.',
    atCap: tmpl(
      `You’ve reached the maximum of {{max}} approved keepers — revoke one to add another.`,
      ['max'],
    ),
    loading: 'Loading your keeper settings…',
    staleWarning:
      'We couldn’t refresh your keeper settings just now — what’s shown may be slightly stale. Revoking and saving still work.',
    unavailable:
      'We couldn’t load your keeper settings right now — please try again in a moment.',
  },

  /** Lender-side Layer 1 awareness card (LenderEarlyWithdrawalUXDesign
   *  §"Layer 1"). The inversion from the borrower chooser is the whole
   *  point: the borrower's card promotes ways to ACT, this one promotes
   *  the fact that doing nothing is the default that costs nothing in
   *  sale forfeitures. Wait renders FIRST and is worded conditionally —
   *  never as a promise of repayment. */
  // The loan page's interest-schedule card (#2524). Every figure and date
  // is the contract's own preview of the settlement; the copy adds only
  // who may act and what acting does. Two rules hold throughout:
  //
  //  - A settlement is permissionless, so nothing says only the lender
  //    (or only a keeper) can run it.
  //  - "Expected" is worked out at the loan's CURRENT amount and rate, so
  //    it is never called a fixed bill.
  periodicInterest: {
    title: 'Interest payments',
    checking: 'Reading this loan’s interest schedule…',
    unread:
      'This loan’s interest schedule could not be read just now, so its next deadline is not shown here. The page keeps trying.',
    labels: {
      schedule: 'Schedule',
      deadline: 'This period’s deadline',
      graceEnds: 'Grace ends',
      expected: 'Interest for the period',
      paid: 'Paid toward it so far',
      owed: 'Still owed',
    },
    cadenceMonthly: 'Every month',
    cadenceQuarterly: 'Every quarter',
    cadenceSemiAnnual: 'Every six months',
    cadenceAnnual: 'Every year',
    cadenceUnknown: 'A schedule this app does not recognise',
    expectedNote:
      'Worked out at the loan’s current amount and rate, so it goes down if part of the loan is repaid during the period.',
    phaseOpen: 'This period is open.',
    phaseGrace: 'This period’s deadline has passed. It can still be paid until the grace ends.',
    phaseDue: 'This period’s grace is over.',
    // What happens if the period is still short when grace ends, said
    // before it does. Per role: the collateral is the borrower's, the
    // payment is the lender's.
    payHintBorrower:
      'Interest you pay on this loan during the period counts toward it. If anything is still owed when the grace ends, anyone may settle the period by selling enough of your collateral to cover it.',
    payHintLender:
      'If anything is still owed when the grace ends, anyone may settle the period by selling enough of the borrower’s collateral to cover it. You are paid up to what is owed; whatever a sale cannot cover stays owed on the loan.',
    payHintViewer:
      'If anything is still owed when the grace ends, anyone may settle the period by selling enough of the borrower’s collateral to cover it.',
    // Said instead of the borrower's hint while settling periods is
    // switched off: payments still count, but no sale can follow.
    payCountsBorrower: 'Interest you pay on this loan during the period counts toward it.',
    routeRecord:
      'This period is fully paid. Recording it starts the next period. It moves no funds, and anyone may record it, so a keeper service may do it first.',
    /** For a wallet the contract refuses as the caller, in place of the
     *  button. */
    senderBlocked:
      'This wallet can’t record or settle this period. It is flagged by Vaipakam’s sanctions screen, and the contract refuses the call from it. Any other wallet can send it.',
    recordButton: 'Record this period',
    recording: 'Recording…',
    recorded: 'Recorded. The next period has started.',
    recordGone:
      'This period no longer needs recording here: it was settled, or it changed, since the page last read it.',
    routeSaleBorrower:
      'Something is still owed for this period, so anyone may now settle it by selling enough of your collateral to cover it. Paying what is still owed first closes the period without a sale.',
    routeSaleLender:
      'Something is still owed for this period, so anyone may now settle it by selling enough of the borrower’s collateral to cover it, and a keeper service may do it automatically. This page cannot run that sale: it needs a swap route quoted at the moment it runs.',
    routeSaleViewer:
      'Something is still owed for this period, so anyone may now settle it by selling enough of the borrower’s collateral to cover it.',
    // A period whose grace would end on or after the loan's due date.
    payWithLoan:
      'This is the loan’s last period. Interest still owed for it is paid with the loan at the end, and no collateral is sold for it before then.',
    routeWithLoan:
      'Something is still owed for this period. It is the loan’s last one, so that is paid with the loan at the end, and no collateral is sold for it on its own.',
    routeOff:
      'Settling periods is switched off on this deployment, so no period can be settled, and no collateral sold for one, while that lasts. What is owed stays owed on the loan.',
    routePaused: 'The protocol is paused, so this period cannot be settled until it resumes.',
    routeUnknown:
      'Whether this period can be settled right now could not be read: the deployment’s settlement switch or its pause did not answer.',
    readAt: tmpl('As of block {{block}}.', ['block']),
  },
  // The lender's forced close-out of a loan whose borrower stopped
  // paying. Three rules govern every string here, and each exists
  // because the contract makes the obvious wording false:
  //
  //  - Nothing states an AMOUNT. `triggerDefault` chooses between an
  //    internal match, a DEX sale and a full-collateral fallback while
  //    the transaction runs; no figure is knowable beforehand.
  //  - Nothing claims the lender is the only one who can do this. The
  //    call is permissionless, so a keeper may well get there first.
  //  - Nothing implies the money arrives by itself. Closing sets the
  //    loan terminal; the lender still claims afterwards.
  forcedClose: {
    title: 'This loan is overdue',
    // The card renders in states where the loan is NOT overdue — while
    // the borrower still has time, and while the checks are still
    // running. Reusing the overdue heading there would assert, in the
    // largest text on the card, the exact fact the body underneath is
    // saying is not yet true. Found by writing the e2e spec, which had
    // to match a heading that contradicted the state it was asserting.
    titlePending: 'If this loan is not repaid',
    // Deliberately not "liquidate": that word already names the
    // separate health-factor route on RiskFacet, and using it here for
    // the time-based one would conflate two different triggers with
    // different conditions.
    submit: 'Close out this loan',
    submitting: 'Closing out…',
    notYet:
      'The borrower still has time. Once the repayment window and the grace period after it have both passed, you can close this loan out yourself.',
    // Never says "not closable" — the app does not know that yet.
    unknown:
      'Still checking whether this loan can be closed out. Nothing has been ruled out — this is what the app has not read yet, not what the protocol has refused.',
    blockedSequencer:
      'The network’s sequencer is down or still recovering. Closing out is paused until prices can be trusted again — this usually clears on its own, so it is worth trying later.',
    readyInKind:
      'The grace period has passed, so you can close this loan out now. The collateral moves out of the borrower’s vault as-is rather than being sold, and you claim it afterwards from the Claims page.',
    // #2463 — the app now builds the sale route itself, at confirm time,
    // from the Diamond's own adapter list. Four sentences because the
    // card knows four different things: a venue it can ask exists, none
    // does, the list is still being read, or the read failed. Each says
    // the position IS eligible, which is the part a lender needs.
    readyNeedsRoute:
      'The grace period has passed and this loan can be closed out. Its collateral has to be sold on an exchange to do it. When you confirm, the app asks for a price from the exchanges it can reach among those the protocol uses on this network, and sends the routes with your close-out, best price first and the rest as back-ups. The protocol checks every attempt against its own price feed and will not sell below its minimum.',
    // Round 28 P2 still holds here: nothing submits `triggerDefault` on
    // its own, so the sentence must not imply an automated closer.
    readyNeedsRouteNoVenue:
      'The grace period has passed and this loan can be closed out — but its collateral has to be sold on an exchange to do it, and none of the exchanges the protocol uses on this network is one this app can ask for a price. No automated service currently submits it either, so closing this position needs an operator. Contact support rather than waiting for it to happen on its own.',
    // #2463 round 6: the protocol's own list has no enabled exchange (or
    // none registered), so the contract refuses EVERY caller — an
    // operator cannot close it either until governance enables one.
    readyNeedsRouteNoEnabledVenue:
      'The grace period has passed and this loan can be closed out, but its collateral has to be sold on an exchange to do it, and the protocol has no exchange enabled on this network. Until governance enables one, the protocol refuses this close-out from anyone, operators included, so there is nothing to submit yet.',
    readyNeedsRouteChecking:
      'The grace period has passed and this loan can be closed out. Its collateral has to be sold on an exchange to do it, and the app is still checking which exchanges it can ask for a price on this network.',
    // The protocol lists an aggregator here, but this deployment of the
    // app has no quote proxy configured to ask it through.
    readyNeedsRouteNotConfigured:
      'The grace period has passed and this loan can be closed out. Its collateral has to be sold on an exchange to do it, and the exchanges the protocol uses on this network are asked for prices through a service that, for this deployment of the app, is missing or not set up to ask them, so it cannot offer the sale from here. No automated service currently submits it either, so closing this position needs an operator. Contact support rather than waiting for it to happen on its own.',
    readyNeedsRouteUnreadable:
      'The grace period has passed and this loan can be closed out. Its collateral has to be sold on an exchange to do it, but the app could not read which exchanges the protocol uses on this network, so it cannot offer the sale from here right now. Reloading the page tries again.',
    // Shown while the confirm is waiting on the price requests.
    findingRoute: 'Asking exchanges for a price…',
    // #2463 round 15 — a route is being sent, but some exchange the app
    // asked never answered, so a back-up it might have offered is unknown.
    routeMissingAnswers:
      'Not every exchange the app asked answered in time, so the route being sent carries fewer back-ups than it might have. If the prices it does carry fail when the transaction runs, the close-out goes to the protocol’s fallback instead of a sale. You can still reject it in your wallet.',
    // Both refusals happen BEFORE the wallet is asked, which is why each
    // can say nothing was spent.
    routeNoQuote:
      'None of the exchanges this app asked gave a usable price for this sale just now, so nothing was sent and nothing was spent. Prices are asked for again each time, so it is worth trying again later.',
    // The re-read at confirm found the list changed since the card
    // rendered; each mirrors the matching card body.
    routeNoEnabledVenue:
      'The protocol has no exchange enabled on this network, so this sale cannot be routed by anyone until governance enables one. Nothing was sent and nothing was spent.',
    routeNoAskableVenue:
      'None of the exchanges the protocol uses on this network is one this app can ask for a price, so nothing was sent and nothing was spent. Closing this position needs an operator for now. Contact support rather than waiting for it to happen on its own.',
    // #2463 round 8 — a quote came back but the app could not read whether
    // the protocol would accept its route: a failed check, not a refusal.
    routeUnverified:
      'The app did not get an answer it could rely on from every exchange it asked, or could not check that the protocol would accept a route it was given, so nothing was sent and nothing was spent. Try again in a moment.',
    // #2463 round 14 — no reliable answer, AND some listed exchange was never
    // asked; the second fact is a standing limit a retry does not change.
    routeUnverifiedPartlyConfigured:
      'The app did not get an answer it could rely on from every exchange it asked, or could not check that the protocol would accept a route it was given, so nothing was sent and nothing was spent. Some of the exchanges the protocol uses on this network were also not asked, because this app cannot ask them from here. Trying again in a moment may help; if it keeps happening, contact support.',
    // The exchanges asked declined, and others the protocol lists were not
    // asked because this deployment has no quote service for them.
    routeNoQuotePartlyConfigured:
      'None of the exchanges this app asked gave a usable price for this sale just now, so nothing was sent and nothing was spent. Some of the exchanges the protocol uses on this network were not asked, because this app cannot ask them from here. Trying again later may help, and if it keeps happening, contact support.',
    // #2796 — the prices were collected for an amount the sale no longer
    // accepts: the debt accrued, a price moved or the collateral changed
    // since, so the quoted calldata is for the wrong amount.
    routeSaleSizeChanged:
      'The amount of collateral this sale must sell changed while the prices were being collected, so they no longer match it. Nothing was sent and nothing was spent. Confirm again to collect new prices.',
    routeRosterFailed:
      'We could not read this loan or the exchanges the protocol uses on this network, so nothing was sent and nothing was spent. Try again in a moment.',
    // The agent answered for every aggregator asked that this deployment
    // has no key for it — standing configuration, not a passing lack of
    // prices, so it does not say "try again later".
    routeNotConfigured:
      'This app is not set up to ask the exchanges for a price on this network, so it cannot route the sale and nothing was sent or spent. Closing this position needs an operator for now. Contact support rather than waiting for it to happen on its own.',
    // Says only what the preview observed — every route failed — not why:
    // a price under the minimum, expired calldata and a router outage all
    // emit the same event.
    // The preview ran and took neither sale branch: the loan's routing
    // changed (a collapsed loan-to-value, no collateral left) while the route
    // was being built, so the sale copy on this card no longer applies.
    routeEndingChanged:
      'The loan changed while the route was being found: checked against the chain just now, this close-out would no longer end in a sale, so the description on this card no longer matches what it would do. Nothing was sent and nothing was spent. Reload the page to see how the loan can be closed now.',
    routeWouldFallBack:
      'Checked against the chain just now, every exchange route for this sale failed, so sending it would close the loan into the protocol\'s fallback rather than a sale. Nothing was sent and nothing was spent. The app cannot tell from this check why the routes failed. Routes are built afresh each time, so trying again later may succeed; if it keeps happening, contact support.',
    // The same failure while the fallback is not open yet (#3538): the sale
    // is undone and only the attempt is recorded.
    routeWouldRecordFailure:
      'Checked against the chain just now, every exchange route for this sale failed. Sending it would sell nothing and leave the loan open, with only the failed attempt recorded. Nothing was sent and nothing was spent. The app cannot tell from this check why the routes failed. Routes are built afresh each time, so trying again later may succeed; if it keeps happening, contact support.',
    // The trial run could not be read, and a failed sale might close the loan
    // without one, which cannot be undone.
    routeEndingUnread:
      'We could not check on the chain how this close-out would end, and it might close the loan without a sale. Nothing was sent and nothing was spent. Try again in a moment.',
    // A loan whose collateral was all sold for missed payments ends as it is.
    readyNothingLeft:
      'The grace period has passed, so you can close this loan out now. None of its collateral is left, so there is nothing to sell and nothing to hand over: closing it out ends the loan as it stands.',
    // #5020 — a loan priced at opening is closed out only at a price. One of
    // its assets has none now, so the whole default reverts for every caller
    // and nothing moves. The asset is named in its own line below the body.
    blockedPriceMissing:
      'This loan is past its grace period, and it was opened with a price for both of its assets. One of them has no usable price right now, so the close-out waits for a price: until one can be read the protocol refuses it from anyone, not just you, and nothing moves. It can be sent once the price is back, so it is worth checking back later. If the price source has ended for good, the collateral can be sold at a falling price instead; this page shows when.',
    // #3640 — the last sale runs: the default is refused until it is over.
    blockedLastSale:
      'This loan is past its grace period and its whole collateral is on sale at a falling price, because one of its assets has no price source any more. While the sale runs nobody can close the loan out, not just you. A buyer’s payment settles the loan; if nobody buys, it can be closed out when the sale ends. The sale is shown on this page.',
    waitingForPrice: tmpl('Waiting for a price: {{asset}}', ['asset']),
    // #4474 — a price the oracle quorum distrusts reverts the whole
    // default (#666), for every caller, until the sources agree.
    blockedPriceDistrusted:
      'This loan is past its grace period, but the price sources the protocol reads for one of its assets disagree with each other right now. Rather than act on a price it does not trust, the protocol refuses this close-out from anyone, not just you, until they agree again. This can clear on its own, so it is worth checking back later.',
    // The loan-to-value read alone failed: an announced price silence, for
    // one, lets a close-out use a price the ordinary read refuses.
    valueUnread:
      'This loan is past its grace period, but its debt can’t be compared with the collateral’s value at the moment, because that figure can’t be read. It decides whether a close-out sells the collateral or hands it over, so this page offers no close-out until it can be read. This does not mean the protocol refuses one. Check back later.',
    // Round 34 P2 — a rental default recovers something else entirely.
    // `DefaultedFacet` clears the renter, leaves the lender's NFT where
    // it already is, and records a claim for the PREPAID rental asset
    // after fees. The in-kind copy said collateral moves out of the
    // borrower's vault and that the amount depends on what it is worth;
    // neither is true here.
    readyRental:
      'The grace period has passed, so you can end this rental now. Your NFT stays where it is and the renter’s access is removed. What becomes claimable is the rent that was paid up front, less fees — you claim it from the Claims page.',
    blockedPaused:
      'The protocol is paused right now, so nothing can be closed out until governance lifts it. Your position and the collateral behind it are unaffected by the pause.',
    // #2083 — reachable only on a deployment that switched KYC enforcement
    // on. Names that configuration as the reason, per the standing rule
    // that a deployment's own config is disclosed where it changes what a
    // user may do.
    blockedKyc:
      "This deployment has identity verification switched on, and the holder of this loan’s lender position does not meet the verification tier required for a loan of this value. Until they do, the close-out is refused for everyone, not just for you. The tier is judged against the loan's value as it stands, so this can change if that value moves.",
    // #4537 — a basket's default is its own contract entry.
    basketElsewhere:
      'This loan is past its grace period and is secured by a basket of assets. Closing out a basket loan is its own step on the contracts, with a sale plan for each asset, and this app does not send it yet. This does not mean the protocol refuses it.',
    // Not "the app cannot" — nobody can. Worth saying plainly, because
    // it is the one state on this card where waiting is genuinely
    // pointless and support is the only route.
    blockedNoConsent:
      'This loan is past its grace period, but it was opened without both sides recording the risk-and-terms acknowledgement the protocol requires before it will hand over collateral that has no market price. As things stand the close-out is refused for everyone, not just for you — contact support.',
    submitted:
      'Close-out submitted. Give the page a moment to catch up — what actually happened is decided while the transaction runs, and the refreshed position will show whether the loan ended. Anything that became yours appears on the Claims page.',
    // Round 50 P1 — shown once the app has waited past its own bound
    // without a receipt for the submitted transaction OR for anything
    // that replaced it. It says the true thing, which is that we do not
    // know: offering the button again here would invite a second
    // close-out behind a first that may still be live, and saying
    // nothing would present an indefinitely disabled button as an
    // ordinary pause. It names the wallet as the place to look because
    // the wallet is where the answer actually is.
    submittedUnaccounted:
      'Your close-out was sent, but we have not been able to confirm what happened to it. That does not mean it failed — a transaction can sit unconfirmed for a while and still go through, and if it does, this position will update on its own. We are still watching for it, and we keep watching if you leave this page and come back. Until we know, the button stays off, because sending a second close-out while the first may still be live could cost you a fee for nothing. Check this transaction in your wallet — that is where the answer is.',
    // Round 53 self-review. The persistence added in that round created a
    // dead end the copy above used to cover by accident: the record used
    // to die with the page, so reloading cleared a stuck hold. Now it
    // survives, and a lender whose transaction genuinely vanished has no
    // way back to the action at all — the app refuses forever, on a funds
    // path, over something it cannot verify.
    //
    // So it asks the person who CAN verify it. The app does not know the
    // transaction is gone and does not claim to; the lender reads their
    // wallet and tells us. That is the honest division of labour, and it
    // is why this is worded as their statement rather than as a reset
    // button.
    forgetSubmission: 'My wallet says this transaction is gone',
    forgetSubmissionNote:
      'We cannot check your wallet ourselves, so if your wallet no longer shows this transaction — not pending, not confirmed, simply gone — tell us and we will stop waiting for it and let you try again. Only do this if you have actually looked. If the transaction is still out there and later goes through, a second close-out could cost you a fee for nothing.',
    /* Round 63 P2 — the card KNOWS which of the three non-success
       endings happened, and used to drop that on the floor: the hold
       released, the ordinary copy and the button came back, and the
       lender was left to work out for themselves whether their close-out
       had reverted, been cancelled, or been displaced. Three sentences
       are cheap; making somebody reconstruct a funds-path outcome from
       an unchanged screen is not.

       Each says the same two things in its own terms — nothing changed,
       and you may try again — because that is what all three have in
       common and what a lender most needs first. What differs is the
       cause, and the cause is what tells them whether to expect it to
       happen again. */
    outcomeReverted:
      'Your close-out reached the blockchain and was rejected, so nothing moved and the loan is exactly as it was. You can try again. If it keeps being rejected, something about this loan has changed since you started — reloading will show its current state.',
    outcomeCancelled:
      'You cancelled this close-out from your wallet before it went through, so nothing moved and the loan is exactly as it was. You can start again whenever you like.',
    outcomeReplaced:
      'Another transaction from your wallet took this one’s place before it went through, so the close-out never ran and nothing moved. You can start again whenever you like.',
    /* #2086 — after a reload, the nonce this close-out was sent with has
       been spent by a transaction we cannot identify: a Speed Up of the
       close-out itself, a cancel, or something else. Only the first ran
       the close-out, so the copy says it MAY have, and points at the
       position, which the card refreshes before re-offering anything. */
    outcomeSuperseded:
      'While this page was closed, another transaction from your wallet took this close-out’s place in the queue, and we cannot tell which one. If your wallet sped the close-out up, it may have gone through; if it was a cancel or a different transaction, nothing moved. What you see here now is the loan as it actually stands.',
    /* Round 54 P2 — shown when this browser REFUSED to store the record
       of a close-out (private mode, storage disabled, quota). The hold
       still works on this page; what does not survive is a reload, which
       is precisely the protection the stored record exists for. Saying
       "reloading loses this" is a smaller and more useful statement than
       either silence or a general warning about browser settings, so it
       names the one action to avoid and why. */
    submitRecordNotStored:
      'This browser would not let us save a note of the close-out you just sent. Nothing is wrong with the transaction itself — but if you reload this page or come back to it later, we will have forgotten that you sent it, and you may be offered the button again while it is still going through. Until this position updates, please avoid reloading, and check the transaction in your wallet if you are unsure.',
    /* Round 54 P1 — the second tab's refusal. Deliberately about the
       RECORD rather than about the chain: this browser knows a close-out
       for this loan was sent from it, and knows nothing about whether it
       succeeded. Both halves are stated because a lender who is told only
       "already sent" will reasonably assume the position is closed. */
    alreadySubmittedElsewhere:
      'A close-out for this loan has already been sent from this browser — most likely in another tab. We have not sent a second one. This page will follow that transaction and update when it settles; check your wallet if you want to see where it is.',
    // Round 28 P2 — names WHO is paid, not just who may act. The
    // proceeds follow the lender position NFT as it stands when the
    // transaction runs, and this card is reachable by a wallet whose
    // last ownership poll is up to a minute old.
    notExclusive:
      'Anyone can close out an overdue loan, not just you. If someone else does it first, this position will show as closed. Whatever the close-out recovers goes to whoever holds the lender position for this loan at that moment — so if you have transferred or sold it, it is theirs, not yours.',
    claimNote: 'Closing out does not move funds to your wallet by itself. What you are owed becomes claimable once the loan has fully closed.',
    // #2463 round 7 — the sale route has a second ending the generic note
    // misdescribes: a fallback-pending loan is claimable WHILE pending
    // (`ClaimFacet.claimAsLender` accepts FallbackPending and ends the
    // loan as part of the claim), so "once the loan has fully closed"
    // would tell the lender to wait while the borrower can still cure.
    claimNoteSale:
      'Closing out does not move funds to your wallet by itself. If the sale goes through, what you are owed becomes claimable once the loan has fully closed. If the close-out ends in the fallback instead, you do not need to wait for anything else: you can claim from the Claims page straight away, and claiming is what ends the loan. Until you claim, the borrower can still repay or add collateral.',
    claimNoteNothingLeft:
      'This close-out adds nothing to what you can claim. Anything already set aside for you on this loan stays yours to claim.',
    // The shared note names a collateral valuation, and a rental has none:
    // it makes the FIXED prepaid rent claimable after the treasury split.
    outcomeNoteRental:
      'What becomes claimable is the rent that was already paid, less the protocol’s share. It does not depend on what anything is worth when the transaction runs.',
    outcomeNoteNothingLeft:
      'Nothing more comes back from this close-out, because no collateral is left behind the loan.',
    intentNote:
      'If the borrower has a pending swap-to-repay order on this loan, closing out cancels it.',
    outcomeNote:
      'How much comes back depends on what the collateral is worth when the transaction runs, so the amount is not known in advance.',
    // #2463 — the sale route has an outcome the other notes do not: if
    // no attempt meets the protocol's minimum, the close-out still
    // SUCCEEDS, into the full-collateral fallback (FallbackPending). That
    // is a different recovery from a sale, and the borrower can still
    // cure it, so it is stated rather than left to the receipt.
    outcomeNoteSale:
      'If the sale goes through, the collateral is sold for the asset you lent, and how much comes back depends on the price it gets when the transaction runs — so the amount is not known in advance. If no exchange can sell at the protocol’s minimum at that moment, nothing moves and the failed sale is only recorded — or, once an earlier failed sale is at least ten minutes old, the loan moves into the protocol’s fallback, where you can claim collateral instead of sale proceeds, and until you do the borrower can still repay or add collateral.',
    // #2463 — the time-based default pays its caller the same dynamic
    // incentive as a liquidation, out of the sale proceeds and before
    // they are divided. Paid only when the sale succeeds. A flagged wallet
    // cannot send the default at all, so it is shown `senderBlocked` instead.
    // Round 4 P2 — the incentive is dynamic: it shrinks as the sale's
    // realised slippage grows and is zero at the maximum, so none of the
    // variants may promise a payment.
    /** Replaces the card's body, and its button, for a wallet the contract
     *  refuses as the sender of a default (`isRecipientBarred`, #4537). */
    senderBlocked:
      'This wallet can’t send the close-out. It is flagged by Vaipakam’s sanctions screen, and the contract refuses the call from it. Any other wallet can send it, and what the close-out recovers still belongs to the lender position.',
    saleIncentiveYours:
      'One part is different: if the sale goes through, the protocol may pay whoever submits this transaction an incentive out of the sale proceeds, sent straight to the submitting wallet before the rest is divided. Its size depends on how close the sale comes to the protocol’s price, and it can be nothing. Submitting this yourself means any such part comes to you immediately; it is not added on top of what the sale raised.',
    saleIncentiveUnknown:
      'One part is not settled yet. If the sale goes through, the protocol may pay whoever submits this transaction an incentive out of the sale proceeds, sized by how close the sale comes to the protocol’s price and possibly nothing, and never to a wallet the sanctions oracle has flagged — and the check on yours has not come back. Until it does, we cannot tell you whether it could apply to you.',
    // The six receipt rows. `youReceive` is the one worth reading
    // twice: every other receipt in the app puts a figure here, and
    // this one cannot, because the contract has not chosen between its
    // three settlement paths yet. Saying "the collateral" and naming
    // the claim step is the true answer; a number would be invented.
    receipt: {
      youReceive:
        'The borrower’s collateral, handed over as it stands. You claim it afterwards. No figure is known in advance.',
      youLock: 'Nothing.',
      youMayOwe: 'Nothing beyond the network fee.',
      // Both real, and neither obvious. A lender who closes out has
      // given up the loan running to term — which, if the borrower was
      // about to pay, was worth more than the collateral.
      youCanLose:
        'If the collateral is worth less than you are owed, you absorb the shortfall. This transaction ends the loan for good — the borrower can no longer repay it with interest.',
      fees: 'The network fee.',
      whenThisEnds: 'Straight away — this transaction ends the loan.',
    },
    // A loan with no collateral left: the close-out only ends it.
    nothingLeftReceipt: {
      youReceive:
        'Nothing from this close-out, because no collateral is left behind the loan. Anything already set aside for you on this loan stays yours to claim.',
      youLock: 'Nothing.',
      youMayOwe: 'Nothing beyond the network fee.',
      youCanLose:
        'You absorb whatever the loan still owes you. This transaction ends the loan for good — the borrower can no longer repay it.',
      fees: 'The network fee.',
      whenThisEnds: 'Straight away — this transaction ends the loan.',
    },
    // #2463 — the receipt for a close-out that sells the collateral.
    // The shared one above leads with the collateral itself, which is
    // what a sale route delivers only when the sale fails.
    saleReceipt: {
      youReceive:
        'Your share of what the collateral sells for, in the asset you lent — up to what you are owed, with anything above that going back to the borrower. If the sale cannot go through, collateral instead, through the protocol’s fallback. If, before the transaction runs, the collateral’s value collapses past the protocol’s threshold, the collateral itself, handed over directly. If a price for either asset stops being available, or its price sources come to disagree, nothing at all: the protocol refuses the attempt, which then costs only the network fee. Which of these happens is decided while the transaction runs, and either way you claim it afterwards. No figure is known in advance.',
      youLock: 'Nothing.',
      youMayOwe: 'Nothing beyond the network fee.',
      youCanLose:
        'If the sale raises less than you are owed, you absorb the shortfall. Where this transaction does end the loan, it ends it for good — the borrower can no longer repay it with interest. Where the sale cannot go through, the loan stays open and the borrower may still repay or add collateral.',
      // Round 3 P2 — the sale charges apply only to a sale; the fallback has
      // none.
      fees: 'The network fee. If the sale goes through, the protocol’s share of the proceeds and the incentive paid to whoever submits it come out of those proceeds. If the close-out ends another way, there is no sale and none of those sale charges apply.',
      whenThisEnds:
        'Usually straight away — a sale ends the loan. If the sale cannot go through, the loan stays open with the failed sale recorded, or, once an earlier failed sale is at least ten minutes old, moves into the protocol’s fallback: you can claim the collateral, and until you do the borrower can still repay or add collateral. If the collateral is handed over directly instead, because its value collapsed past the protocol’s threshold before the transaction ran, the loan ends straight away and the borrower can no longer repay it.',
    },
    // Round 39 P2 — the shared receipt above describes collateral-sale
    // economics, and a rental default has none of them. `DefaultedFacet`
    // removes the renter's access, leaves the lender's own NFT exactly
    // where it is, and records a claim for the PREPAID rent after fees.
    // Nothing of the borrower's moves, there is no sale, and there is no
    // shortfall to absorb — so every row needed its own answer rather
    // than a reworded one. This is the fourth surface to carry the wrong
    // rental description (card body, functional spec, release note, and
    // now the confirmation); the receipt was missed each time because it
    // is state-independent and reads correctly for the majority route.
    rentalReceipt: {
      youReceive:
        'The rent that was paid up front, less fees, in the asset it was paid in. Your NFT is not part of this — it stays where it already is. You claim the rent afterwards from the Claims page.',
      youLock: 'Nothing.',
      youMayOwe: 'Nothing beyond the network fee.',
      youCanLose:
        'Nothing. The rental term and the grace period after it have both already passed, so there is no remaining term to give up and no rent still to build up — the whole term was paid for up front. Your NFT never leaves your vault, and there is no shortfall for you to absorb. Until this runs, the renter keeps access they are no longer entitled to.',
      fees: 'The network fee, plus the protocol’s share of the prepaid rent.',
      whenThisEnds:
        'The rental ends when this transaction settles. Your NFT does not move, and what was prepaid becomes claimable.',
    },
  },
  lenderExit: {
    title: 'Your options as the lender',
    blurb:
      'You don’t have to do anything with this position. If you want out before the due date, here’s what that costs:',
    switchToAdvanced: 'Show these tools (switches to Advanced view)',
    switchNote:
      'These tools live in the Advanced view. Switching keeps you on this page — nothing is submitted.',
    jump: 'Go to this option',
    options: {
      wait: 'Wait for the loan to run its course',
      // Two shapes, chosen from the loan's OWN schedule. A single
      // end-of-term sentence on a periodically-settling loan misstates
      // WHEN the lender is paid, which is the fact this row exists to
      // convey. Both are conditional — neither promises repayment.
      waitDescAtClose:
        'Nothing to do — if the borrower repays, you claim the loan amount plus the agreed interest at the end. If they don’t, the normal default process applies and recovery can be less.',
      // Codex r4 P2 — a partial-repay loan pays the lender DURING the
      // term even with no periodic schedule: `repayPartial` transfers
      // that share of principal plus the interest built up on it right
      // away. The plain at-close sentence states the timing wrongly for
      // those loans, which is the same defect the cadence split exists
      // to avoid, arriving by a second route.
      waitDescAtClosePartial:
        'Nothing to do — if the borrower repays, you claim the remaining loan amount plus the interest still owed at the end. This loan also lets them repay part of it early, and when they do, that share of the loan amount and the interest built up on it reach you at the time rather than at the end. If they don’t repay, the normal default process applies and recovery can be less.',
      waitDescPeriodic:
        'Nothing to do — interest is paid to you on this loan’s own schedule as the borrower settles it, and you claim the loan amount plus whatever interest is still outstanding at the end. If they don’t repay, the normal default process applies and recovery can be less.',
      waitDescChecking:
        'Nothing to do — we’re still reading this loan’s interest schedule, which decides whether you’re paid during the term or only at the end.',
      // Codex r7 P2 — a FAILED cadence read arrives as the same
      // `undefined` a loading one does, and showing the checking line
      // for a persistent failure promises an answer that is not
      // coming. Says what is and is not known.
      //
      // Codex r11 P2 — it used to add "the loan's own terms above are
      // the record", which was a FALSE POINTER: the terms row renders
      // rate, duration and due date only, and has never carried the
      // cadence. Sending a lender to a surface that cannot answer is
      // worse than admitting the gap, because they spend the trip
      // before finding out. Names a recovery that can actually work
      // instead — the read is a live one, so retrying is the real fix
      // — and says plainly that the amount owed is unaffected, since
      // the open question is only WHEN it arrives.
      waitDescUnknown:
        'Nothing to do — if the borrower repays, you claim the loan amount plus the agreed interest. We couldn’t read this loan’s interest schedule, so we can’t say here whether that reaches you during the term or only at the end. It doesn’t change what you’re owed. Reloading the page usually clears this. If they don’t repay, the normal default process applies and recovery can be less.',
      waitCost: 'Costs nothing — this is the default.',
      // Waiting is only the cost-free default when nothing else can
      // fire (Codex r24 P2). While a listing of yours stands, doing
      // nothing does NOT select this row: a buyer can complete the sale
      // at any moment, and the sale rows two lines below say what that
      // costs. Two rows describing the same live listing must not
      // disagree about whether it costs anything.
      waitCostListed:
        'Not the default while your listing stands — a buyer can complete it at any moment, with the costs named below. Cancel the listing first to make waiting the cost-free choice.',

      sellNow: 'Sell your position now',
      sellNowDesc:
        'Sell this position straight into a standing lending offer that matches it. You’re paid immediately from funds already locked by that lender, and the borrower’s rate and due date don’t change.',
      // #1209 — a sale no longer gives up the seller's earned interest: it
      // becomes the seller's claim on the loan, and the only cost is the
      // buyer's rate top-up.
      //
      // Codex r1 P1 — a single cost figure reads as EXHAUSTIVE, and it is
      // not: both sale paths also migrate any
      // held-for-lender balance to the buyer and atomically forfeit the
      // seller's pending interaction-reward entry. The held balance can
      // dwarf the interest figure, so naming only the interest
      // component can induce a value-losing decision. The card cannot
      // price these, so it NAMES them rather than implying they do not
      // exist.
      //
      // It no longer says "open the tool for the actual figures"
      // (Codex r26 P2). Verified: neither `EarlyExitFlow` nor
      // `LoanSaleFlow` reads or renders the held balance or the reward
      // entry — both show only `sellerEconomics`' payout and current
      // settlement cost. So the promise was unfulfillable, and worse
      // than unfulfillable: the tool DOES show a cost figure, a
      // narrower one, which then reads as the complete cost precisely
      // because this card sent the lender there to find it.
      //
      // The line now scopes the pointer to the figure the tool really
      // has, and says plainly that the other two are not quantified
      // anywhere yet. Pricing them is follow-up work; claiming a
      // destination that prices them was the defect.
      sellNowCost:
        'Costs only the buyer’s rate top-up, when their rate is above this loan’s own, and the tool shows that figure. The interest you earned so far is not given up: it stays yours as a claim on the loan, paid as the borrower pays interest. On top of that, any balance already being held for you on this loan transfers to the buyer (apart from interest you earned that is waiting in it, which is paid into your vault), and your pending reward entry for this position is given up. Those two are not shown as amounts anywhere yet — check your held balance and rewards before you sell.',
      // FOURTH loss, and only on a Full-stamped position (Codex r12
      // P2). `FeeEntitlement` is keyed by loanId, NOT by lender, and no
      // sale path resets it — only `repriceFeeEntitlementOnExtension`
      // touches the stamp. So the lender NFT carries `lenderMode ==
      // Full` to the buyer, who inherits the interest-fee bump for the
      // remaining term without paying any `C*` of their own. The seller
      // paid that in VPFI up front and keeps only the part already
      // settled.
      //
      // Named, NOT priced — the same treatment as the held balance and
      // the reward entry, and for the same reason: the card cannot
      // compute a remaining-term share and a number it guessed at would
      // be worse than the sentence. A separate line rather than a
      // longer one so the base cost sentence stays identical for every
      // position and needs no second translation.
      // Says "paid for", never "you paid for" (Codex r22 P2). The
      // entitlement is scoped to the LOAN, not the holder, so a lender
      // who acquired this NFT by transfer or an earlier sale inherits
      // the plan without having paid its tariff. Telling them they paid
      // hands a secondary holder a false personal cost basis at the
      // moment they are deciding whether to sell — a misstatement about
      // their own money, which is the one thing this card exists to
      // avoid. The forfeiture is true for every holder; only the
      // payment is not.
      costFullTariff:
        'This position is on the Full fee plan, paid for in VPFI when the loan opened. The plan travels with the position, so the part of it covering the rest of the term goes to the buyer and is not refunded.',
      sellNowNoOffers:
        'No lending offer on the book matches this position right now — check back later, or list it below instead.',
      // The same, when the listing row is refused too: the sentence
      // must not offer a listing as the way out.
      sellNowNoOffersNoListing:
        'No lending offer on the book matches this position right now — check back later.',

      list: 'List your position for sale',
      listDesc:
        'Publish this position at your asking rate and wait for a buyer. The sale settles only when someone accepts.',
      listCost:
        'Costs only the buyer’s rate top-up, when their rate is above this loan’s own, and the tool shows that figure. The interest you earned so far is not given up: it stays yours as a claim on the loan, paid as the borrower pays interest. On top of that, any balance already being held for you on this loan transfers to the buyer (apart from interest you earned that is waiting in it, which is paid into your vault), and your pending reward entry for this position is given up. Those two are not shown as amounts anywhere yet — check your held balance and rewards before you sell.',
      // Cross-party disclosure: listing does not only bind the seller.
      // Codex r1 P2 ×2 — two corrections to what this used to claim.
      // (a) Partial repayment is NOT held: the borrower surface
      // deliberately leaves it open, because an acceptance binds the
      // CURRENT principal and a paydown simply invalidates a pending
      // buyer's signature. Saying otherwise overstated the burden on
      // the counterparty. What IS held is collateral withdrawal (the
      // on-chain guard) and the borrower's offset path.
      // (b) Expiry does not clear the holds. It stops a buyer taking
      // the listing, but the open route and the borrower's held path
      // persist until someone runs the permissionless teardown —
      // so "until it expires" promised an automatic unwind that does
      // not happen.
      listStructural:
        'While the listing stands, moving your position NFT cancels the listing’s chance to complete. The listing also holds one of the BORROWER’s options on this loan: the protocol refuses to give back any collateral, to protect the buyer’s signed terms. Their repayments, full or partial, and their other ways out stay open, so the loan can end before a buyer comes. The hold ends when a buyer completes or you cancel; if the listing simply expires, it stays in place until someone runs the cleanup that clears it.',
      listAlreadyListed:
        'Already listed — this position is on sale now. The listing card below shows its terms and lets you cancel it.',
      // Codex r5 P2 — the line above promises a cancel the pending card
      // does not offer when it cannot recover the listing's record
      // (`pendingNoId`: "listed from another device, so cancelling here
      // isn't available"). Two surfaces contradicting each other about
      // what a lender can do to a live sale is worse than either being
      // vague, so this variant matches what the card below will
      // actually show.
      listAlreadyListedNoCancel:
        'Already listed — this position is on sale now. It was listed from another device, so it can’t be cancelled here; cancel it where it was listed. The card below shows what this device can still see about it.',
      // Codex r1 P2 — the direct sale is refused too while a listing
      // stands (`SaleOfferAlreadyExists`), AND the page suppresses the
      // instant-exit card entirely, so this row's jump would have
      // scrolled to nothing at all.
      sellNowAlreadyListed:
        'Not available while this position is listed for sale — cancel the listing first, using the card below.',
      // Same correction as `listAlreadyListedNoCancel`, one row over:
      // this row named the cancel as the fix, so it must not name a
      // cancel this device cannot perform. Fixing only the listing row
      // would have left the identical wrong instruction on the row
      // directly above it.
      sellNowAlreadyListedNoCancel:
        'Not available while this position is listed for sale. The listing was made from another device, so it can’t be cancelled here — cancel it where it was listed.',
      // Codex r3 P2 — both sale tools are held behind the
      // fee-entitlement disclosure read, and their jump anchors go
      // with them. A row left available then rendered a jump to an
      // element that did not exist, and the click did nothing at all.
      // Codex r8 P2 — the two ways a cancel can be absent want
      // different sentences. A missing offer record really does mean
      // "listed elsewhere"; a FAILED holder read says nothing about
      // where it was listed and may clear on retry, so sending that
      // lender to another device invents a cause. My own r7 fix
      // created this by folding the second case into the first.
      listAlreadyListedCancelUnverified:
        'Already listed — this position is on sale now. We couldn’t confirm you still hold it from this device, so the cancel control isn’t available here at the moment; the card below shows what we can see, and reloading may restore it.',
      sellNowAlreadyListedCancelUnverified:
        'Not available while this position is listed for sale. We couldn’t confirm you still hold it from this device, so cancelling isn’t offered here at the moment — reloading may restore it.',
      // Codex #3024 r1 — the contract says a listing stands, but this
      // device's own listing read has not answered, so no listing card
      // renders below and where it was made is unknown.
      listAlreadyListedUnread:
        'Already listed — this position is on sale now. This device hasn’t read the listing’s details yet, so its terms and cancel control aren’t shown here; reloading retries.',
      sellNowAlreadyListedUnread:
        'Not available while this position is listed for sale. This device hasn’t read the listing’s details yet, so cancelling isn’t offered here at the moment — reloading retries.',
      // Codex r8/r9/r10 P2 — these two sentences used to NAME the read
      // involved, and the name was wrong twice: r8 sent a token-metadata
      // failure into a fee-terms sentence, r9 split them apart, r10
      // found a THIRD prerequisite arriving in the fee sentence again.
      // Naming a cause the reader cannot act on, and getting it wrong,
      // is worse than naming none — so both now say what is true of
      // every prerequisite, and the remedy, which is identical in each
      // case. See `SaleToolsState` for why the states collapsed rather
      // than growing a third name to keep straight.
      saleToolsChecking:
        'Not available yet — we’re still reading the details a sale needs before it can be started.',
      saleToolsFailed:
        'Not available right now — one of the details a sale needs couldn’t be loaded. Reload the page to try again.',
      // Codex r3 P2 — the operator kill switch (`VITE_DISABLED_FLOWS`)
      // disables the listing action and shows an incident banner
      // inside the tool. Scoped to LISTING: the direct sale carries no
      // kill switch, so gating it too would invent a blocker.
      listUnavailableFlowDisabled:
        'Not available right now — new listings are paused on this deployment while an issue is looked into. Your position is unaffected and the other options still apply.',
      // The listing window is clamped at maturity, and the contract
      // refuses a window shorter than MIN_SALE_LISTING_SECONDS — so in
      // the last hour of a term no listing can be created, while the
      // instant sale stays available (Codex r18 P2).
      listUnavailableTooClose:
        'Too close to the due date to list — a listing needs at least an hour before the loan matures. Selling into a standing offer still works.',
      // Same refusal, WITHOUT the instant-sale assurance (Codex r22
      // P2). The final-hour cutoff outranks the shared prerequisites,
      // so when a fee-entitlement, token-metadata or seller-window read
      // has also failed the listing row wins the precedence contest and
      // its cheerful tail sat directly beside a sell-now row explaining
      // it could not be started either. Pointing at the one exit that
      // is also shut is worse than saying nothing about it.
      listUnavailableTooCloseOnly:
        'Too close to the due date to list — a listing needs at least an hour before the loan matures.',
      listUnavailableNetwork:
        'Not available on this network yet — the listing tools aren’t published to this deployment.',
      listUnavailableNft:
        'Not available for this position — listing currently supports loans backed by ERC-20 collateral only.',
      // #1841 — the sentence for each refusal the contract's sale verdict
      // can return (`SaleExitVerdictFacet`), keyed in `lenderExitRows`
      // on the custom error the sale entry itself raises. Refusals with
      // an older sentence above (already listed, past due, too close to
      // the due date, NFT collateral, the borrower's offset) keep it.
      refusal: {
        verdictChecking: 'Checking whether this sale can be started on this position…',
        verdictFailed:
          'Not available right now — we couldn’t check whether this sale can be started. This usually clears on its own; reloading also retries.',
        // A Diamond cut before the verdict existed answers
        // `FunctionDoesNotExist` every time, so this is a fact about the
        // deployment, not a transient failure.
        verdictUnserved:
          'Not available here — this network’s contracts can’t yet say whether a sale can be started, so the app doesn’t offer one.',
        paused:
          'Not available while the protocol is paused. Waiting still applies.',
        // Deliberately non-specific (the retail copy rule): the detailed
        // explanation belongs to the in-app banner a flagged wallet sees.
        screened:
          'Not available — the protocol refuses this sale for one of the addresses involved.',
        loanNotActive:
          'Not available — a sale can only be started on a loan that is running normally, and this one isn’t right now (for example, it may be settling after a missed repayment). Waiting still applies.',
        notHolder:
          'Not available from this wallet — only the wallet holding the lender position can sell it.',
        rental: 'Not available for this loan — positions in NFT rentals can’t be sold.',
        relistCooldown:
          'Not available yet — a listing that ended without a buyer can’t be relisted straight away.',
        // Replaces the old held-VPFI line, which also promised that
        // selling now stayed open. Whether it does is the direct route's
        // own verdict, shown on its own row.
        heldVpfi:
          'Not available until the VPFI balance held on this position is cleared — a listing needs a single settlement identity.',
        durationCap: tmpl(
          'Not available yet — the rest of this loan’s term is longer than the longest listing allowed ({{cap}} days).',
          ['cap'],
        ),
        assetPaused:
          'Not available while one of this loan’s assets is paused by the protocol.',
        admissionBlocked:
          'Not available right now — the position doesn’t meet the protocol’s conditions for a buyer to take it over (its collateral cover or terms). That can change as prices move.',
        admissionUnpriceable:
          'Not available right now — a price for one of this loan’s assets can’t be read, so the protocol can’t check the sale.',
        admissionUnknown:
          'Not available right now — the protocol couldn’t check whether this position can change hands.',
        // A refusal this build has no words for is still a refusal: the
        // route is closed either way, and calling it open because the
        // sentence is missing would be the one wrong answer.
        unrecognised: tmpl(
          'Not available — the protocol refuses this sale ({{name}}).',
          ['name'],
        ),
        unnamedError: 'a reason this app doesn’t recognise',
        // The contract's lower bound by time alone, or by a step anyone
        // may take (clearing an expired listing). A decision only some
        // can make (the lender cancelling a listing) can lift it sooner,
        // so the time is stated as that bound and no more (Codex #3024 r2).
        reopensEarliest: tmpl(
          'Left to time, the earliest this lifts is {{time}}. A step someone chooses to take, such as cancelling a listing, can lift it sooner.',
          ['time'],
        ),
      },
    },
    // Past maturity BOTH sale rows flip to this: a fully-elapsed term
    // is refused at creation, so advertising an exit that cannot be
    // created would be a lie. Note this does NOT retire a listing that
    // already went live — that surface keeps telling its own truth.
    pastDue:
      'This loan is past its due date — the borrower repays it or the default process resolves it. New sales can’t be started now.',
    checking: 'Checking which of these are available on this position…',
  },

  earlyExit: {
    receiptYouReceive: tmpl(
      '~{{toSeller}}, paid straight to your wallet in the same transaction — selling to offer #{{offerId}} at {{rate}} yearly.',
      ['toSeller', 'offerId', 'rate'],
    ),
    receiptLockNothing: 'Nothing.',
    receiptOweNothing: 'Nothing — you approve nothing and pay nothing out of pocket.',
    receiptCanLose: 'Only the rate difference for the remaining term, when this buyer’s rate is above the loan’s own. It is already taken from the figure above, and the exact amount is re-read live when you confirm. Your earned interest is not paid now: as a claim on the loan it carries the borrower’s risk, as it did while you held the position.',
    receiptFees: 'No fee is taken at the sale. When your claim is paid, the protocol’s usual cut of interest comes out of it, as it would have if you had kept the position.',
    receiptEnds: 'Immediately — your position transfers to the buyer and you’re done with this loan. The borrower’s rate and due date don’t change.',
    title: 'Exit this loan early',
    blurb:
      'Sell your side of this loan to another lender with a matching open lending offer. You’re paid immediately from their already-locked funds, with nothing to approve, and the borrower’s terms don’t change at all. The interest you earned while you held the position stays yours as a claim on the loan.',
    pickerLead: 'Open lending offers that can buy you out:',
    none:
      'No matching lending offers right now. An offer must match this loan’s assets, cover its remaining amount, and fit inside its remaining time — check back later.',
    unavailable:
      'We couldn’t load matching offers right now — please try again in a moment.',
    rowReceive: tmpl(`you’d receive ~{{amount}} now`, ['amount']),
    offerRowLine: tmpl('Offer #{{id}} · {{rate}} yearly · {{duration}}', ['id', 'rate', 'duration']),
    shortfallWarn:
      'This buyer expects a higher rate than your loan pays, so the difference for the remaining term is taken from your payout. Your earned interest does not cover it: that stays your claim on the loan.',
    action: 'Review exit',
    confirm: 'Confirm — sell my position',
    done:
      'Position sold — the payout is already in your vault, and this loan now belongs to the new lender. The interest you earned stays yours as a claim on the loan: Claims shows it, and you collect there whatever reaches your vault.',
    loadingOffers: 'Looking for matching lending offers…',
    figureMoved:
      'The payout figure moved with time, so the review closed — open it again to confirm against the current number.',
    // #3412 — the direct sale is bound to the chain's own quote of the two
    // seller figures (`quoteSellerBounds`, the listing's computation), read
    // when the review opens, and refused rather than made if either is worse
    // when it runs.
    floorLoading: 'Reading the least this sale would pay you…',
    floorUnavailable:
      'The least this sale would pay you couldn’t be read right now, so it can’t be reviewed until it can. Try again shortly.',
    receiptFloor: tmpl(
      'At least {{amount}} {{sym}} once the rate top-up is taken, if the sale goes through within the next 30 minutes. The sale is refused rather than made if it would pay you less.',
      ['amount', 'sym'],
    ),
    receiptHeld: tmpl(
      '{{amount}} {{sym}} already set aside for the lender on this loan moves to the buyer with the position, apart from any interest you earned that is waiting in it. The sale is refused if more than this has been set aside by the time it runs.',
      ['amount', 'sym'],
    ),

    moreOffers: tmpl(
      '{{count}} more matching offers pay less than the ones shown.',
      ['count'],
      { one: '{{count}} more matching offer pays less than the ones shown.' },
    ),
    checking: 'Checking whether this loan can be exited early…',
    checkFailed:
      'We couldn’t read this loan’s exit details right now — retrying.',
  },

  // Borrower-side view of a lender-sale listing on THEIR loan
  // (#1503 PR-A follow-up): what a live listing holds, what stays
  // open, and the permissionless cleanup that frees the held options
  // once the listing has ended.
  saleHold: {
    title: 'The lender listed this position for sale',
    liveBody:
      'While the listing stands, you can’t take collateral back. Everything else stays open: repay in full, repay partially, close the loan early, or post an offer that closes it; a partial repayment shrinks the amount a buyer would take over. The listing ends on its own: at latest 30 days after it was created, or at the loan’s due date, whichever comes first (the lender can also cancel it sooner).',
    liveEnds:
      'If the listing expires without a sale, a cleanup button appears here to free your collateral withdrawal; if the lender cancels the listing, the hold simply ends on its own — no cleanup needed.',
    acceptedBody:
      'A buyer accepted the lender’s sale listing and its completion is pending (it normally settles inside the buyer’s own transaction; a stuck one has a recovery completion on the lender side). The buyer’s funds are already committed, so your repayment and exit options are briefly paused — repaying, closing, or changing the amount now would break the in-flight purchase. Once the sale settles, whichever options the loan’s remaining term still allows come back.',
    completionPaused:
      'Paused while an accepted sale of the lender’s position completes — the buyer’s funds are already committed, and settling or changing this loan now would break that in-flight purchase. This state normally lasts moments; once the sale settles, the options the loan’s remaining term still allows come back.',
    acceptedOnFallback:
      'A buyer accepted the lender’s sale listing, but that purchase cannot complete while this loan is awaiting its fallback resolution — so nothing here is being held up waiting for it, and your options stay open. Restoring enough collateral returns the loan to normal, after which the purchase can finish; settling the loan instead ends it, and the purchase ends with it.',
    checkFailed:
      'We couldn’t verify whether a sale of the lender’s position is mid-completion — nothing was sent. Try again in a moment.',
    clearableBody:
      'The listing has ended but still holds back your collateral withdrawal until a one-time cleanup runs. Anyone can send it — including you, right now, even while the protocol is paused. It moves no funds; it only releases the hold.',
    clearableAction: 'Free collateral withdrawal',
    confirmAction: 'Confirm — free collateral withdrawal',
    clearedNote:
      'Collateral withdrawal freed. The cleanup also started the lender’s one-day pause on relisting this loan — your action window ran from that moment.',
    workingDots: 'Freeing…',
    receipt: {
      youReceive:
        'Nothing is paid to you — this only releases the hold on taking collateral back, which then works as far as the loan’s own limits allow.',
      youLock: 'Nothing.',
      youMayOwe: 'Only network gas for this one transaction.',
      youCanLose: 'Nothing — the cleanup moves no funds and touches no balances.',
      fees: 'None.',
      whenThisEnds:
        'Immediately when the transaction confirms — the hold is released and the lender can’t relist this loan for a day.',
    },
  },

  // #3334 — the grace-period sale of ERC-20 collateral (GraceSaleCard).
  graceSale: {
    title: 'Sale of collateral before default',
    intro:
      'An order can offer part or all of this loan’s collateral for its lending asset. A buyer’s payment repays the loan: the lender and the platform fee are paid first, and the rest is held for the borrower position. Collateral the order did not sell stays with the borrower position.',
    notSold:
      'The collateral may not sell. If it has not sold when the grace period ends, the loan can be closed out as a default.',
    // What a default does with the collateral, by the route it takes
    // (`LibDefaultRoute`). The card and the order's review both show it.
    atDefault:
      'At a default, collateral with a usable price is sold only as far as the debt and charges need, and the rest stays with the borrower. Collateral that had no deep enough market when the loan opened, or whose value has fallen well below the debt, goes to the lender whole. When no usable price can be read, or no exchange can sell it, the collateral stays in the borrower’s vault for the lender’s claim, which can cover all of it.',
    off: 'This network has the sale before default switched off.',
    notAllowed: 'This loan’s terms do not allow a sale of the collateral before default.',
    readFailed: 'Could not read this loan’s sale order from the network. Nothing is shown until it can be read.',
    windowLine: tmpl('Due {{due}}. Grace period ends {{graceEnd}}. Every order ends before the grace period does.', ['due', 'graceEnd']),
    floorLine: tmpl('Least any order accepts now: {{floor}}.', ['floor']),
    // The live order.
    liveTitle: 'Order now open',
    postedByYou: 'Posted by you.',
    postedByAnyone: 'Posted by someone else, as the order anyone may post inside the grace period.',
    postedByHolder: 'Posted by the borrower position’s holder.',
    lotLine: tmpl('Collateral offered: {{lot}}.', ['lot']),
    priceNowLine: tmpl('Price for all of it now: {{price}} (from {{start}}, falling to {{min}} by the end; never below the least above).', ['price', 'start', 'min']),
    priceFloorLine: tmpl('Price for all of it now: {{price}}, the least the order accepts.', ['price']),
    leastAtEnd: 'the least the order accepts at its end',
    endsLine: tmpl('Order ends {{end}}.', ['end']),
    namedBuyerLine: tmpl('Only {{buyer}} may buy.', ['buyer']),
    anyBuyerLine: 'Any buyer may buy.',
    namedBuyerRefused: 'The named buyer cannot buy now, so this order cannot fill. Cancel it and post another.',
    // The holder's own order holds back every repayment and cure until its
    // end time, whether or not a buyer can fill it. After that, and for an
    // order by anyone, the repayment itself takes the order down.
    repayHeld:
      'Until this order’s end time, repaying this loan in full or in part, paying its interest and adding collateral are refused, unless the order is taken down first. The borrower position’s holder can take it down at any time.',
    clearedByRepay: 'A repayment, an interest payment or added collateral takes this order down.',
    shownLabel: 'Shown to buyers:',
    shownYes: 'yes, the order relay confirmed it.',
    shownNotYet: 'not yet. It has been sent to the order relay, which has not confirmed it.',
    shownFailed: tmpl('no. The last attempt to send it to the order relay failed ({{reason}}).', ['reason']),
    shownUnknown: 'unknown. There is no record of it being sent to the order relay.',
    shownRetried: 'This service sends it to the relay until the relay confirms it or the order ends.',
    relayNotServed: 'The order relay does not serve this network, so no order on it is sent there.',
    relayNotSetUp: 'This service isn’t set up to send this network’s orders to the order relay, so it sends none of them.',
    relayRetryOff: 'This service’s automatic sending of orders is switched off on this deployment. Only an order handed to it right after posting is sent.',
    relayPostureUnknown: 'Whether this service sends orders to the order relay could not be read.',
    expiredTitle: 'Order ended',
    movedLine: 'The borrower position moved after this order was posted, so no buyer can fill it. It stays recorded until it is taken down.',
    pausedTitle: 'Order posted, not fillable now',
    pausedRouteSale: 'A default would now sell the collateral, so this whole-lot order cannot fill while that holds.',
    pausedOutage: 'The network is in a sequencer outage or the recovery time after one, so this order cannot fill until that ends.',
    pausedPriceWaits: 'The network does not vouch for the price this order needs now, so it cannot fill. It can fill again once that price reads.',
    priceWaitsLine: 'Price for all of it now: not known while the price it needs cannot be read.',
    pausedLocked: 'The borrower position’s holder has a position lock on, or their account was replaced or recovered, so this order cannot fill while that holds.',
    fillUnknown: 'Some of the checks a fill must pass could not be read, so whether buyers can fill this order now is unknown.',
    expiredLine: tmpl('This order ended {{end}} and can no longer be filled. It stays recorded until it is taken down: by the holder at once, by anyone after a waiting time, or by a repayment, an interest payment or added collateral.', ['end']),
    cancelAction: 'Cancel this order',
    confirmCancel: 'Confirm — cancel the order',
    cancelReceipt: {
      youReceive: 'Nothing is paid to you. The order comes down and the collateral it offered stays in your vault under this loan.',
      youLock: 'Nothing.',
      youMayOwe: 'Only network gas for this one transaction.',
      youCanLose: 'Nothing is moved. A buyer can no longer fill this order.',
      fees: 'None.',
      whenThisEnds: 'When the transaction confirms.',
    },
    // The holder's opt-out of the order by anyone.
    optedOutLine: 'You opted this loan out of the order anyone may post inside the grace period (and of the automatic listing of NFT collateral).',
    optedInLine: 'Inside the grace period anyone may post an order for this loan’s collateral, sized as the default would take it, unless you opt out.',
    optOutAction: 'Opt out of the order by anyone',
    optInAction: 'Allow the order by anyone again',
    confirmOptOut: 'Confirm — opt out',
    confirmOptIn: 'Confirm — allow again',
    optReceipt: {
      youReceive: 'Nothing is paid to you. This changes only who may post an order for this loan.',
      youLock: 'Nothing.',
      youMayOwe: 'Only network gas for this one transaction.',
      youCanLose: 'Nothing is moved. An order already open stays open.',
      fees: 'None.',
      whenThisEnds: 'When the transaction confirms. You can change it again later.',
    },
    // The holder's own order.
    ownTitle: 'Post your own order',
    ownIntro: 'You choose how much collateral to offer, the start price and the least price for all of it, and when the order ends. The price falls evenly from start to least, and never goes below the least any order accepts at that moment.',
    ownOpensAt: tmpl('This position came to you recently. You can post your own order from {{time}}.', ['time']),
    ownLocked: 'Your account is locked, so you cannot post your own order now.',
    lotInput: 'Collateral to offer',
    startInput: 'Start price for all of it',
    minInput: 'Least price for all of it',
    endInput: 'Order ends (date and time)',
    buyerInput: 'Only this buyer may buy (optional)',
    buyerHint: 'Leave empty for any buyer.',
    pledgedHint: tmpl('Pledged now: {{amount}}.', ['amount']),
    lotInvalid: 'Enter an amount above zero and no more than the collateral pledged.',
    pricesInvalid: 'Enter a start price above zero, and a least price no higher than the start price.',
    endInvalid: 'Pick an end after now and before the grace period ends.',
    buyerInvalid: 'Enter a full wallet address other than the zero address, or leave it empty for any buyer.',
    postAction: 'Review the order',
    confirmPost: 'Confirm — post the order',
    postReceipt: {
      youReceiveAnyone: tmpl('Anyone may buy. If someone fills it before {{end}}, their payment repays the loan; what is left after the lender and the fee is held for your position. For all of it the price starts at {{start}} and falls to {{min}}, and is never below the least any order accepts at that moment.', ['end', 'start', 'min']),
      youReceiveNamed: tmpl('Only {{buyer}} may buy. If they fill it before {{end}}, their payment repays the loan; what is left after the lender and the fee is held for your position. For all of it the price starts at {{start}} and falls to {{min}}, and is never below the least any order accepts at that moment.', ['buyer', 'end', 'start', 'min']),
      youLock: tmpl('{{lot}} of your collateral, offered until the order ends or you cancel it. Repaying, paying interest and adding collateral wait until {{end}}, unless you cancel the order first.', ['lot', 'end']),
      youMayOwe: 'Only network gas for this one transaction.',
      youCanLose: 'The collateral sold, at the price a buyer pays. If nothing sells by the end of the grace period, the loan can be closed out as a default.',
      fees: 'The platform fee on interest, taken from the buyer’s payment as at a repayment.',
      whenThisEnds: tmpl('When a buyer fills it or when you cancel it. No buyer can fill it after {{end}}, and it stays recorded until you take it down.', ['end']),
    },
    // The order anyone may post.
    anyoneTitle: 'Post the order anyone may post',
    anyoneIntro: 'Inside the grace period anyone may post one order for this loan, unless its holder opted out or has an order open. Its amount and price follow the default the loan would take, as the network reads them now. Posting is unpaid.',
    anyoneNotYet: tmpl('This order can be posted from the due date ({{due}}) until the grace period ends.', ['due']),
    anyoneNotOpen: 'This order can only be posted after the due date and before the grace period ends. Nothing was sent.',
    anyoneOptedOut: 'The holder opted this loan out of the order by anyone.',
    planRoute: 'Default route read now:',
    routeSale: 'sale of the collateral',
    routeInKind: 'collateral moves to the lender as it is',
    formChanged: 'The order changed after review. Review it again before posting.',
    routeOther: tmpl('route {{n}}', ['n']),
    sizingSizedToNeed: 'sized to what the loan owes',
    sizingWholeLotFalling: 'the whole collateral, price falling from its value to the least',
    sizingWholeLotAtFloor: 'the whole collateral, at the least price (no price read)',
    planLot: tmpl('Collateral offered: {{lot}} ({{sizing}}).', ['lot', 'sizing']),
    planStart: tmpl('Start price for all of it: {{price}}.', ['price']),
    planStartFloor: 'Start price: the least the order accepts, throughout.',
    planEnd: tmpl('End price: the least the order accepts at the end. Ends {{end}}.', ['end']),
    planRefused: tmpl('The network refuses this order now: {{reason}}', ['reason']),
    planChecking: 'Reading the order the network would post…',
    anyoneAction: 'Review the order',
    confirmAnyone: 'Confirm — post the order',
    anyoneReceipt: {
      youReceive: 'Nothing. Posting the order by anyone is unpaid.',
      youLock: 'Nothing of yours. The order offers the borrower’s collateral, from the borrower’s vault.',
      youMayOwe: 'Only network gas for this one transaction.',
      youCanLose: 'Only the gas.',
      fees: 'None.',
      whenThisEnds: 'When a buyer fills it, when the loan is repaid or cured, or just before the grace period ends.',
    },
    // The same order reviewed by the borrower position's holder, whose
    // collateral it offers, and by a wallet whose holding was not read.
    anyoneReceiptHolder: {
      youReceive: 'Posting is unpaid. A buyer’s payment repays the loan, and what is left after the lender and the fee is held for your position.',
      youLock: tmpl('{{lot}} of your collateral, offered from your vault. The network sets the amount again when the order is posted.', ['lot']),
      youCanLose: 'The collateral sold, at the price a buyer pays.',
      whenThisEnds: 'When a buyer fills it, when you cancel it, when the loan is repaid or cured, or just before the grace period ends.',
    },
    anyoneReceiptUnknown: {
      youReceive: 'Posting is unpaid. A buyer’s payment repays the loan, and what is left after the lender and the fee is held for the borrower position.',
      youLock: tmpl('{{lot}} of the borrower’s collateral, offered from the borrower’s vault. The network sets the amount again when the order is posted. Whether you hold the borrower position could not be read; if you do, this is your collateral.', ['lot']),
      youCanLose: 'The gas and, if you hold the borrower position, the collateral sold, at the price a buyer pays.',
    },
    posted: 'Order posted on the network. The order above says whether buyers are shown it.',
    cancelled: 'Order cancelled.',
    optChanged: 'Setting changed.',
  },

  // #4537 C4 round 2 — a basket loan closed out in kind holds the borrower
  // side's rest when the borrower position's holder was flagged at the
  // close-out. The card names only what the chain holds; the flag's reason
  // stays in the flagged wallet's own banner.
  basketRest: {
    title: 'Basket collateral held for the borrower’s side',
    body: 'This loan was closed out with its basket collateral split in kind. The amounts below are held for the borrower’s side. Your borrower claim on this page releases them into your vault as free balance. A share whose token refuses the move stays held, and the same claim can be run again for it.',
    bodyAccount: tmpl('This loan was closed out with its basket collateral split in kind. The amounts below are held for the borrower’s side. The borrower claim on this page releases them into the vault of account {{account}} as free balance. A share whose token refuses the move stays held, and the same claim can be run again for it.', ['account']),
    keptAtClaim: 'Your claim ran, but some basket collateral stays held because its token refused the move. Your borrower position is kept, and you can claim again later for the rest.',
    unreadAfterClaim: 'Your claim ran. Whether any basket collateral is still held for the borrower’s side could not be read just now; it is read again shortly.',
    unconfirmed: 'The held basket collateral could not be read just now. Nothing was sent; it is read again shortly.',
  },

  // #4537 C4 (Codex #4824 r5) — basket collateral still recorded for the
  // lender's side because a leg's token refused the move at the lender's
  // claim; collected later with `claimBasketSlices`.
  // Payments to the lender side the lending token refused, still in their
  // payer's vault; anyone may release one with `releaseParkedHeldLeg`.
  waitingPayments: {
    title: 'Payments still waiting for the lender',
    body: 'The lending token refused each payment below when it was made on this loan, so it stays set aside in the payer’s vault. A claim does not bring it. Releasing one moves it to the lender side, where it is held for the lender position; once the loan has ended, claim to have it in your vault. While one waits, the position can’t be sold, taken over or advanced against.',
    unconfirmed: 'Whether an earlier payment on this loan still waits in its payer’s vault could not be read just now. It is read again shortly.',
    notAllFound: tmpl(
      '{{count}} more payments wait, but whose vaults hold them could not be found just now. They are looked for again shortly.',
      ['count'],
      { one: '{{count}} more payment waits, but whose vault holds it could not be found just now. It is looked for again shortly.' },
    ),
    line: tmpl('{{amount}}, set aside in the vault of {{payer}}', ['amount', 'payer']),
    action: 'Release',
    confirmAction: 'Confirm: release this payment',
    released: tmpl('Released: {{amount}} reached the lender side, as measured on arrival.', ['amount']),
    receipt: {
      youReceive: 'Nothing directly. The payment moves from the payer’s vault to the lender side of this loan and is held for the lender position, less what is owed first to an earlier seller or an open advance.',
      youLock: 'Nothing.',
      youMayOwe: 'Only network gas for this one transaction.',
      youCanLose: 'Nothing. If the token still refuses the move, the transaction is refused and the payment stays where it is.',
      fees: 'None.',
      whenThisEnds: 'When the transaction confirms.',
    },
  },

  // Said after a claim whose receipt names a part a token refused.
  claimParts: {
    keptAtClaim: 'Your claim ran, but a token refused part of it. That part stays recorded for this position, which is kept: claim again later for the rest.',
  },

  basketSlices: {
    title: 'Basket collateral still to collect',
    body: 'Your lender claim on this loan could not move every share of its basket collateral: the token of each share below refused the move. Each share stays recorded for the lender’s side, and your lender position token is kept until it is collected. Try again to move what the tokens now accept.',
    beforeClaim: 'When this loan was closed out, the shares below of its basket collateral were recorded for the lender’s side. Your lender claim on this page collects them together with everything else it pays, so no separate step is needed.',
    claimUnread: 'The shares below are recorded for the lender’s side. Whether your lender claim has already run could not be read just now, so no separate step is offered; it is read again shortly.',
    claimOutcomeTitle: 'Basket collateral from your claim',
    arrivedShort: tmpl(
        '{{arrived}} of {{recorded}} {{symbol}} arrived. The token kept back {{short}} {{symbol}} on the move, and that part is no longer recorded for the lender’s side.',
        ['arrived', 'recorded', 'symbol', 'short'],
      ),
    unconfirmed: 'Whether any basket collateral is still recorded for the lender’s side could not be read just now. Nothing was sent; it is read again shortly.',
    legsUnread: 'Basket collateral is still recorded for the lender’s side, but the amount of each share could not be read just now.',
    action: 'Try again to collect',
    confirmAction: 'Confirm — collect basket collateral',
    handedOverIntro: 'Moved into your vault, as measured on arrival:',
    handedOverIntroAccount: tmpl('Moved into the vault of account {{account}}, as measured on arrival:', ['account']),
    keptIntro: 'Refused by its token, and still recorded for the lender’s side:',
    allCollected: 'Every share this transaction tried has moved. None of them is still recorded for the lender’s side.',
    keptAtClaim: 'Some basket collateral could not be moved because its token refused it. It stays recorded for the lender’s side; collect it from the card on this page.',
    receipt: {
      youReceive: 'Each share whose token now accepts the move, into your vault as free balance, as measured on arrival. A share still refused stays recorded for a later try.',
      accountReceives: tmpl('Each share whose token now accepts the move, into the vault of account {{account}} as free balance, as measured on arrival. A share still refused stays recorded for a later try.', ['account']),
      youLock: 'Nothing.',
      youMayOwe: 'Only network gas for this one transaction.',
      youCanLose: 'If a token charges for the move, less than the recorded share arrives, and the missing part is not recorded for a later try. If every share is still refused, the transaction is refused and nothing moves.',
      fees: 'None.',
      whenThisEnds: 'When the transaction confirms.',
    },
  },

  loanSale: {
    // Review-receipt / hint lines (extracted from LoanSaleFlow.tsx +
    // LoanSalePendingCard.tsx inline templates).
    // #2674 — net settlement (#1659): the settlement is deducted from the
    // buyer's payment, so nothing is drawn from the seller's wallet and the
    // listing sets no approval.
    receiptYouMayOwe: tmpl(
      'Nothing from your wallet. When a buyer accepts, the settlement is taken out of their payment before the rest reaches you: the rate difference for the remaining term, when your rate is above the loan’s own. Right now that would be ~{{amount}} {{sym}}.',
      ['amount', 'sym'],
    ),
    consentLabel: 'I understand that moving my lender position NFT cancels this listing, and the settlement taken out of the buyer’s payment, and agree to them.',
    receiptCanLose: 'Nothing in your wallet is at stake. A buyer’s attempt is refused, and nothing moves, if the settlement would be larger than their payment or a sale would break the figures the listing records; the listing then sits unfillable until you cancel it.',
    receiptFees: 'No fee is taken at the sale. When your claim on the interest you earned is paid, the protocol’s usual cut of interest comes out of it.',
    receiptEnds: 'When a buyer accepts (everything settles in their transaction), when you cancel the listing, when it expires — at the end of your chosen window, or at the loan’s due date, whichever comes first — or when your lender position NFT moves. An expired listing, or one whose NFT has moved, can’t be bought any more; cancel it, or a cleanup transaction anyone can send closes it out.',
    title: 'List this position for sale',
    blurb:
      'Set the yearly rate a buyer would earn for the loan’s remaining time and list your position publicly. When a buyer accepts, you’re paid in that same transaction: the buyer’s payment, less the settlement. The interest you earned stays yours as a claim on the loan. (If a matching offer above already pays enough, the instant exit is simpler — listing is for naming your own price and waiting.)',
    rateLabel: 'Yearly rate the buyer earns',
    windowLabel: 'Listing window',
    windowOption: tmpl('{{days}} days', ['days']),
    windowNote:
      'Every listing expires on its own: at the end of your chosen window, or at the loan’s due date, whichever comes first. Once a listing ends without a sale — you cancel, or it expires and is cleaned up — this loan can’t be listed again for a day: a breathing space for the borrower, whose early-close and collateral-withdrawal options are held while a listing stands. (Partial repayments are never held. If the borrower repays part of the loan while your listing is live, a sale would pay you less than the minimum below, so buyers’ attempts are refused; cancel and list again at the new terms.)',
    // #1810 — the seller's guaranteed minimum, quoted from the chain for the
    // rate and window on the form. It is the figure the listing records and
    // is bound to, so the copy states it as a guarantee, names what it is net
    // of, and says why it can sit a little below today's figure. The
    // settlement is deducted from the buyer's payment (net settlement, #1659),
    // not pulled from the seller's wallet.
    floorQuote: tmpl(
      'If a buyer takes this listing at any time before it ends, you come out with at least {{amount}} {{sym}}: what the buyer pays, less the settlement (the rate top-up owed to the buyer, when your rate is above the loan’s own), which is taken out of that payment before it reaches you. It allows for the time your listing takes to confirm, so it can sit slightly below today’s figure.',
      ['amount', 'sym'],
    ),
    // #1810 — money already set aside for the lender transfers with the
    // position. Shown only when there is some.
    heldQuote: tmpl(
      '{{amount}} {{sym}} already set aside for the lender on this loan goes to the buyer with the position, apart from any interest you earned that is waiting in it, which is paid into your vault.',
      ['amount', 'sym'],
    ),
    floorLoading: 'Reading the minimum this listing would guarantee you…',
    floorUnavailable:
      'The minimum this listing would guarantee you couldn’t be read right now, so the position can’t be listed until it can. Try again shortly.',
    receiptFloor: tmpl(
      'At least {{amount}} {{sym}} once the settlement is taken, if a buyer takes it at any time before the listing ends. The listing records this minimum, and is refused rather than made if it would record less.',
      ['amount', 'sym'],
    ),
    action: 'Review listing',
    confirm: 'Confirm — list my position',
    // Spec rule (WebsiteReadme "borrower preclose flow" analog): the
    // NFT lock must be disclosed BEFORE confirmation.
    sweetenNote:
      'A rate above the loan’s own rate attracts buyers faster, but the difference for the remaining term is deducted from what the buyer pays you.',
    lockWarning:
      'Moving your lender position NFT cancels your open listing: once it has moved, the sale can no longer complete and the listing can only be cancelled. Your claim rights are unaffected.',
    receiptLock:
      'Nothing is locked. While the listing stands, moving your lender position NFT means the sale can no longer complete. Nothing else.',
    pending: tmpl(
      `Sale listing #{{offerId}} is live. Keep your lender NFT where it is: moving it cancels your open listing. When a buyer accepts, you’re paid in the same transaction: the buyer’s payment, less the settlement.`,
      ['offerId'],
    ),
    pendingNoId:
      'This position is listed for sale (listed from another device, so cancelling here isn’t available — cancel where it was listed). Moving your lender NFT cancels your open listing.',
    expiredUnsold: tmpl(
      'This listing ended on {{date}} without a buyer, so no one can buy it now. It still holds this loan until it is cleared: cancel it here, or anyone can send the cleanup transaction.',
      ['date'],
    ),
    expiredUnsoldNoCancel: tmpl(
      'This listing ended on {{date}} without a buyer, so no one can buy it now. It still holds this loan until it is cleared, which anyone can do by sending the cleanup transaction.',
      ['date'],
    ),
    done:
      'Position listed. When a buyer accepts, the sale settles in their transaction and you’re paid their payment less the settlement — there’s nothing to keep in place meanwhile. You can cancel the listing below.',
    // #1848 — what the listing's own record says about whether a buyer can
    // still take it. Shown only when that record was read.
    openUntil: tmpl('Open to buyers until {{date}}.', ['date']),
    // When this card has no cancel control (the listing's id or the
    // holder check could not be confirmed here), the copy names none.
    acceptedCompleting:
      'A buyer has taken this listing and the sale hasn’t finished settling yet.',
    // #2673 r3 — the last check failed, so the card states nothing drawn
    // from the listing's record and says why.
    staleRecord:
      'This is the listing as of the last successful check. The latest check failed, so the app can’t say right now whether a buyer has taken it, whether it has expired, or whether the loan has settled. It will check again shortly.',
    // #1810 — why a live listing can stop filling. The app cannot read the
    // figures a listing recorded yet (no view exposes them), so this says so
    // rather than implying it checked (the view is #2672).
    boundsNote:
      'When a listing is made, it records the least you can come out with and how much is already set aside for the lender. If the loan changes before a buyer takes it so that a sale would break either figure — for example, the borrower repays part of the loan — buyers’ attempts are refused, and you can cancel and list again at the new terms. The app can’t read the figures recorded for this listing yet, so it can’t tell you whether that has happened. (Listings made before this protection existed recorded no figures and sell as before.)',
    // #3205 — the lender position moved since the listing was posted.
    movedEnded:
      'This listing can no longer complete: the lender position NFT moved (to another wallet, or away and back) after it was posted, and a sale completes only while the position has not moved since its listing. No buyer can take it. Anyone can cancel it to close it out; anything it holds then goes to the vault of whoever holds the offer’s position token, or is held for that holder to collect if it cannot be paid there at that moment.',
    movedEndedNoId:
      'This listing can no longer complete: the lender position NFT moved (to another wallet, or away and back) after it was posted. No buyer can take it. Anyone can cancel it to close it out, but the app couldn’t identify the listing’s offer, so it can’t offer the cancel here.',
    movedUnknown:
      'The app can’t tell whether your lender position NFT has moved since this listing was posted. If it has, the listing can no longer complete and only a cancel closes it out.',
    cancel: 'Cancel listing',
    cancelled:
      'Listing cancelled — the loan continues unchanged. (Listings made with an earlier version of the app also set a token approval. If one is still in place, you can remove it from your wallet’s token-approvals view.)',
    cancelSoon:
      'Cancellation opens a few minutes after listing — try again shortly.',
    loanSettledWhileListed:
      'This loan has settled, so the sale listing can never complete — cancel it to close it out.',
    ended:
      'Your sale listing is no longer active. If a buyer accepted it, your payout (their payment, less the settlement) is already in your vault, and the interest you earned is your claim on the loan, shown in Claims.',
    // Issue #951 — the on-chain listing entry point is broken; the
    // form is feature-gated off until the contract fix lands.
    listingUnavailable:
      'Listing your position at your own price isn’t available yet — the on-chain step it needs is being fixed. The instant exit above works: it sells into a matching open offer right away.',
  },

  positions: {
    // Row sub-lines (extracted from LoanRow.tsx).
    rowRental: tmpl('Rental #{{id}} · fees prepaid', ['id']),
    rowLoan: tmpl('Loan #{{id}} · {{rate}} yearly interest', ['id', 'rate']),
    details: {
      // Interpolated receipt / summary lines (extracted from
      // PositionDetails.tsx inline templates).
      collateralBackAfterRepay: tmpl(
        '{{collateral}} collateral back — claimable right after repayment settles.',
        ['collateral'],
      ),
      collateralBackAfterClose: tmpl(
        '{{collateral}} collateral back — claimable right after closing.',
        ['collateral'],
      ),
      collateralBackPlain: tmpl('{{collateral}} collateral back.', ['collateral']),
      owedPrincipalPlusInterest: tmpl(
        "{{principal}} + this loan's interest. For full-term loans (the protocol default) the whole term's interest applies even when repaying early; day-by-day loans charge only what has built up. The exact amount is read live when you confirm; the approval carries small headroom that is never spent.",
        ['principal'],
      ),
      youRent: tmpl('You rent {{nft}}', ['nft']),
      // #2453 — the headline names the amount the loan was INITIATED with,
      // never the live outstanding principal, and describes the POSITION
      // rather than crediting the reader with it: whoever holds a position
      // now may have bought it, and a buyer never lent or borrowed anything
      // (the same rule as the claim lines, Alpha02ConnectedApp.md). When the
      // row does not carry the initiated amount, it says so.
      positionBorrowed: tmpl('Your borrowing position · {{principal}} borrowed when this loan started', [
        'principal',
      ]),
      positionLent: tmpl('Your lending position · {{principal}} lent when this loan started', ['principal']),
      positionBorrowedAmountUnknown:
        'Your borrowing position · the amount borrowed when this loan started isn’t available right now',
      positionLentAmountUnknown:
        'Your lending position · the amount lent when this loan started isn’t available right now',
      loanBetweenAmountUnknown: 'A loan between two other wallets — the amount lent isn’t available right now',
      paidNow: tmpl('~{{amount}} {{symbol}}, paid now.', ['amount', 'symbol']),
      exactAmountNote:
        'The exact amount is read live when you confirm; the approval carries small headroom that is never spent.',
      toppingUp: tmpl(
        'Topping up your {{symbol}} collateral makes the loan safer and moves liquidation further away.',
        ['symbol'],
      ),
      principalPlusInterest: tmpl('{{principal}} plus the earned interest.', ['principal']),
      // #2453 — the lender receipt of an internally matched loan when the
      // exact payout is not in hand: no figure, since matching pays the
      // recorded proceeds rather than principal plus interest.
      receiveInternalMatchProceeds: 'The proceeds internal matching recorded for this loan’s lender.',
      loanAssetFallback: 'the loan asset',
      recoveredSummary: tmpl(
        'What this loan recovered: sale proceeds in {{asset}}, or the {{collateral}} collateral itself, depending on how the default settled.',
        ['asset', 'collateral'],
      ),
      basketBackClosed: 'What is recorded for this side of the basket collateral.',
      basketRecovered: tmpl(
        'What this loan recovered: sale proceeds in {{asset}}, or shares of the basket collateral itself, depending on how the default settled.',
        ['asset'],
      ),
      nftRentedOut: tmpl('Your {{nft}} is rented out', ['nft']),
      nftRentalBetween: tmpl('A rental of {{nft}} between two other wallets', ['nft']),
      loanBetween: tmpl('A loan of {{principal}} between two other wallets', ['principal']),
      nftStaysVault: tmpl('{{nft}} stays in the owner’s vault{{collateralSuffix}}', [
        'nft',
        'collateralSuffix',
      ]),
      vaultCollateralSuffix: tmpl(', plus {{collateral}} collateral', ['collateral']),
      // Fallback name for the collateral asset when its symbol is unknown,
      // used in the "what happens if nothing is repaid" default-payout line.
      lockedSymbolFallback: 'locked',
      // Loan/rental detail receipt lines (extracted from
      // PositionDetails.tsx inline template literals — previously
      // hardcoded English in every locale).
      lockedCollateralBorrower: tmpl('{{collateral}} collateral (borrower’s)', ['collateral']),
      owedPrincipalUpToInterest: tmpl('{{principal}} + up to ~{{interest}} interest', [
        'principal',
        'interest',
      ]),
      termsRental: tmpl('{{duration}} · ends {{date}}', ['duration', 'date']),
      termsLoan: tmpl('{{rate}} yearly · {{duration}} · due {{date}}', [
        'rate',
        'duration',
        'date',
      ]),
      // #2808 — the {{date}} of `termsLoan` when it cannot be stated: a
      // pause in force is still moving it, or the page has no source that
      // establishes it. The original date is never shown in its place.
      dueDatePaused: 'later than planned (the protocol is paused, so the date is still moving)',
      dueDateUnknown: 'date unknown right now',
      // #2808 — shown when a pause moved this loan's due date (owner
      // decision D2): the protocol's paused time since the loan started is
      // added to its due date and grace period.
      dueMovedByPause: tmpl(
        'Originally due {{date}}. Moved {{credit}} later because the protocol was paused for that long while this loan was open.',
        ['date', 'credit'],
      ),
      confirmAction: tmpl('Confirm — {{action}}', ['action']),
      addCollateralReceipt: tmpl(
        '{{amount}} {{symbol}} more collateral, returned with the rest when the loan closes properly.',
        ['amount', 'symbol'],
      ),
      partialOwe: tmpl(
        '{{amount}} {{symbol}} now, plus the interest built up so far (pulled together in this payment). The due date doesn’t move.',
        ['amount', 'symbol'],
      ),
      loadingLoan: 'Loading the loan…',
      notFound: 'We couldn’t find this loan right now. It may be new (still indexing) or the link may be old.',
      titleLoan: 'Loan',
      titleRental: 'Rental',
      noCollateral: 'No collateral',
      collateralUnread: 'This loan’s collateral could not be read just now, so it is not named here.',
      // #2454 / #2461 r3 — the "Locked" row of a CLOSED loan. It names no
      // amount as held: once a loan closes, the loan record's collateral
      // figure is not custody (a claim withdraws it without clearing it).
      collateralSettledClosed: 'This loan has closed — its collateral is settled through the claims, not locked for the loan.',
      collateralSettledInternalMatch:
        'Internal matching paid the borrower’s collateral to the lender of the loan it was matched against. Any surplus goes back to the borrower through their claim.',
      owedRentalPrepaid: 'Nothing to repay — rental fees were prepaid (late fees only if closed past the due date).',
      healthChecking: 'Checking this loan’s health…',
      healthReadFailed: 'We couldn’t read this loan’s health right now — retrying. Liquidation protection still applies on-chain.',
      whatIfNothingRentalRenter: 'Your use rights end at the due date and the prepaid buffer goes to the owner — close on time to get it back.',
      whatIfNothingRentalOwner: 'The renter’s rights reset after the due date and grace period; your fees stay claimable here.',
      whatIfNothingRentalViewer: 'The renter’s use rights end at the due date; the owner’s fees and buffer settle per the rental terms.',
      roleUnverified: 'We couldn’t verify who currently holds this position, so actions are hidden for now. Please try again in a moment.',
      // #5123 — the wallet acts for an account it manages.
      acting: {
        banner: tmpl(
          'You manage account {{account}}, which holds this position. Here you can repay the loan, add collateral and collect what it pays. You pay from the wallet you are connected with. What the position pays goes to that account’s vault, not to this wallet. Selling, refinancing and closing early are not offered for an account you manage.',
          ['account'],
        ),
        signing: tmpl(
          'You are signing for account {{account}}. Anything you pay leaves the wallet you are connected with. What this position pays goes to that account’s vault, not to this wallet.',
          ['account'],
        ),
        claimPays: tmpl(
          'A claim pays the vault of account {{account}}, as free balance. You manage that account, so you can withdraw it from its vault on the vault protection page.',
          ['account'],
        ),
        receives: tmpl('The account will receive: {{payout}}', ['payout']),
        recorded: tmpl('Recorded for the account: {{payout}}', ['payout']),
      },
      connectToAct: 'Connect the wallet that holds this loan’s position to act on it.',
      confirmingRole: 'Confirming your role…',
      backToPositions: '← Back to my positions',
      labels: {
        locked: 'Locked',
        owed: 'Owed',
        terms: 'Terms',
        // #2808 — the row that says a pause moved the due date.
        dueMoved: 'Due date moved',
        health: 'Health',
        // #2531 — the collateral price at which the health factor reaches 1.00.
        liquidationPrice: 'Liquidation price',
        whatNext: 'What happens next',
        ifNothing: 'If nothing happens',
      },
      done: {
        rentalClosed: 'Rental closed. Any refundable buffer is ready — claim it from the Claim Center.',
        repaid: 'Repayment confirmed. Your collateral is ready — claim it below or from the Claim Center.',
        collateralAdded: 'Collateral added — the loan is safer now.',
        collateralAddedHealthUnknown:
          'Collateral added. This loan’s health factor and loan-to-value aren’t known right now, because the protocol has no usable price for its assets.',
        collateralWithdrawn: 'Collateral taken back — it’s in your vault now as free balance.',
        partialRepaid: 'Partial repayment confirmed — you now owe less.',
      },
      // UX3-004 — the claim's exact payout, stated above the claim button.
      youWillReceive: tmpl('You will receive: {{payout}}', ['payout']),
      // #2373 r3 — a payout the claim itself can still change.
      recordedForYou: tmpl('Recorded for you: {{payout}}', ['payout']),
      // #2373 r1 — the payout is stated as unknown rather than omitted.
      youWillReceiveChecking: 'You will receive: checking the exact amount…',
      nothingWaiting:
        'Nothing is waiting to be claimed on this side right now — it may already have been collected.',
      payoutUnconfirmed:
        'We couldn’t confirm the exact amount right now. Claiming still pays whatever this loan owes you on-chain.',
      actions: {
        closeRental: 'Close this rental',
        repay: 'Repay this loan',
        claimBuffer: 'Claim my buffer back',
        claimCollateral: 'Claim my collateral',
        claimResidual: 'Claim what’s left (if anything)',
        claimFeesNft: 'Claim fees & reclaim NFT',
        claimFunds: 'Claim my funds',
        claimRecovered: 'Claim what this loan recovered',
      },
      receipt: {
        nothing: 'Nothing.',
        nothingNew: 'Nothing new.',
        feesNone: 'None.',
        bufferBack: 'Any refundable buffer back — claimable right after closing.',
        bufferBackShort: 'Your refundable buffer back.',
        noCollateralBack: 'Nothing extra back — this loan has no collateral to release.',
        oweRentalPrepaid: 'Nothing more — fees were prepaid (late fees only if past the due date).',
        loseNothingBeyondOwed: 'Nothing beyond what you owe.',
        loseNothingBeyondPay: 'Nothing beyond what you pay.',
        feesRepay: 'No extra Vaipakam fee to repay — the protocol’s cut comes out of the lender’s interest.',
        feesPreclose: 'No extra Vaipakam fee to close early — the protocol’s cut comes out of the lender’s interest.',
        feesYield: 'The interest fee (the platform’s share of the interest a lender receives) comes out of the interest before payout.',
        feesRental: 'The protocol’s cut comes out of the rental fees before payout.',
        endsRepay: 'Immediately — the loan settles and your side is released.',
        endsPreclose: 'Immediately — the loan settles today and your collateral is released.',
        endsClaim: 'The claim pays out immediately and this position closes for you.',
        owedNoCollateral: 'Whatever this side is still owed (this loan had no collateral, so there may be nothing).',
        internalResidual: 'Any residual the internal match left for you (may be zero).',
        liquidationResidual: 'Anything left after liquidation (may be zero).',
        rentalFeesAndNft: 'Your earned rental fees, plus your NFT back.',
        recoveredNoCollateral: 'Whatever this loan recovered (it had no collateral, so there may be nothing).',
      },
      addCollateral: {
        title: 'Add collateral',
        amountAria: 'Collateral amount to add',
        button: 'Add',
        confirm: 'Confirm — add collateral',
        receiveFallbackCure: 'A chance to bring the loan back to health — ONLY if this top-up restores the required health level (see the warning above).',
        receiveSafer: 'Nothing now — a safer loan (liquidation moves further away).',
        receiveMoreCollateral: 'Nothing now — the loan holds more collateral.',
        oweNothingMore: 'Nothing more — this doesn’t change what you owe.',
        loseFallback: 'The added amount joins the collateral at stake — if the top-up doesn’t fully cure, the lender can still claim it all.',
        loseNormal: 'The added amount joins the existing collateral — it’s at stake the same way if the loan defaults.',
        endsImmediately: 'The top-up applies immediately.',
        healthUnknown:
          'This loan’s health factor and loan-to-value aren’t known right now, because the protocol has no usable price for its assets. The collateral is added all the same.',
        fallbackWarn: 'This loan is in a failed-liquidation state. Adding collateral only brings it back to Active if the top-up restores the required health level — otherwise the lender can still claim, and the added collateral is at stake too. While the protocol has no usable price for its assets, a top-up is added but can’t bring the loan back. Repaying in full always cures. If unsure, repay instead.',
      },
      // #3721 — a position token you hold that carries a transfer approval.
      approval: {
        title: 'Approved for transfer',
        lenderApproved: 'Your lender position token is approved for transfer to this address:',
        borrowerApproved: 'Your borrower position token is approved for transfer to this address:',
        whatItCanDo:
          'That address can move the position at once, with the collateral or the repayments it carries.',
        whenItEnds:
          'The approval ends when you remove it, when the token moves, or when you lock your position NFTs.',
        remove: 'Remove approval',
        removing: 'Removing the approval…',
        lenderUnread: 'Whether your lender position token carries a transfer approval could not be read just now.',
        borrowerUnread: 'Whether your borrower position token carries a transfer approval could not be read just now.',
      },
      // UX3-009 — take back collateral the loan no longer needs.
      withdrawCollateral: {
        title: 'Take back extra collateral',
        blurb: tmpl(
          'If your {{symbol}} collateral is worth more than this loan needs, you can take the extra back into your vault as free balance. The loan stays open, but it becomes riskier: with less collateral, a price drop brings liquidation closer.',
          ['symbol'],
        ),
        available: tmpl('You can take back up to {{amount}} right now.', ['amount']),
        availableNote: 'This limit moves with prices. An amount right at the limit can be refused if prices change before your transaction goes through, so leave some room.',
        checking: 'Checking how much you can take back…',
        unconfirmed: 'We couldn’t check how much you can take back right now. Try again in a moment.',
        noneNeeded: 'Right now the loan needs all of its collateral, so there is nothing extra to take back. This can change if the collateral’s price rises or you repay part of the loan.',
        noneUnpriced: 'There is no reliable price for this collateral right now, so none of it can be taken back. Taking collateral back only works while the collateral can be priced.',
        noneRefused: tmpl('Nothing can be taken back right now. {{why}}', ['why']),
        // #2389 r8 — the token's details failed: the card stays, saying so.
        metaUnavailable:
          'We couldn’t read this collateral token’s details (its symbol and decimal places), so amounts can’t be shown or taken back right now. Please try again in a moment.',
        // #2389 r7 — zero while the loan's live status is unconfirmed.
        noneStatusUnconfirmed:
          'Nothing can be taken back right now, and we couldn’t confirm this loan’s current status — it may have closed. Please check again in a moment.',
        noneUnknown: 'Nothing can be taken back right now. Either the loan needs all of its collateral or the collateral can’t be priced at the moment — we couldn’t tell which.',
        saleListed: 'Taking collateral back is on hold while the lender’s sale listing for this loan is in place — a buyer takes the loan on as it stands. The note about the listing on this page says when the hold ends.',
        amountAria: 'Collateral amount to take back',
        max: 'Max',
        button: 'Take back',
        overMax: tmpl('That is more than you can take back right now (up to {{amount}}).', ['amount']),
        confirm: 'Confirm — take back collateral',
        receive: tmpl('{{amount}} back in your vault as free balance.', ['amount']),
        lockNothing: 'Nothing new.',
        oweNothingMore: 'Nothing more — what you owe doesn’t change.',
        lose: 'The loan has less collateral behind it, so a price drop reaches liquidation sooner. If the loan defaults, the collateral that is left is at stake.',
        ends: 'This happens immediately. The rest of your collateral stays locked until the loan closes.',
        vpfiNote: 'This collateral is VPFI. Taking it out of your vault lowers the VPFI balance your fee-discount tier is measured on, so your discount may drop.',
        // #2389 r1 — the VPFI check failed: unknown is not "not VPFI".
        vpfiUnknownNote: 'We couldn’t check whether this collateral is VPFI. If it is, taking it out of your vault lowers the VPFI balance your fee-discount tier is measured on, so your discount may drop.',
        swapOrderPending: 'A swap-to-repay order is waiting on this loan, and it was sized against your collateral as it stands. Collateral can’t be taken back until that order fills or is cancelled. Once its deadline has passed without a fill, it no longer stands in the way. This app can’t cancel it for you; use the tool you placed it with.',
        // #2389 r1 — the order check itself failed: say so rather than
        // treating an unread answer as "no order".
        // #2389 r3 — the deployment's pause switch: the withdrawal is
        // refused while it is on, so the card says so instead of a form.
        paused:
          'Taking back collateral is paused on this deployment right now. Your collateral stays safely locked in the loan; try again once it is unpaused.',
        pauseUnchecked:
          'We couldn’t check whether this deployment is paused, so nothing was sent. Please try again in a moment.',
        // #2389 r5 — the pending-refinance interlock.
        refinancePending:
          'A refinance request is open on this loan, and it was made for the collateral as it stands now. Taking collateral back would make every lender’s acceptance fail. Cancel the request first, or wait until it is taken or expires.',
        // #2391 — the live on-chain check for a refinance request did not
        // answer before the wallet would open.
        refinanceUnchecked:
          'We couldn’t check whether a refinance request is open on this loan, so nothing was sent. Please try again in a moment.',
        // #2389 r4 — facts the card could not read ahead of time; each
        // is re-checked before the wallet opens.
        pauseUnknownNote:
          'We couldn’t check whether taking back collateral is paused on this deployment. It is checked again before your wallet opens.',
        saleUnknownNote:
          'We couldn’t check ahead of time whether a sale listing of the lender’s position is linked to this loan. It is checked again before your wallet opens, and a linked listing blocks the withdrawal.',
        // #2389 r3 — a pre-check failed in a way with no plain-words
        // reason of its own. The wallet never opened.
        checkFailed:
          'We couldn’t finish the checks before opening your wallet, so nothing was sent. Please try again in a moment.',
        // #2389 r2 — the sale-listing check itself failed.
        saleUnchecked:
          'We couldn’t check whether a sale listing of the lender’s position is linked to this loan, so nothing was sent. Please try again in a moment.',
        swapOrderUnchecked:
          'We couldn’t check whether a swap-to-repay order is open on this loan, so nothing was sent. Please try again in a moment.',
      },
      partial: {
        title: 'Repay part of the loan',
        blurb: 'This loan allows partial repayment. Payments go to interest first, then reduce the amount you owe — the due date never moves.',
        amountAria: 'Amount to repay now',
        button: 'Repay part',
        confirm: 'Confirm — repay part',
        closedAfterGrace:
          'The grace period has ended, so this loan now takes only the whole debt, not a part of it.',
        receiveSmallerDebt: 'Nothing now — a smaller debt.',
        loseNothingBeyondPayment: 'Nothing beyond the payment.',
        feesAccrued: 'The protocol’s cut of the interest built up settles inside the payment.',
        endsPrincipalDrops: 'Your remaining loan amount drops immediately; interest keeps building up on the smaller amount.',
      },
      phase: {
        approving: 'Approving in your wallet…',
        submitting: 'Submitting…',
        waiting: 'Waiting for wallet…',
      },
    },
    loading: 'Loading your positions…',
    openOffers: 'Open offers',
    getStarted: 'Get started',
    offerRow: {
      youNft: tmpl('Your NFT {{addr}} #{{id}}', ['addr', 'id']),
      waitingAccept: tmpl('Offer #{{id}} · waiting for the other side to accept', ['id']),
      yourLendingOffer: 'Your lending offer',
      yourBorrowRequest: 'Your borrow request',
      yourNftListing: 'Your NFT listing',
      held: 'Managed by the holder of its position',
      holderUnread: 'Who may change it could not be read',
      cancel: 'Cancel offer',
      keep: 'Keep the offer',
      confirmCancel: 'Confirm — cancel & unlock my assets',
      cancelling: 'Cancelling…',
      receiptNothing: 'Nothing.',
      receiptUnlocked: tmpl(
        '{{locked}} back — unlocked from this offer immediately.',
        ['locked'],
      ),
      receiptLose: 'Nothing — cancelling an open offer has no penalty.',
      receiptFees: 'None (network gas only).',
      receiptEnds: 'Immediately — the offer leaves the book and can’t be accepted anymore. Post a new offer any time.',
    },
    // #5123 — accounts this wallet manages.
    managed: {
      title: tmpl('Account you manage: {{account}}', ['account']),
      body: tmpl(
        'These loans and offers belong to account {{account}}. You can repay its loans from this wallet, collect what they pay and cancel its offers. What they pay or unlock stays in that account’s vault.',
        ['account'],
      ),
      none: 'This account has no loans or open offers.',
      unread: 'We couldn’t read this account’s loans and offers right now. A loan may still fall due, so please try again in a moment.',
    },
    title: 'My positions',
    lede: 'Your loans and rentals, with the one action each needs right now.',
    emptyTitle: 'No active positions yet',
    emptyBody: 'Borrow or lend to get started.',
    unavailable:
      'We couldn’t load your positions right now. Your funds are unaffected — please try again in a moment.',
    sourcesDegraded:
      'One of this page\u2019s data sources is temporarily unavailable. Your current positions are shown from the remaining source and recently changed items may take a moment to appear.',
    // #2453 — a position row's title: the position, and what the loan
    // started with — never "You lent", which a holder who bought the
    // position never did.
    rowBorrowed: tmpl('Borrowing position · {{amount}} borrowed at the start', ['amount']),
    rowLent: tmpl('Lending position · {{amount}} lent at the start', ['amount']),
    rowBorrowedAmountUnknown: 'Borrowing position · the amount borrowed at the start isn’t available',
    rowLentAmountUnknown: 'Lending position · the amount lent at the start isn’t available',
    // #2453 — a history row's amount, when it is not carried.
    amountUnknown: 'Amount not available',
    // UX-030 — "grace period" glossed inline, with the concrete window
    // length when the live read has it.
    whatIfNothingBorrower: tmpl(
      `If you do nothing and the loan passes its due date and the {{grace}}grace period (a short extra window to repay before the lender can take the collateral), the lender can receive your {{collateral}} collateral.`,
      ['collateral', 'grace'],
    ),
    whatIfNothingLender: tmpl(
      `If the borrower does not repay by the due date plus the {{grace}}grace period (a short extra repayment window), you can claim their collateral.`,
      ['grace'],
    ),
    // #1166 live-review follow-up — a wallet holding neither position
    // must not be addressed as a party ("you can claim…").
    whatIfNothingViewer: tmpl(
      `If the borrower does not repay by the due date plus the {{grace}}grace period (a short extra repayment window), the lender can claim the collateral.`,
      ['grace'],
    ),
    // UX-024 — the list groups by what needs the user, and rows with a
    // pending claim say so instead of a bare status badge.
    groupAttention: 'Needs your attention',
    groupActive: 'Active loans',
    groupEnded: 'Ended loans',
    // UX3-004 — what a waiting claim pays, on the Positions row.
    readyToClaim: tmpl('Ready to claim: {{payout}}', ['payout']),
    // UX-050 — surface the full history for Basic users, who don't see
    // Activity in the nav.
    seeActivity: 'See your full activity history →',
    // UX-004 — past-due escalation banner with the live countdown.
    graceCountdownBorrower: tmpl(
      `This loan is past due. Repay within about {{remaining}} — after that the lender can take the collateral.`,
      ['remaining'],
    ),
    graceCountdownLender: tmpl(
      `This loan is past due. If the borrower does not repay within about {{remaining}}, you can claim their collateral.`,
      ['remaining'],
    ),
    graceCountdownViewer: tmpl(
      `This loan is past due. If it isn’t repaid within about {{remaining}}, the lender can claim the collateral.`,
      ['remaining'],
    ),
    // #3640 — past the grace period of a loan that waits for a price: the
    // contract still takes a repayment, and the first block with a price ends
    // that, so neither text names a time.
    graceWaitsBorrower:
      'The grace period has ended, but one of this loan’s assets has no price right now, so nobody can close the loan out. You can still repay in part or in full. That can end in any block, so repay as soon as you can.',
    graceWaitsOther:
      'The grace period has ended, but one of this loan’s assets has no price right now, so it can’t be closed out yet. The borrower can still repay in part or in full; that can end in any block.',
    // Past the grace period with nothing in the way of a default: the whole
    // debt is taken until one lands.
    graceFullOnlyBorrower:
      'The grace period has ended, and the loan can now be marked defaulted at any moment. Until that happens you can still repay it in full and get your collateral back. It no longer takes a part of the debt.',
    graceOverViewer:
      'The grace period has ended — the loan can now be marked defaulted, and the collateral goes to the lender.',
    // Codex #1166 r3 — a failed grace-window read must not silence the
    // warning at the exact moment collateral is at risk: fall back to
    // an unknown-deadline alert instead of hiding the banner.
    graceUnknownBorrower:
      'This loan is past due and the grace window may be running out — we couldn’t read the exact deadline right now. Repay as soon as possible, before the lender can take the collateral.',
    graceUnknownLender:
      'This loan is past due — we couldn’t read the exact grace deadline right now. Once the grace window ends and the default is recorded, the collateral claim appears here.',
    graceUnknownViewer:
      'This loan is past due. Once its grace window ends, the lender can claim the collateral.',
    // Only where the contract says it takes no repayment any more (or, on a
    // Diamond without that read, ends it with the grace period).
    graceOverBorrower:
      'The grace period has ended — the protocol no longer accepts repayment, and the lender can take the collateral at any moment. Once they claim it, the outcome will show here.',
    // #2484 — promises no automatic close, and says why: the keeper's
    // grace-default pass is armed per deployment by a flag the app
    // cannot read, and even when armed it leaves some loans open (no
    // working venue, an accepted sale, collateral moved after quoting).
    // Nor does it promise self-service: the forced-close card (#2474)
    // renders blocked states with no submit action, so the banner
    // defers to the card for whether the lender can act now. The card
    // hides only while an accepted sale awaits completion, hence "when
    // it appears". The call is permissionless, so anyone may go first.
    // The last sentence avoids "closed, then claim": on the fallback
    // route the claim comes first and ENDS the loan (see
    // forcedClose.claimNoteSale), so it says only that the page shows
    // what can be claimed and when.
    graceOverLender:
      'The grace period has ended — this loan can now be closed out as a default. Automatic close-out may be switched off on this deployment, and the app can’t tell whether it is, so don’t wait for it. The overdue-loan card on this page, when it appears, says whether you can close the loan out yourself right now, and what stands in the way if not. Anyone may close it out first. After a close-out runs, this page shows what you can claim and when.',
    // #3538 — a forced sale whose routes all failed is undone and recorded;
    // settlement in kind opens only once an earlier failure is old enough.
    // The time is the chain's own (`getFallbackGate`).
    failedSaleOpensAt: tmpl(
      'A sale of this loan’s collateral did not complete, and nothing moved. If a sale still fails at or after {{time}}, the loan can move to settlement in kind, where collateral is handed over instead of sold.',
      ['time'],
    ),
    failedSaleOpenNow:
      'A sale of this loan’s collateral did not complete, and nothing moved. If the next sale also fails, the loan can move to settlement in kind, where collateral is handed over instead of sold.',
    failedSaleUnread:
      'This page couldn’t check whether a sale of this loan’s collateral has failed recently.',
    // Codex #1166 r2 — fallback_pending is the post-grace failed-
    // default state: the cure (full repayment) is still accepted, but
    // only until the lender finalizes the default.
    fallbackCureBorrower:
      'This loan is past its grace period and a default is being settled. You can still repay in full to cure it and get your collateral back — but only until the lender finalizes the default, which can happen at any moment.',
    // UX-001 — a loan that is already over must never show a live
    // obligation or a live default warning: contradictory state on a
    // money page erodes trust in every other number.
    owedRepaid: tmpl(
      `Nothing — {{principal}} plus interest was repaid in full.`,
      ['principal'],
    ),
    // #2453 — the same, when the row does not carry the initiated amount.
    owedRepaidAmountUnknown: 'Nothing — this loan was repaid in full.',
    owedDefaulted:
      'Nothing to repay anymore — this loan ended in default and was settled.',
    owedClosed: 'Nothing — this loan is closed and settled.',
    // #2466 — an internally matched loan is closed but NOT settled until its
    // claims are collected; `owedClosed` said "settled" while the claim
    // button stood right below it.
    owedInternalMatched: 'Nothing — internal matching closed this loan. It settles once its claims are collected.',
    whatNextRepaidBorrower:
      'You repaid this loan. Nothing else can happen to it — claim your collateral back below if you haven’t yet.',
    whatNextRepaidLender:
      'The borrower repaid. Nothing else can happen to this loan — claim your funds below if you haven’t yet.',
    // Viewer-neutral variants: a wallet that holds neither side (or a
    // side whose claim already consumed its position NFT) must never
    // be told to "claim your funds" when no action renders for it.
    whatNextRepaidViewer:
      'The borrower repaid. Nothing else can happen to this loan — any remaining claims belong to the position holders.',
    whatNextDefaultedBorrower:
      'This loan already ended in default. Any remainder after settlement is claimable (it may be zero).',
    whatNextDefaultedLender:
      'This loan already ended in default — what it recovered is claimable in the Claim Center.',
    whatNextDefaultedViewer:
      'This loan already ended in default — the settlement’s recovery belongs to the position holders.',
    whatNextInternalMatchBorrower:
      'This loan closed by internal matching. Collect any residual below (it may be zero).',
    whatNextInternalMatchLender:
      'This loan closed by internal matching — collect your funds below if you haven’t yet.',
    whatNextInternalMatchViewer:
      'This loan closed by internal matching — any residual claims belong to the position holders.',
    // Reserved for `settled` ONLY: that status means the claims are
    // already consumed, so "nothing left to do" is literally true.
    whatNextClosed: 'This loan is fully settled — there is nothing left to do.',
    whatNextRentalEnded:
      'This rental has ended. Any earned fees or refundable buffer can be claimed below by the position holders — nothing else can change it.',
    // OBS-2 (#988) — shown when the page's live on-chain read is ahead
    // of the position lists (stalled/lagging indexer).
    settledAhead:
      'This position has already closed on the blockchain — the status here is live. Your lists may take a moment to catch up.',
  },

  // UX-026 — orientation for a Basic-mode user landing on a power
  // surface by URL: name what it is, offer the guided path back, and
  // offer the mode switch. Dismissible; never shown in Advanced.
  powerSurface: {
    // Naive-user redesign — an invitation, not a warning: anyone may use
    // this page, and the guided flows are offered as the gentler route.
    // #2378 r6 — no completeness claim: the signed-offer service can be
    // unavailable or truncated, and the book can fall back to a saved copy.
    body: 'This page shows the open offers for one pair side by side and lets you set your own rate. Prefer to be walked through it? The Borrow and Lend pages do the same things one step at a time.',
    // #2378 r2 — the Offer Book is a different page from the Rate Desk.
    bodyOffers: 'This page lists open offers across all pairs; open one to see its terms and take it. Prefer to be walked through it? The Borrow and Lend pages find a match for you one step at a time.',
    // Both guided flows offered (Codex #1168 r1) — a lender routed
    // into /borrow is the wrong money direction.
    guidedBorrow: 'Borrow step by step',
    guidedLend: 'Lend step by step',
    enableAdvanced: 'Show the extra tools (Advanced mode)',
    dismiss: 'Got it',
  },

  // #1209 — interest a wallet earned on lender positions it sold. A sale
  // keeps it as the seller's claim on the loan; this is where the claim is
  // stated, at the sale and on the Claims page.
  sellerClaims: {
    // The sale reviews' statement of the claim, with today's figure.
    saleNote: tmpl(
      'The interest you have earned on this position, about {{claim}} so far before the protocol’s cut, is not part of this payout and is not given up: it stays yours as a claim on the loan. Each time the borrower pays interest, open seller claims are paid first, oldest first, into your vault, and you collect them from Claims into your vault’s free balance. If the borrower defaults and the recovery falls short, the buyer’s loan amount is paid first, so your claim can be paid in part or not at all.',
      ['claim'],
    ),
    // #4977 — the part the borrower has paid already: never in the claim above.
    heldInterestNote: tmpl(
      'Of the money set aside, {{amount}} is interest you earned that the borrower has already paid. It is paid into your vault when the sale completes, apart from the claim.',
      ['amount'],
    ),
    title: 'Interest from positions you sold',
    lede: 'When you sold a lender position, the interest you had earned on it stayed yours as a claim on the loan. As the borrower pays interest, open claims are paid first, oldest first, into your vault, less the protocol’s usual cut of interest. Collecting it here makes it part of your vault’s free balance, which you can then withdraw to your wallet from your vault.',
    rowTitle: tmpl('Loan #{{id}}', ['id']),
    held: tmpl('{{amount}} is waiting in your vault for you.', ['amount']),
    waiting: tmpl(
      'Another {{amount}} was paid to you, but its token refused the move to your vault. It is kept for you and reaches your vault once the token accepts the move.',
      ['amount'],
    ),
    owedOpen: tmpl(
      'About {{amount}} is still owed to you, before the protocol’s cut. It is paid as the borrower pays interest, ahead of the current lender.',
      ['amount'],
    ),
    owedFallback: tmpl(
      'About {{amount}} is still owed to you, before the protocol’s cut. The loan is waiting on its fallback resolution, and your claim is settled once that resolves.',
      ['amount'],
    ),
    owedEnded: tmpl(
      'About {{amount}} was still owed to you, before the protocol’s cut, when this loan ended. Withdrawing settles it from what the loan recovered: the current lender’s loan amount is paid first, then sellers, oldest first. Whatever the recovery does not cover is unpaid, and nothing on the loan owes it.',
      ['amount'],
    ),
    nothingYet: 'Nothing is waiting to be collected yet.',
    refused: tmpl('It can’t be collected right now: {{reason}}', ['reason']),
    checkFailed: 'We couldn’t check whether it can be collected right now. Try again shortly.',
    withdraw: 'Collect into vault',
    withdrawing: 'Collecting…',
    withdrawn: 'Collected. It is now part of your vault’s free balance; withdraw it from your vault to move it to your wallet.',
    unavailable:
      'We couldn’t check for interest owed to you from positions you sold, because the activity index is unavailable right now. Try again shortly.',
    unread: tmpl('We couldn’t read your claim on loan #{{id}} right now.', ['id']),
    truncated:
      'Only the loans named by your most recent seller-claim records are checked here, so a claim from an older sale may not be listed.',
  },

  // #3744 — offer amounts kept for the holder of an offer's position token.
  keptOfferAmounts: {
    title: 'Offer amounts kept for you',
    lede: 'An offer’s amount belongs to whoever holds the offer’s position token. When part of it was returned by a step someone else started and the holder couldn’t be paid right then, it was kept for the token, in the vault of the wallet that made the offer and apart from that wallet’s own balance. Collecting moves it into the holder’s vault as free balance.',
    from: tmpl('From offer #{{offer}}, kept for position token #{{token}}', ['offer', 'token']),
    toYou: 'Goes to your vault.',
    toManaged: tmpl('Goes to the vault of {{account}}, an account your wallet manages.', ['account']),
    unknownAsset: tmpl('An amount of {{asset}}', ['asset']),
    token: 'Token contract:',
    unlisted: 'Not on our token list',
    unlistedNote: 'Anyone can make a token and give it any name. For a token marked “Not on our token list”, check its contract address before you rely on its name or amount.',
    collect: 'Collect into vault',
    collecting: 'Collecting…',
    collected: tmpl('Collected from offer #{{offer}}. It is now free balance in the vault it was kept for; a withdrawal from that vault moves it to a wallet.', ['offer']),
    refused: tmpl('It can’t be collected right now: {{reason}}', ['reason']),
    kindUnknown: 'We can’t tell yet whether this is a coin or an NFT, so it can’t be collected here right now. Try again shortly.',
    checkFailed: 'We couldn’t check whether it can be collected right now. Try again shortly.',
    gone: 'Nothing is kept for this position token any more, or the token has moved to another wallet. Nothing was sent.',
    changed: 'The amount kept has changed. Nothing was sent; check the new amount and collect again.',
    unavailable: 'We couldn’t check whether offer amounts are kept for you right now. Try again shortly.',
    unread: tmpl('Kept amounts we couldn’t read right now: {{count}}. Try again shortly.', ['count']),
    truncated: 'More amounts are kept than are listed here. Amounts in tokens on our token list are shown first.',
    older: 'Check for more',
    checkingOlder: 'Checking for more…',
  },

  autoExtend: {
    title: 'Automatic extension',
    lede:
      'Before this loan is due, it can be rolled forward in place, at terms both of you agreed to in advance. An extension first settles the interest so far, and any late fee, from the borrower’s vault, then restarts the loan at the new rate and term. No new loan is opened and both positions carry on.',
    loading: 'Checking automatic extension for this loan…',
    unavailable: 'We couldn’t read this loan’s automatic extension right now. Try again shortly.',
    paused: 'The protocol is paused: no extension can run and no limits can be set until it resumes.',
    switchOff:
      'The protocol’s automatic extension is switched off, so no keeper will extend this loan. The borrower-position holder can still extend it directly on the contract within both sides’ limits (this app doesn’t offer that step yet), and can add or withdraw a reserve. You can still set or clear your limits.',
    scheduled:
      'This loan pays interest on a schedule, and a loan on a schedule can’t be extended in place.',
    scheduleUnknown: 'Checking whether this loan pays interest on a schedule…',
    windowBefore: tmpl(
      'Extensions can run from {{opens}} until {{closes}}.',
      ['opens', 'closes'],
    ),
    windowOpen: tmpl('The extension window is open until {{closes}}.', ['closes']),
    windowClosed: tmpl(
      'The extension window closed at {{closes}}. The loan can no longer be extended, and can be defaulted.',
      ['closes'],
    ),
    blockers:
      'An extension is also refused while a refinance request for this loan is open, or while a swap-to-repay order holds its collateral.',
    pausedPrincipal: tmpl(
      'The borrowed asset is paused, so no extension can run while it is. If the pause ends by {{closes}}, the loan can still be extended.',
      ['closes'],
    ),
    pausedCollateral: tmpl(
      'The collateral asset is paused, so no extension can run while it is. If the pause ends by {{closes}}, the loan can still be extended.',
      ['closes'],
    ),
    pausedAsset: tmpl(
      'One of the loan’s assets is paused, so no extension can run while it is. If the pause ends by {{closes}}, the loan can still be extended.',
      ['closes'],
    ),
    // The protocol's own answer for an extension sent now.
    plan: tmpl('An extension sent now would set the rate to {{rate}} and the term to {{days}} days, ending {{end}}.', ['rate', 'days', 'end']),
    planOwn: tmpl('Sent by you now, an extension would set the rate to {{rate}} and the term to {{days}} days, ending {{end}}.', ['rate', 'days', 'end']),
    planOthers: tmpl('Sent by anyone else now, it would set the rate to {{rate}} and the term to {{days}} days, ending {{end}}.', ['rate', 'days', 'end']),
    planRefused: tmpl('An extension sent now would be refused: {{reason}}', ['reason']),
    planOwnRefused: tmpl('Sent by you now, an extension would be refused: {{reason}}', ['reason']),
    planOthersRefused: tmpl('Sent by anyone else now, it would be refused: {{reason}}', ['reason']),
    planUnread: 'We couldn’t read what an extension sent now would do.',
    refusedUnnamed: 'the protocol gave a reason this app has no words for.',
    refusals: {
      AutoExtendWindowNotOpen: 'the extension window has not opened yet.',
      ExtensionGraceExpired: 'the extension window has closed.',
      AssetPaused: 'one of the loan’s assets is paused.',
      AutoExtendDisabled: 'the protocol’s automatic extension is switched off.',
      BothSideAutoExtendRequired: 'both sides need limits in force, and the borrower’s account must not be locked or replaced.',
      AutoExtendRateOutOfBand: 'no rate fits both sides’ limits.',
      AutoExtendExpiryExceedsCap: 'the latest date both sides allow leaves no full day.',
      ExtensionMustExtend: 'the new end would not be after the loan’s current end.',
      ExtensionShortensGrace: 'the loan would lose some of the grace period it has now.',
      AutoExtendDurationOutOfRange: 'the term is longer than new loans may have.',
      TermsNotAccepted: 'one side has not accepted the current Terms.',
      RefinanceRequestOpen: 'a refinance request for this loan is open.',
      IntentPending: 'a swap-to-repay order holds the loan’s collateral.',
      AdvanceLocksPosition: 'an advance is open on the lender’s position.',
      NetworkClosing: 'this network is closing, so no new term can start on it.',
      SanctionedAddress: 'one of the accounts can’t start a new term now.',
      SanctionsOracleUnavailable: 'the check every account passes before a new term could not be read just now.',
    },
    borrowerLimits: 'Borrower’s limits',
    lenderLimits: 'Lender’s limits',
    yours: tmpl('{{label}} (yours)', ['label']),
    borrowerOn: tmpl('On: a rate up to {{rate}}, and a new end no later than {{end}}.', ['rate', 'end']),
    lenderOn: tmpl('On: a rate of at least {{rate}}, and a new end no later than {{end}}.', ['rate', 'end']),
    off: 'Off.',
    earlierHolder: 'Limits an earlier holder of your position set do not apply to you. Set your own to turn it on.',
    otherOff: 'Not in force. Either they have not set limits, or an earlier holder of that position set them.',
    bandOverlap: tmpl(
      'Both sides’ limits leave a rate from {{min}} to {{max}}, with a new end no later than {{end}}. Nobody chooses the exact terms: the rate stays the loan’s own where it fits both sides’ limits, otherwise it is the middle of that range, and the term is the borrower’s own, cut to the latest date both sides allow. The new end must be after the loan’s current end, and the loan must keep at least the grace period it has now, so an extension these limits allow can still be refused.',
      ['min', 'max', 'end'],
    ),
    bandNoOverlap:
      'Both sides have limits in force, but no rate fits both, so no extension can run. The lender’s lowest rate is above the borrower’s highest.',
    bandMissing: 'No extension runs until both sides have limits in force.',
    bandEndTooEarly: tmpl(
      'The rates overlap, but no new end both sides accept can still be reached: a new end must fall after the loan’s current end, {{end}}, and at least a day after the extension is sent. So no extension can run. A side must set a later latest end date.',
      ['end'],
    ),
    editBorrower: 'Your limits as borrower',
    editLender: 'Your limits as lender',
    rateBorrower: 'Highest rate you accept (% a year)',
    rateLender: 'Lowest rate you accept (% a year)',
    latestEnd: 'Latest new end date',
    latestEndHint: tmpl('Counted to the end of that day: {{at}}.', ['at']),
    extensionFee: tmpl(
      'An extension to that date adds {{fee}} to your loan initiation fee, for the added term, taken from your vault. This is the most your limits will allow; if the fee moves above it, the extension does not happen until you save new limits.',
      ['fee'],
    ),
    extensionFeeNone: 'An extension to that date adds no initiation fee: the term is already paid for.',
    extensionFeeUnknown: 'The added initiation fee for that date could not be read, so the limits cannot be saved yet.',
    save: 'Save limits',
    turnOff: 'Turn off',
    saving: 'Saving…',
    saved: 'Your limits are saved.',
    turnedOff: 'Automatic extension is off for your side.',
    // A raise of the borrower's limits on a protected account waits the
    // account's delay; the limits in force stay until it takes effect.
    pendingRaise: tmpl(
      'A raise of the borrower’s limits is waiting and takes effect at {{at}}: a rate up to {{rate}}, and a new end no later than {{end}}. The limits above stay in force until then. A lock or replacement of the account cancels it.',
      ['at', 'rate', 'end'],
    ),
    pendingYours: 'Turning your limits off, or saving lower ones, cancels the waiting raise at once.',
    savedQueued: tmpl(
      'Your vault is protected, so this raise waits until {{at}}. The limits in force stay as they are until then.',
      ['at'],
    ),
    invalidRate: tmpl('Enter a rate from 0 to {{max}}.', ['max']),
    invalidEnd: 'Choose a date after today.',
    review: 'Review limits',
    // #3808 — the borrower's limits are the borrowing's: saving or turning
    // them off from one loan's page changes every loan counting in it.
    scope: {
      checking: 'Checking which loans your limits apply to…',
      unknown: 'We couldn’t read which loans your limits apply to, so they can’t be saved or turned off here yet. Try again shortly.',
      applies: tmpl(
        'Your limits are set for borrowing #{{id}} as a whole, not for this loan alone. Saving or turning them off changes all {{count}} loans in it: {{loans}}.',
        ['id', 'count', 'loans'],
      ),
      feeEach:
        'The added-fee limit is quoted for this loan. It applies to each loan’s extension in the borrowing, so a loan whose extension would add a larger fee is not extended.',
      turnOffWarning: tmpl(
        'Turning off stops automatic extension for all {{count}} loans in borrowing #{{id}} ({{loans}}), not only this one.',
        ['id', 'count', 'loans'],
      ),
      turnOffConfirm: tmpl('Turn off for all {{count}} loans', ['count']),
      keepOn: 'Keep them on',
      saved: tmpl('Your limits are saved for all {{count}} loans in borrowing #{{id}}.', ['id', 'count']),
      turnedOff: tmpl('Automatic extension is off for all {{count}} loans in borrowing #{{id}}.', ['id', 'count']),
      savedQueued: tmpl(
        'Your vault is protected, so this raise for all {{count}} loans in borrowing #{{id}} waits until {{at}}. The limits in force stay as they are until then.',
        ['id', 'count', 'at'],
      ),
      youReceive: tmpl(
        'Your consent for all {{count}} loans in borrowing #{{id}} ({{loans}}) to be extended in place, each at a rate up to {{rate}} and a new end no later than {{end}}.',
        ['id', 'count', 'loans', 'rate', 'end'],
      ),
      whenThisEnds:
        'When you turn them off, which ends them for every loan in the borrowing. A loan stops being covered when its borrower position passes to someone else or it ends.',
    },
    receiptBorrower: {
      youReceive: tmpl(
        'Your consent for this loan to be extended in place, at a rate up to {{rate}} and a new end no later than {{end}}.',
        ['rate', 'end'],
      ),
      youLock: 'Nothing now.',
      youMayOwe:
        'Each extension charges the interest so far and any late fee from the borrower position’s vault, then restarts the loan at the new rate and term.',
      youCanLose: tmpl(
        'Whoever sends an extension chooses the rate, up to {{rate}}, so the loan may cost more than at its current rate.',
        ['rate'],
      ),
      fees: 'No protocol fee to set limits.',
      whenThisEnds:
        'When you turn them off, the borrower position passes to someone else, or the loan ends.',
    },
    receiptLender: {
      youReceive: tmpl(
        'Your consent for this loan to be extended in place, at a rate of at least {{rate}} and a new end no later than {{end}}. Each extension pays you the interest so far, less the protocol’s usual cut.',
        ['rate', 'end'],
      ),
      youLock: tmpl('Your principal stays lent until the new end, no later than {{end}}.', ['end']),
      youMayOwe: 'Nothing.',
      youCanLose:
        'You are repaid later than the loan’s current end, and the borrower can still default after an extension.',
      fees: 'No protocol fee to set limits. The protocol takes its usual cut of the interest each extension pays you.',
      whenThisEnds:
        'When you turn them off, the lender position passes to someone else, or the loan ends.',
    },
    extendAnyone:
      'Both sides’ limits allow an extension, so anyone may send it in the window, at the rate and term the protocol sets. No keeper permission is needed.',
    extendHolderOnly:
      'Both sides’ limits allow an extension, but the protocol’s automatic extension is switched off: only the borrower-position holder can send it, directly on the contract.',
    extendAccountHeld:
      'Both sides’ limits allow an extension, but this account is locked or replaced, so no one else may send it: only the account’s manager can, directly on the contract.',
    extendAccountUnknown:
      'Both sides’ limits allow an extension. Whether anyone else may send it depends on this account’s protection, which could not be read now. The account’s manager can always send it directly on the contract.',
    extendNeedsBoth:
      'No one can send an extension yet: both sides need limits on that share a rate and a new end date after the current one.',
    lenderFunding:
      'The borrower pays each extension’s charge from their vault. You receive it as interest, less the protocol’s usual cut, as at repayment.',
    reserve: {
      title: 'Extension reserve',
      lede: tmpl(
        'Each extension charges the borrower position’s vault: your reserve for this loan’s borrowing first, as far as the extension may draw on it, then any other free {{symbol}} in your vault. If the two do not cover the charge, the extension is refused and takes nothing. It never draws on your wallet.',
        ['symbol'],
      ),
      balance: tmpl('Your reserve for this loan’s borrowing: {{amount}}', ['amount']),
      reserved: tmpl('This loan’s next extension may draw from it now: {{amount}}', ['amount']),
      shared: tmpl(
        'The reserve is shared by the {{count}} loans in this borrowing. Payments your standing instructions owe now are kept back first, and only the loan due earliest draws on it for an extension.',
        ['count'],
      ),
      noBorrowing:
        'This loan is not in a borrowing yet. A borrowing is your loans on one pair, managed as one; the first amount you add opens one for this loan.',
      otherFree: tmpl('Other free balance in your vault: {{amount}}', ['amount']),
      chargeNow: tmpl('An extension now would charge: {{amount}}', ['amount']),
      chargeAtEnd: tmpl('At the end of the window it would charge: {{amount}}', ['amount']),
      coversBoth: 'That covers an extension at any time in the window.',
      coversNowOnly: tmpl(
        'That covers an extension now, but by the end of the window it would be short by {{amount}}.',
        ['amount'],
      ),
      short: tmpl('That does not cover an extension now. By the end of the window it would be short by {{amount}}.', ['amount']),
      shortAtEnd: tmpl(
        'An extension late in the window may not be covered: by the end of the window it would be short by {{amount}}.',
        ['amount'],
      ),
      eachTime:
        'Each extension charges again, for the interest of the term it closes, so a reserve that covers this one may not cover the next.',
      ownership:
        'The reserve is yours. Only your standing instructions, an extension’s charge and your own withdrawal take it out; repayment, default and liquidation leave it in place. If the borrower position moves to someone else, the loan leaves your borrowing and your reserve no longer pays it, and you can withdraw what is unused.',
      amount: tmpl('Amount to add ({{symbol}})', ['symbol']),
      add: 'Add to reserve',
      adding: 'Adding…',
      added: 'Added to your reserve.',
      withdraw: 'Withdraw unused reserve',
      withdrawing: 'Withdrawing…',
      withdrawn: tmpl(
        '{{amount}} of unused reserve is now free balance in your vault. Withdraw it from your vault to move it to your wallet.',
        ['amount'],
      ),
      withdrawnUnread:
        'The withdrawal went through, but its receipt did not say how much was released. Check your vault’s free balance.',
      nothingLeft: 'Nothing is reserved any more: an extension may have just drawn it.',
      fundClosed: 'A reserve can be added only while this loan could be extended.',
      fundUnknown:
        'We couldn’t read whether this loan can be extended right now, so adding to the reserve is off until we can. Withdrawing it is not affected.',
      amountUnread:
        'We couldn’t read this token’s details, so the amount can’t be stated exactly and the withdrawal is off until we can.',
      review: 'Review amount to add',
      // How unused reserve comes back (`withdrawBorrowingReserve`); both
      // funding reviews show it.
      releaseRule:
        'You can release what is unused into your vault’s free balance, and withdraw it to your wallet as a separate step. A release is refused while the platform is paused or while your account is restricted.',
      receiptAdd: {
        youReceive: tmpl('Nothing now. {{amount}} is set aside in your vault for this loan’s borrowing.', ['amount']),
        youLock: tmpl(
          '{{amount}} moves from your wallet into your vault, reserved for this loan’s borrowing (opened for this loan if it is in none). It stays yours.',
          ['amount'],
        ),
        youMayOwe: tmpl(
          'Nothing more. Each extension charges this reserve first, as far as it may draw on it, then other free {{symbol}} in your vault, never your wallet.',
          ['symbol'],
        ),
        youCanLose:
          'What extensions charge: the interest of each term they close and any late fee, under the limits both sides set.',
        fees: tmpl(
          'No protocol fee for adding it. Your wallet may first ask you to approve exactly {{amount}}.',
          ['amount'],
        ),
        whenThisEnds: 'When you withdraw it. Repayment, default and liquidation leave it in place.',
      },
      reviewWithdraw: 'Review withdrawal',
      receiptWithdraw: {
        youReceive: tmpl(
          'Your whole unused reserve for this borrowing, read again just before signing, released as free balance in your own vault, not to your wallet. At the last read it was {{amount}}. Withdraw it from your vault to move it to your wallet.',
          ['amount'],
        ),
        youLock: 'Nothing.',
        youMayOwe: 'Nothing.',
        youCanLose:
          'Nothing from the withdrawal. While you own the borrowing, a later extension or standing instruction can draw only your other free vault balance, and does not go through if that does not cover it.',
        fees: 'No protocol fee.',
        whenThisEnds: 'Once it is withdrawn, nothing is reserved for this borrowing.',
      },
      borrowingChanged:
        'This loan is no longer in the borrowing you reviewed. Nothing was added or changed. Reload the page and review it again.',
      unreadLeftover: 'We couldn’t check whether you have an unused reserve for this loan’s borrowing. Try again shortly.',
      retired: tmpl(
        'This account was moved to a new wallet, now managed by {{controller}}, so this wallet can no longer add to or withdraw a reserve.',
        ['controller'],
      ),
      protectionUnknown:
        'We couldn’t read this account’s protection settings, so adding to or withdrawing a reserve is off until we can.',
      unavailable:
        'We couldn’t read your extension reserve right now, so we can’t say whether an extension would be covered. Try again shortly.',
      leftoverTitle: 'Unused extension reserve',
      leftover: tmpl('You have {{amount}} reserved for this borrowing.', ['amount']),
      ended: 'No loan is in this borrowing any more, so nothing will draw it.',
      notHolder: 'You are not this borrowing’s owner, and only the owner’s reserve pays its loans.',
      ownershipUnknown:
        'We couldn’t check which positions on this loan you hold, so only withdrawing this reserve is offered here. A withdrawal needs no position.',
      kept: 'It pays its loans’ standing instructions and extensions while you own the borrowing.',
    },
    claims: {
      title: 'Borrowing reserves',
      lede: 'A borrowing is your loans on one pair, managed as one. This is money you set aside in your vault for a borrowing’s standing instructions and automatic extensions. It is yours.',
      rowTitle: tmpl('Borrowing #{{id}}', ['id']),
      payment: 'Payment reserve',
      collateral: 'Collateral reserve',
      loans: 'Loans in it now:',
      unavailable: 'We couldn’t check for borrowing reserves right now. Try again shortly.',
      unread: tmpl('We couldn’t read your reserve on borrowing #{{id}} right now.', ['id']),
      truncated:
        'Only the borrowings named by the reserve amounts you added most recently are checked here, so an older reserve may not be listed.',
    },
  },

  /** #4537 A4 — the standing collateral top-up on a basket loan. */
  basketTopUp: {
    title: 'Automatic top-up for this basket loan',
    lede: 'When this loan’s health factor falls to a level you choose, the top-up moves collateral from your reserve into one asset of the basket. Everything stays in your own vault.',
    loading: 'Loading…',
    unavailable: 'We couldn’t read this loan’s top-up settings. Nothing here has changed; try again shortly.',
    factsTitle: 'As read now',
    leg: tmpl('{{amount}} in the basket', ['amount']),
    legUnpriced: tmpl('{{amount}} in the basket (not priced, so it cannot take the top-up)', ['amount']),
    legPriceUnread: tmpl('{{amount}} in the basket (we couldn’t read whether it is priced)', ['amount']),
    reserveLeg: tmpl('Your reserve holds: {{symbol}}', ['symbol']),
    reserveLegNone: 'Your reserve holds: not chosen yet',
    reserved: tmpl('In your reserve: {{amount}}', ['amount']),
    levels: tmpl('Top-up starts at a health factor of {{trigger}} and tops up to {{target}}', ['trigger', 'target']),
    levelsNone: 'Top-up: not set',
    runNow: tmpl(
      'If run now, the top-up would move {{amount}} into the basket (health factor now {{hf}}).',
      ['amount', 'hf'],
    ),
    runNowNone: 'If run now, the top-up would move nothing: the loan is above your starting level, or nothing is set or reserved.',
    runNowSkipped: tmpl('If run now, the top-up would move nothing: {{reason}}', ['reason']),
    skip: {
      holderChanged: 'this loan’s borrower position is no longer held by the instruction’s owner.',
      reserveEmpty: 'your reserve is empty.',
      reserveShort: 'your reserve is short of what the step needs.',
      loanBusy: 'another step is open on the loan, such as a listing or a refinance request.',
      priceUnavailable: 'the price or the health factor could not be read.',
      paused: 'the platform is paused.',
      accountLocked: 'your protected account is locked, was replaced or was recovered.',
      notConsolidated: 'the position moved and has not been brought into the new holder’s vault.',
      legRefused: 'the step’s one attempt was refused, so nothing moved.',
      sanctioned: 'the reserve’s owner is flagged by the sanctions screen.',
      notCalm: 'the price moved too far against a recent hourly checkpoint.',
      noCheckpoint: 'an hourly price checkpoint it needs is missing.',
      cannotCover: 'the whole collateral could not reach the level the instruction aims for.',
      topUpFirst: 'the collateral top-up acts first.',
      newlyHeld: 'the borrower side changed hands recently and waits out the withdrawal delay.',
      onePriceSource: 'only one of the loan’s two price sources is answering, and the instruction waits for a calm market.',
      other: tmpl('the protocol gave reason {{code}}, which this page does not name.', ['code']),
    },
    readAt: tmpl('Read at block {{block}}.', ['block']),
    whoRuns:
      'Anyone may run the top-up once it is due; the platform’s keeper does when it is switched on for this network. It moves only what is in your reserve, with what your refill rule adds to it if you set one, never your wallet.',
    shared: 'This loan shares its borrowing with other loans, so its reserve cannot be set for this loan alone. Move it to a borrowing of its own first.',
    steps: {
      leg: 'Choose the reserve asset',
      fund: 'Add to the reserve',
      arm: 'Set the top-up levels',
      clear: 'Turn the top-up off',
    },
    closed: {
      notActive: 'This loan is not open, so nothing can be set.',
      notHolder: 'Only the holder of this loan’s borrower position can set its top-up.',
      notOwner: 'This loan’s borrowing belongs to another wallet, so only that wallet can set its top-up.',
      sharedBorrowing: 'This loan shares its borrowing with other loans; a basket top-up needs a borrowing of its own.',
      reserveHeld: 'The reserve asset can be changed only while the reserve is empty. Withdraw it first.',
      legPricesUnread: 'We couldn’t read whether this basket’s assets are priced, so this is off until we can.',
      noPricedLeg: 'None of this basket’s assets is priced, so none can take a top-up.',
      noLeg: 'Choose the reserve asset first.',
      legUnpriced: 'The reserve asset is not priced, so it cannot take a top-up.',
      legPriceUnread: 'We couldn’t read whether the reserve asset is priced, so this is off until we can.',
      principalUnpriced: 'The borrowed asset is not priced, so this loan has no health factor to watch.',
      principalPriceUnread: 'We couldn’t read whether the borrowed asset is priced, so this is off until we can.',
      nothingSet: 'No top-up is set.',
      nothingReserved: 'Nothing is reserved.',
      notBasket: 'This loan has one collateral asset; its top-up is set on the reserve card.',
    },
    retryRead: 'Check again',
    pickLeg: 'Which asset should your reserve hold?',
    pickLegHint: 'Only priced assets of this basket can take a top-up. You can change this later while the reserve is empty.',
    reviewLeg: 'Review choice',
    legSaved: tmpl('Your reserve now holds {{symbol}}.', ['symbol']),
    legSavedUnread: 'The choice went through, but its receipt did not say which asset was set. The card re-reads it.',
    amount: tmpl('Amount to add ({{symbol}})', ['symbol']),
    reviewAdd: 'Review amount to add',
    added: tmpl('{{amount}} moved from your wallet into your reserve. It now holds {{reserved}}.', ['amount', 'reserved']),
    addedUnread: 'The addition to your reserve went through, but its receipt did not say how much arrived. Check your reserve above.',
    trigger: 'Start the top-up at health factor',
    target: 'Top up to health factor',
    bounds: tmpl(
      'Allowed now: start between {{min}} and {{max}}; top up to at most {{targetMax}}, at least {{margin}} above the start.',
      ['min', 'max', 'targetMax', 'margin'],
    ),
    boundsBad: {
      unreadable: 'Enter each level as a number, such as 1.2.',
      triggerLow: tmpl('The starting level must be at least {{min}}.', ['min']),
      triggerHigh: tmpl('The starting level must be at most {{max}}.', ['max']),
      marginShort: tmpl('The target must be at least {{margin}} above the starting level.', ['margin']),
      targetHigh: tmpl('The target must be at most {{max}}.', ['max']),
    },
    reviewLevels: 'Review levels',
    levelsSaved: tmpl('The top-up now starts at {{trigger}} and tops up to {{target}}.', ['trigger', 'target']),
    levelsSavedUnread: 'The levels were set, but the receipt did not state them. The card re-reads them.',
    clear: 'Turn the top-up off',
    clearing: 'Turning off…',
    cleared: 'The top-up is off. Your reserve stays where it is until you withdraw it.',
    clearedUnread: 'The step went through, but the receipt did not show the top-up turned off. The card re-reads it.',
    withdrawTitle: 'Your reserve',
    receiptLeg: {
      youReceive: tmpl('Nothing now. Your reserve for this loan’s borrowing will hold {{symbol}}.', ['symbol']),
      youLock: 'Nothing. This is a setting: no token moves. A borrowing is opened for this loan if it is in none.',
      youMayOwe: 'Nothing.',
      youCanLose: 'Nothing from this step.',
      fees: 'Only the network fee for this transaction.',
      whenThisEnds: 'It stays until you change it while the reserve is empty.',
    },
    receiptAdd: {
      youReceive: tmpl('Nothing now. {{amount}} is set aside in your vault for this loan’s top-up.', ['amount']),
      youLock: tmpl(
        '{{amount}} moves from your wallet into your vault, reserved for this loan’s borrowing. It stays yours.',
        ['amount'],
      ),
      youMayOwe: 'Nothing more. A top-up moves only what is in this reserve into the basket.',
      youCanLose:
        'Collateral a top-up moves into the basket is the loan’s collateral from then on: it is sold or handed over with the rest if the loan is liquidated or defaults.',
      fees: tmpl('Only the network fee, and an approval for exactly {{amount}} if one is needed.', ['amount']),
      whenThisEnds: 'Until the reserve is drawn by a top-up or you withdraw it.',
    },
    receiptLevels: {
      youReceive: 'Nothing now.',
      youLock: tmpl(
        'Nothing now. When the health factor reaches {{trigger}}, a top-up may move reserve collateral into the basket until it reaches {{target}}, or until the reserve runs out.',
        ['trigger', 'target'],
      ),
      youMayOwe: 'Nothing. A top-up never draws your wallet.',
      youCanLose:
        'Collateral a top-up moves into the basket is the loan’s collateral from then on. A top-up may not be enough to stop a liquidation if the price falls fast.',
      fees: 'Only the network fee for this transaction.',
      whenThisEnds: 'Until you turn it off, the loan closes, or the borrower position moves to another wallet.',
    },
  },

  claims: {
    checking: 'Checking for claims…',
    row: {
      // Interpolated claim-row "what you get" lines (extracted from
      // Claims.tsx). The held-proceeds suffixes are composed at the call
      // site from these catalog pieces.
      amountWithSuffix: tmpl('{{amount}}{{suffix}}', ['amount', 'suffix']),
      feesNftBack: tmpl('{{amount}} fees + your {{nft}} back', ['amount', 'nft']),
      rentalFeesNftBack: tmpl('Rental fees + your {{nft}} back', ['nft']),
      bufferBack: tmpl('{{amount}} buffer back', ['amount']),
      principalPlusInterest: tmpl('{{amount}} {{symbol}} + interest', ['amount', 'symbol']),
      collateralLabel: tmpl('{{collateral}} collateral', ['collateral']),
      // #2373 r5 — an amount whose token details are still loading, or could
      // not be read at all, written to sit inside a sentence.
      amountLoadingInline: 'an amount (loading its details…)',
      amountUnreadableInline: 'an amount (its token details couldn’t be read)',
      // #2373 r5 — proceeds held for the lender, in the loan's payment asset.
      heldFor: tmpl('{{amount}} held for you', ['amount']),
      // #2373 r2 — the borrower's frozen swap-to-repay surplus lane.
      swapSurplus: tmpl('{{amount}} left over from the swap that repaid the loan', ['amount']),
      // #2373 r3 — collateral still held for the borrower in a different
      // asset from the rest of the claim (a top-up made while the loan was
      // in a failed-liquidation state).
      extraCollateral: tmpl('{{amount}} of added collateral', ['amount']),
      // #4537 C4 — basket collateral an in-kind close-out held for the
      // borrower's side, released by the same claim.
      basketRestHeld: tmpl('{{amount}} of basket collateral held for you', ['amount']),
      // #4537 C4 (Codex #4824 r6) — a lender's basket slice an in-kind
      // close-out recorded, moved to the lender's vault by the same claim.
      basketSlice: tmpl('{{amount}} of basket collateral', ['amount']),
      basketSliceMayArriveShort: 'If a basket token charges for the move, less than its recorded share arrives, and the missing part cannot be claimed later.',
      // #4537 C4 (Codex #4824 r7) — why a lender whose claim already ran is
      // still listed: a token refused its slice, which stays recorded.
      whyBasketSlicesKept:
        'Your claim ran, but a token refused part of its basket collateral. It stays recorded for you; collect it from the loan page.',
      // A claim pays each part on its own; a part its token refused stays
      // recorded and the same claim runs again for it.
      nftBack: tmpl('{{nft}} back', ['nft']),
      whyClaimAgain:
        'Your claim ran, but a token refused this part of it. It stays recorded for you; claim again to try once more.',
      // A payment the lending token refused, still in its payer's vault.
      waitingPaymentsWhat: tmpl(
        '{{count}} payments still wait in their payers’ vaults',
        ['count'],
        { one: '{{count}} payment still waits in its payer’s vault' },
      ),
      whyWaitingPayments:
        'The lending token refused it when it was made. Release it on the loan page, then claim.',
      waitingPaymentsBeside: tmpl(
        '{{count}} earlier payments still wait in their payers’ vaults and are not in this claim. Release them on the loan page first to have them paid too.',
        ['count'],
        { one: '{{count}} earlier payment still waits in its payer’s vault and is not in this claim. Release it on the loan page first to have it paid too.' },
      ),
      finalPaymentWaits:
        'The loan’s last payment still waits in its payer’s vault, because the lending token refused it. Your claim brings it to you, and how much of it is yours is settled only then.',
      // #2373 r3 — a payout the claim itself can still change.
      provisionalAmount: tmpl('{{payout}} (may change when you claim)', ['payout']),
      fallbackMayChange:
        'This is what is recorded for you right now. When you claim, the platform first tries to match this loan with another open loan. If it finds a match, you receive the loan’s asset instead, for all or part of this, so the final payout can differ.',
      recoveredFromDefault: tmpl(
        '{{amount}}{{held}} recovered from the default',
        ['amount', 'held'],
      ),
      defaultRecovery: tmpl('Default recovery — {{collateral}}', ['collateral']),
      collateralBack: tmpl('{{collateral}} collateral back', ['collateral']),
      collateralBackWithAmount: tmpl('{{amount}} collateral back', ['amount']),
      rental: 'Rental',
      loan: 'Loan',
      prepaidBufferBack: 'Your prepaid buffer back',
      repaidFunds: 'Repaid funds',
      // #2440 — a lender claim a forced close-out recorded at zero (the token
      // delivered nothing). It pays nothing and closes the position, and is
      // said so, never described as the collateral or as the repaid amount.
      nothingRecovered: 'Nothing was recovered for this position — claiming closes it',
      // #2440 — the same while the loan is still in the failed-liquidation
      // state, where the claim itself can still change the payout.
      nothingRecordedYet: 'Nothing recorded for you so far',
      // UX3-005 (revised #2373 r1) — what a default recovery is, and what
      // the app cannot know about it. Never a shortfall against the loan's
      // current principal (not what the current holder lent). Since #2374 a
      // figure is shown when the protocol recorded what the loan owed at
      // default; this line remains for a default with no such record.
      recoveryNotComparable:
        'This is what the default settlement recovered. How it compares with what the loan still owed when it defaulted isn’t available to the app, so no shortfall is shown.',
      compareInKind: 'This is the collateral itself, not a cash amount — what it is worth depends on its market value.',
      // #2374 — the protocol now records what the loan owed at the moment it
      // defaulted. Phrased for the CURRENT holder ("the loan still owed"),
      // never "you lent". The recovery is compared only against principal:
      // the protocol's share of interest and late fees is taken before the
      // lender is paid, so a gap there is not all a loss.
      owedAtDefault: tmpl(
        'When it defaulted, the loan still owed {{total}}: {{principal}} principal plus {{charges}} in interest and late fees.',
        ['total', 'principal', 'charges'],
      ),
      recoveryShortOfPrincipal: tmpl(
        'This recovery is {{short}} short of the principal alone.',
        ['short'],
      ),
      recoveryCoversPrincipal:
        'This recovery covers the principal in full. Interest and late fees are paid out after the protocol takes its share, so they are not compared here.',
      owedNotComparable:
        'This recovery isn’t compared with that figure, because it may have arrived in more than one part.',
      owedUnreadable:
        'What the loan still owed when it defaulted couldn’t be read just now, so no comparison is shown.',
      // #2426 r2 — the record is known but the token's details (symbol,
      // decimals) could not be read: no amount can be written, but the
      // principal comparison is still known in the token's own units.
      owedAmountsUnreadable:
        'The protocol recorded what the loan still owed when it defaulted, but this token’s details couldn’t be read, so the amounts can’t be shown.',
      recoveryBelowPrincipalNoAmount: 'This recovery is less than the principal alone.',
      recoveryCoversPrincipalNoAmount:
        'This recovery covers the principal in full. Interest and late fees are paid out after the protocol takes its share, so they are not compared here.',
      // #2427 / #3819 — what internal matching charged a loan it closed, as
      // the protocol recorded it step by step. Phrased about the LOAN, "the
      // lender side" and "the matches", never "you lent": the holder may have
      // bought the position. Each step charged interest and late fees first
      // (booked as interest, so the protocol took its ordinary share), then
      // principal; the matcher's fee came on top out of the collateral that
      // paid the loan, never out of the lender's side. Principal left unpaid
      // is stated only from the record's own figure.
      matchCleared: tmpl(
        'Internal matching charged this loan {{charges}} in interest and late fees and cleared {{principal}} of principal. The interest and late fees were paid first and booked as interest, so the protocol took its ordinary share of them.',
        ['principal', 'charges'],
      ),
      matchClearedNoCharges: tmpl('Internal matching cleared {{principal}} of principal from this loan.', ['principal']),
      matchProceeds: tmpl(
        'The lender side received {{paid}} from the matches, after the protocol’s share of the interest.',
        ['paid'],
      ),
      matchFeeOnTop: tmpl(
        'The matcher’s fee of {{fee}} was paid on top, out of the collateral that paid this loan, not out of what the lender side received.',
        ['fee'],
      ),
      matchFeeOnTopNoAmount:
        'The matcher’s fee was paid on top, out of the collateral that paid this loan, not out of what the lender side received.',
      matchPaidFull: 'No principal was left unpaid.',
      matchPrincipalUnpaid: tmpl(
        'The matches used up this loan’s collateral, so {{unpaid}} of principal was left unpaid when it closed.',
        ['unpaid'],
      ),
      matchPrincipalUnpaidNoAmount:
        'The matches used up this loan’s collateral, so part of the principal was left unpaid when it closed.',
      matchIncomplete:
        'Part of this loan was matched in a way the protocol could not add up in full (during the fallback, or after the lender had already been paid in part), so what internal matching cleared isn’t shown.',
      matchNotRecorded:
        'What internal matching cleared from this loan isn’t recorded for it, so no comparison is shown.',
      matchUnreadable:
        'What internal matching cleared from this loan couldn’t be read just now, so no comparison is shown.',
      matchAmountsUnreadable:
        'The protocol recorded what internal matching cleared from this loan, but this token’s details couldn’t be read, so the amounts can’t be shown.',
      surplusAfterLiquidation: 'Anything left after liquidation',
      residualAfterMatch: 'Anything left after the internal match',
      whyRentalEnded: 'The rental ended — collect your earned fees and reclaim the NFT.',
      whyRentalClosed: 'The rental closed — the refundable buffer is released.',
      whyRepaidLender: 'The borrower repaid this loan.',
      whyInternalMatchLender: 'This loan closed by internal matching — collect your funds.',
      whyFallbackPending: 'An automatic liquidation didn’t complete — claiming finalizes the recovery yourself.',
      whyDefaultLender: 'The loan defaulted — collect what the default settlement recovered for you.',
      whyDefaultBorrower: 'This loan defaulted. If the liquidation left a surplus, you can claim it.',
      whyInternalMatchBorrower: 'This loan closed by internal matching — collect any residual left for you.',
      whyRepaidBorrower: 'You repaid this loan, so your collateral is released.',
    },
    title: 'Claims',
    lede: 'Money and assets that are ready for you to collect.',
    empty: 'Nothing to claim right now.',
    // UX-023 — an empty Claim Center points forward instead of
    // dead-ending.
    emptyBody:
      'When a loan or rental you are part of ends, anything owed to you appears here automatically.',
    emptyCta: 'See my positions',
    unavailable:
      'We couldn’t load your claims right now. Your funds are unaffected — please try again in a moment.',
    claim: 'Claim',
    claimed: 'Claim complete.',
    // #1268 / E-10 — one-signature Claim-All.
    allTitle: 'Claim everything at once',
    allBlurb:
      'Collect every ready payout in a single wallet signature instead of one at a time.',
    allButton: tmpl('Claim {{count}} items', ['count'], { one: 'Claim {{count}} item' }),
    allEmpty: 'Nothing is batchable right now.',
    allTooMany: tmpl(
      `Select up to {{max}} at once — claim the rest in a second batch.`,
      ['max'],
    ),
    allVpfiNote:
      'Withdrawing parked VPFI lowers your fee-discount tier — off by default.',
    allResidualNote:
      'Anything that wasn’t ready is still listed below to claim on its own.',
    allRewardsUnavailable:
      'We couldn’t check your rewards, so they’re not in this batch — claim them separately.',
    allVpfiUnavailable:
      'We couldn’t check your vault VPFI, so it’s not in this batch.',
    allWorking: 'Waiting for wallet…',
  },

  basketAccept: {
    // #4537 part F — the basket accept screen.
    title: 'Accept a basket offer',
    ledeBorrow:
      'This lender accepts a basket as collateral: two or three of the assets below, pledged together for one loan.',
    ledeLend:
      'This borrower pledges a basket as collateral: the assets below together back one loan.',
    loading: 'Reading the offer from the chain…',
    readFailed: 'The offer could not be read. Try again before deciding.',
    notFound: 'This offer is not open any more.',
    notBasket: 'This offer is not a basket offer. Open it from the Offer Book.',
    switchedOff: 'Basket loans are switched off on this network, so this offer cannot be accepted now.',
    lendingNotPriced: 'The loan asset has no usable price now, so a basket loan cannot open.',
    loanHeading: 'The loan',
    principal: tmpl('Loan amount: {{amount}}', ['amount']),
    rate: tmpl('Interest: {{pct}} a year', ['pct']),
    term: tmpl('Term: {{term}}', ['term']),
    cadence: tmpl('Interest payments: {{cadence}}', ['cadence']),
    legsHeadingBorrow: 'Choose two or three assets to pledge',
    legsHeadingLend: 'The basket',
    pledge: tmpl('Pledge {{symbol}}', ['symbol']),
    amountLabel: tmpl('Amount of {{symbol}}', ['symbol']),
    legAmount: tmpl('Pledged: {{amount}}', ['amount']),
    capLabel: tmpl('Your cap for {{symbol}}, as % of its value (optional)', ['symbol']),
    capHint: 'Empty: the asset counts at its tier’s cap alone.',
    capInvalid: 'Enter a percentage above 0 and at most 100, with at most two decimals.',
    lenderCap: tmpl('The lender’s cap for it: {{pct}} of its value', ['pct']),
    counts: tmpl('Counts at up to {{pct}} of its value if the loan opens now', ['pct']),
    line: tmpl('Liquidation line: {{pct}}', ['pct']),
    boundBorrow: tmpl(
      'Your lowest accepted liquidation line for it: {{pct}}, the line it opens at now. If the line falls before the loan opens, the loan does not open.',
      ['pct'],
    ),
    boundOffer: tmpl('The borrower’s lowest accepted liquidation line for it: {{pct}}', ['pct']),
    boundAny: 'The borrower accepts any liquidation line for it.',
    lineBelowBound: tmpl(
      'The liquidation line for {{symbol}} is {{line}} now, below the borrower’s lowest accepted line of {{bound}}, so the loan would not open now.',
      ['symbol', 'line', 'bound'],
    ),
    rateFarAbove: tmpl(
      'This rate, {{pct}} a year, is far above the average for this term ({{average}}). The loan opens only if you accept that.',
      ['pct', 'average'],
    ),
    rateFarBelow: tmpl(
      'This rate, {{pct}} a year, is far below the average for this term ({{average}}). The loan opens only if you accept that.',
      ['pct', 'average'],
    ),
    rateFarAck: 'I accept this rate as it is.',
    tokenDetailsFailed:
      'A token’s name or decimals could not be read, so an amount on this screen cannot be shown. Try again before signing.',
    rateLinked:
      'This offer’s rate follows the market reference, so the rate shown is the one it would open at now. You sign it as your limit: if the reference moves against you before the loan opens, the loan does not open.',
    legFiguresPending: 'Reading this asset’s figures…',
    legFiguresFailed: 'This asset’s figures could not be read. Try again before signing.',
    pickTooFew: 'Choose at least two assets.',
    pickTooMany: 'Choose at most three assets.',
    pickNoAmount: 'Enter an amount for each asset you pledge.',
    // The fee is the one before any discount, so what arrives is at least this.
    receiveNet: tmpl(
      'At least {{net}} now: {{principal}} less an initiation fee of at most {{fee}}.',
      ['net', 'principal', 'fee'],
    ),
    verdictHeading: 'If the loan opened now',
    verdictPending: 'Checking whether the loan would open…',
    verdictFailed: 'The opening check could not be read. Try again before signing.',
    power: tmpl('Borrowing power: {{value}}', ['value']),
    health: tmpl('Opening health factor: {{hf}}', ['hf']),
    refused: tmpl('The loan would not open now: {{reason}}', ['reason']),
    verdictNeedsWallet: 'Connect your wallet to check whether the loan would open for you: the check includes your account’s risk access.',
    priceReadRetry:
      'The price check ran out of room before it finished, so nothing was decided. Read it again before signing.',
    readAgain: 'Read again',
    legBlockedHolder: tmpl(
      'The offer creator’s risk settings do not cover {{symbol}} now, so this basket cannot be accepted with it.',
      ['symbol'],
    ),
    legBlockedTier: tmpl(
      '{{symbol}} needs a higher risk level than your vault allows now. You can raise it under Settings → Risk access, then come back.',
      ['symbol'],
    ),
    legBlockedAccess: tmpl(
      'The risk-access rules block {{symbol}} for your account now: it needs a standing acknowledgement this screen cannot collect.',
      ['symbol'],
    ),
    accessClear: 'The access check for each asset passed for the offer creator and for you, as the network stands now.',
    accessGateOff:
      'This network has the risk-access check switched off, so no asset was checked against the offer creator’s or your risk level.',
    submit: 'Sign and accept',
    waiting: 'Checking before your wallet opens…',
    back: 'Back to the Offer Book',
    doneTitle: 'Basket loan opened',
    doneBody:
      'The loan is open. Its collateral assets are in the borrower’s own vault, locked to this loan until it ends.',
    donePositions: 'See your positions',
  },

  offers: {
    rentalListing: 'NFT rental',
    dailyFeeLoading: 'daily fee loading…',
    perDayInline: tmpl('{{amount}} {{symbol}}/day', ['amount', 'symbol']),
    feesPrepaid: 'fees prepaid',
    yearly: 'yearly',
    collateralLabel: 'collateral',
    collateralNone: 'none',
    // #4537 — a basket offer's collateral is two or three assets, never
    // "none". A lender's basket offer names the assets it accepts; a
    // borrower's names what it pledges.
    collateralBasketAccepts: tmpl('a basket of two or three of {{assets}}', ['assets']),
    collateralBasketPledges: tmpl('a basket of {{legs}}', ['legs']),
    collateralBasketNotRead: 'a basket (its assets are not read yet)',
    // UX3-007 — shown only when the record positively flags the collateral
    // illiquid; absence is never presented as "liquid".
    // #2378 r2 — the flag is the offer's creation-time record; acceptance
    // checks liquidity again and the loan follows THAT result.
    illiquidCollateralTag: 'illiquid when posted (checked again at acceptance) — if so, handed over as-is if not repaid',
    // #2528 — a borrow request tagged with the running loan it asks to
    // refinance. Shown only on a positive tag: an unread tag is unknown, and
    // absence is never presented as "not a refinance request".
    refinanceRequestTag: tmpl(
      'refinance request: the borrower wants to move loan #{{loanId}} to a new lender',
      ['loanId'],
    ),
    collateralAtLeast: tmpl('at least {{amount}}', ['amount']),
    // #2382 — a borrow request's collateral, once the indexer has read its
    // range. TERMS ONLY (r4): what the request commits now and its floor —
    // never what a particular fill path locks, which depends on the path
    // (direct, matched, carry-over refinance) and on the deployment.
    collateralRange: tmpl(
      '{{committed}} committed (request floor {{floor}}); how much a fill locks depends on how it is filled',
      ['committed', 'floor'],
    ),
    collateralSingle: tmpl(
      '{{amount}} committed; how much a fill locks depends on how it is filled',
      ['amount'],
    ),
    // Part-used by earlier matched fills: exactly what remains committed, and
    // what those fills CONSUMED (cumulative; a resulting loan may have
    // settled since, so not "locked").
    collateralRangeRemaining: tmpl(
      '{{remaining}} still committed ({{used}} consumed by earlier fills; request floor {{floor}}); how much a fill locks depends on how it is filled',
      ['remaining', 'used', 'floor'],
    ),
    collateralRemainingBelowFloor: tmpl(
      '{{remaining}} still committed ({{used}} consumed by earlier fills) — below the request’s {{floor}} floor',
      ['remaining', 'used', 'floor'],
    ),
    // #2384 (UX3-007) — the loan-to-value the card can substantiate, from
    // the protocol's live oracle prices, with its one-clause definition
    // (WebsiteReadme: jargon at a funds decision carries one). The figure
    // is the ratio AT THE AMOUNTS SHOWN — never claimed as a bound across
    // fills (#2404 r1); each unknown is named, never shown as a figure.
    ltvValue: tmpl(
      'loan-to-value {{pct}} (the loan’s value as a share of the collateral’s)',
      ['pct'],
    ),
    ltvValueRanged: tmpl(
      'loan-to-value {{pct}} at the amounts shown (the loan’s value as a share of the collateral’s) — a fill of another size can differ',
      ['pct'],
    ),
    // #2382 r5 — a borrow request's ratio names its basis: the requested
    // amount against the collateral FLOOR, not the larger commitment the card
    // shows beside it.
    ltvValueAtFloor: tmpl(
      'loan-to-value {{pct}} at the requested amount and the request’s collateral floor (the loan’s value as a share of the collateral’s) — a fill can differ',
      ['pct'],
    ),
    ltvIlliquid:
      'loan-to-value isn’t worked out — one side is treated as illiquid (no reliable price or too little trading), so the protocol gives it no value',
    ltvTooSmall: 'loan-to-value can’t be worked out at this size — one side’s value rounds to nothing',
    ltvUnknown: 'loan-to-value couldn’t be checked right now',
    ltvLoading: 'checking loan-to-value…',
    // #2382 r3 — a borrow request that earlier matched fills have part-used:
    // the next fill's amount and collateral both vary (and below the floor no
    // fill can execute), so there are no "amounts shown" to take a ratio at.
    ltvPartFilled:
      'loan-to-value isn’t stated for a request already part-filled — each further matched fill sets its own amounts',
    // #2378 r4 — a loan-position sale row carries no collateral of its own.
    collateralOfRunningLoan: 'the collateral of the running loan being sold (not shown on this row)',
    // #2378 r1 — an ERC-20 collateral amount whose token details are still
    // loading, or could not be read.
    collateralAmountLoading: tmpl('{{token}} (amount loading…)', ['token']),
    // #2378 r8 — the recorded amount is known even when the token's details
    // fail, so it is stated in raw base units with the failure named.
    collateralAmountRaw: tmpl(
      '{{amount}} base units of {{token}} (token details couldn’t be read)',
      ['amount', 'token'],
    ),
    // #2382 r6 — a known range whose token details could not be read: its
    // figures are raw base units, and the failure is named once.
    collateralInBaseUnits: tmpl(
      '{{text}} — amounts in base units of {{token}} (token details couldn’t be read)',
      ['text', 'token'],
    ),
    // #2378 r8 — a lender offer's collateral is the requirement at its full
    // amount; matching scales it to the part taken.
    collateralForFullOffer: tmpl(
      '{{amount}} for the full offer (proportionally less for part of it)',
      ['amount'],
    ),
    byCreator: 'by',
    advancedPartialRepayOk: 'partial repay OK',
    advancedNoPartialRepay: 'no partial repay',
    advancedNoExpiry: 'no expiry',
    // Offer/order expiry sub-line: "expires <date>".
    expiresLabel: tmpl('expires {{date}}', ['date']),
    ctaRent: 'Rent this NFT',
    ctaBuyPosition: 'Buy this loan position',
    ctaBorrow: 'Borrow this',
    ctaFund: 'Fund this request',
    badgeLender: 'Lender',
    badgeBorrower: 'Borrower',
    // #2378 r6 — someone else's row with no button says why, instead of
    // being an unexplained dead end.
    notTakeablePartial: 'Part of this offer is already taken, so the rest can’t be taken directly here.',
    notTakeableNft: 'This offer uses an NFT as the loan or its collateral, which can’t be taken directly here.',
    // #3205 — tied to a loan position that moved since it was posted.
    notTakeableMoved:
      'This can no longer be taken: the loan position it is tied to has moved to another wallet (or away and back) since it was posted, and it can complete only while that position has not moved.',
    // #4245 — the indexer cannot tell whether that position moved.
    notTakeableUnknown:
      'We can’t tell whether this can still be taken: if it is tied to a loan position, that position may have moved since it was posted. The review checks before anything is sent.',
    filters: {
      showLabel: 'Show',
      sideAll: 'Everything',
      sideLending: 'Offers to lend (you borrow)',
      sideBorrowing: 'Requests to borrow (you lend)',
      sideRentals: 'NFT rentals',
      sortLabel: 'Sort by',
      // #3242 — the default: the market's real depth first, tiny offers last.
      sortLargest: 'Largest first',
      sortNewest: 'Newest first',
      sortRateLow: 'Lowest rate first',
      sortRateHigh: 'Highest rate first',
      sortDurationShort: 'Shortest loan first',
      sortDurationLong: 'Longest loan first',
      minSizeLabel: 'Smallest size',
      minSizeAny: 'Any size',
      minSizeAtLeast: tmpl('At least {{amount}} {{unit}}', ['amount', 'unit']),
      // The reference currency could not be read, so it is named by what it is.
      minSizeUnitUnknown: 'in the reference currency',
      sizeNote:
        'Size is what an offer still lends, or what a request asks for, valued at the protocol’s price. Offers in a token with no reliable price have no measured size: they are never hidden by size and are listed after the sized ones.',
      assetLabel: 'Filter by asset address',
      assetPlaceholder: '0x… (any part: loan asset, collateral, payment)',
      clear: 'Clear filters',
    },
    loading: 'Loading the offer book…',
    filteredEmptyTitle: 'No offers match these filters',
    filteredEmptyBody: 'Loosen the filters above — the offer book itself has open offers.',
    createOffer: 'Create an offer',
    footerParts: {
      lead: 'Taking an offer here — “Borrow this”, “Fund this request”, or “Buy this loan position” — walks you through the same review-and-sign steps as the guided ',
      borrowLink: 'Borrow',
      mid: ' and ',
      lendLink: 'Lend',
      tail: ' flows.',
    },
    title: 'Offer Book',
    lede: 'Open offers across the platform, your own included: offers to lend (you can borrow from these) and requests to borrow (you can lend to these). Where someone else’s offer can be taken here, it has a button that shows exactly what you would pay or receive before you sign; the others say why they can’t.',
    emptyTitle: 'No open offers right now',
    emptyBody: 'Create your own offer and let the other side come to you.',
    // F-20260703-003 (#988) — shown by MarketFreshnessNote when the
    // indexer cursor has stalled, on every market-list surface.
    // Human-units rule (2026-07-22): {{min}}/{{max}}/{{pct}} receive
    // PRE-FORMATTED percent strings ("9%"), never raw bps numbers.
    rateBand: tmpl('rate band {{min}}–{{max}}', ['min', 'max']),
    rateInline: tmpl('rate {{pct}}', ['pct']),
    staleList: tmpl(

        `This list last updated {{age}} ago and may be behind — new offers may exist that aren’t shown yet. Check back shortly.`,

        ['age'],

      ),
    // #3733 — shown by MarketFreshnessNote while the indexer states it is
    // rebuilding this network's records. Never paired with "up to date".
    rebuildingList:
      'Market data for this network is being rebuilt, so this list may be incomplete: some offers or recent changes may not show yet. It fills in as the rebuild catches up.',
    behindList: tmpl(
      `This list is {{blocks}} blocks behind the chain and may be missing recent changes. Check back shortly.`,
      ['blocks'],
    ),
    unavailable:
      'We couldn’t load the offer book right now. Please try again in a moment.',
    lenderOffer: 'Lending offer',
    borrowerOffer: 'Borrow request',
  },

  // Rate Desk (#1129) — the advanced-only trading terminal for the
  // offer book. Vocabulary is rate-first per the #166 ADR: the price
  // column is always "Rate (APR %)", never "price"; exact bps live in
  // tooltips only.
  desk: {
    // Tenor-tab + mid tooltips (extracted from DeskHeader.tsx).
    tenorLiveTitle: tmpl('{{tenor}} — live offers on the book', ['tenor']),
    walletBalanceTitle: tmpl('In your wallet: {{amount}} {{symbol}}', ['amount', 'symbol']),
    healthTitle: tmpl('Health factor {{ratio}}', ['ratio']),
    healthLtvTitle: tmpl('Health factor {{ratio}} · LTV {{ltv}}', ['ratio', 'ltv']),
    rateLadderTitle: tmpl(
      '{{rate}} bps · {{count}} offers{{ownMark}} — tap to pre-fill this rate',
      ['rate', 'count', 'ownMark'],
      { one: '{{rate}} bps · {{count}} offer{{ownMark}} — tap to pre-fill this rate' },
    ),
    tenorNoOffersTitle: tmpl('{{tenor}} — no live offers yet', ['tenor']),
    midQuotedTitle: tmpl('{{bps}} bps (quoted, not executed)', ['bps']),
    marketsLoading: 'Loading markets…',
    loadMarket: 'Load market',
    bookLoading: 'Loading the offers…',
    cumHeadingTitle: 'Total amount available up to this rate',
    oneSidedBook: 'offers on one side only',
    // --- Rate-Desk tooltip / row scaffolds (i18n burn-down). Each
    //     composes a raw bps figure with a loan id or status; the words
    //     around the numbers are what need translating.
    lastFillTitle: tmpl('{{bps}} bps · loan #{{loanId}}', ['bps', 'loanId']),
    tapeLoading: 'Loading recent loans…',
    tapeRowTitle: tmpl('{{bps}} bps · loan #{{loanId}} · {{status}}', ['bps', 'loanId', 'status']),
    ladderMidTitle: tmpl('{{bps}} bps quoted mid', ['bps']),
    // The desk mid-row: "mid {rate}" plus an optional " · spread {spread}"
    // suffix — two pieces so the connector translates without the render
    // code rebuilding the whole string.
    ladderMid: tmpl('middle {{rate}}', ['rate']),
    ladderSpread: tmpl(' · gap {{spread}}', ['spread']),
    // Raw indexer loan-status → localized label for the tape tooltip —
    // the one desk surface that shows the unmapped lifecycle status
    // (Positions / History collapse it through loanStateLabel instead).
    loanStatus: {
      active: 'active',
      repaid: 'repaid',
      defaulted: 'defaulted',
      liquidated: 'liquidated',
      settled: 'settled',
      fallback_pending: 'settling',
      internal_matched: 'matched',
    },
    title: 'Rate Desk',
    lede: 'One pair of assets on one page: the money waiting to lend by loan term, and the open offers for one loan length. See the rates other people are offering, post your own offer at the rate you want, and manage the offers you have open.',
    // Naive-user redesign — a four-step orientation, open by default for
    // a first visit and collapsible after.
    howItWorks: {
      title: 'How this page works',
      step1: 'Pick a pair at the top: the asset being lent, and the collateral that backs the loan. Then pick how long the loan lasts.',
      // #2378 r7 — no freshness claim: the list falls back to a saved
      // copy when the live read fails, and says so itself.
      step2: 'The list shows open offers. It is normally read straight from the blockchain; if that read fails, it shows a saved copy that can be a little behind, and says so. “Offers to lend” are people ready to lend at that yearly rate; “Requests to borrow” are people who want to borrow. The middle rate sits between the best of each.',
      step3: 'To take an offer, press “Borrow this” or “Lend to this” beside it. You see exactly what you pay and receive before you sign anything.',
      // #2378 r1 — the cancel promise is qualified: where partial fills are
      // switched on, a new offer must stay open for a short time first.
      step4: 'To make your own offer, fill in the form: the amount, your rate and the collateral. It waits in the list until someone takes it, and you can cancel it before then. An offer posted with a network fee can also be changed; one posted for free by signing only cannot — cancel it and post again. Sometimes a new offer has to stay open for a few minutes before you can cancel it.',
    },
    marketLabel: 'Pair (lend / collateral)',
    tenorLabel: 'Loan length',
    customPair: 'Other pair…',
    customLend: 'Loan asset address',
    customCollateral: 'Collateral asset address',
    marketsUnavailable:
      'The markets list couldn’t load right now, so pair discovery is limited — enter a pair manually and the book itself can still load.',
    marketsEmpty:
      'No live markets right now. Pick a pair and post the first offer with the ticket.',
    // #1247 PAG-010 — discovery serves the deepest markets only.
    // #2378 r3 — composed from `customPair` so the instruction always
    // names the option the picker actually shows.
    marketsTruncated: tmpl(
      'Showing the most active markets — smaller markets aren’t listed here, but you can load any pair with “{{option}}”.',
      ['option'],
    ),
    pickPair: 'Pick a pair to see its offers.',
    lastFill: 'Last agreed rate',
    quotedMid: 'Middle rate',
    spread: 'Gap between offers',
    crossed: 'crossed',
    statUnknown: '—',
    bookTitle: 'Open offers',
    rateHeading: 'Yearly rate (%)',
    sizeHeading: 'Amount',
    cumHeading: 'Running total',
    asksHeading: 'Offers to lend',
    bidsHeading: 'Requests to borrow',
    bookEmpty: 'No open offers for this pair yet — yours can be the first.',
    // #2386 r1/r3 — empty while the signed book is anything but complete
    // (loading, unavailable, or possibly cut short): "no open offers"
    // could be false, so say only what could be checked.
    bookEmptySignedUnknown:
      'No offers to show for this pair right now. Not every signed offer could be checked, so there may be some.',
    bookUnavailable:
      'We couldn’t load the offers right now. Please try again in a moment.',
    bookIndexedCopy:
      'We can’t read the blockchain directly right now, so this shows a saved copy of the offers, which can be a little behind.',
    yourOrderMark: 'Your offer at this rate',
    takeAsk: 'Borrow this',
    takeBid: 'Lend to this',
    rowPrefills:
      'Tap a rate to pre-fill the ticket. Taking the top of the book goes through the same guided review as Borrow/Lend.',
    tapeTitle: 'Recent loans',
    // #1142 — a fill whose agreed terms the indexer cannot confirm. The
    // live terms are a different figure (an extension or repayment changes
    // them), so they are never shown in their place.
    fillTermsNotRecorded: 'not recorded',
    fillTermsNotRecordedTitle: tmpl(
      'Loan #{{loanId}}: the agreed terms of this loan could not be confirmed from its opening record, so they are not shown.',
      ['loanId'],
    ),
    // #1142 — the tape is one (pair, tenor) market, so "none" is claimed at
    // this duration only; with loans on the pair whose tenor is unknown, only
    // "none confirmed" is.
    tapeEmpty: 'No loans agreed yet at this duration.',
    tapeEmptyUnplaced: 'No loans with confirmed terms at this duration yet.',
    tapeUnplacedNote: tmpl(
      '{{count}} loans on this pair are not shown under any duration, because their agreed terms are not confirmed from their opening record.',
      ['count'],
      { one: '{{count}} loan on this pair is not shown under any duration, because its agreed terms are not confirmed from its opening record.' },
    ),
    tapeUnplacedNoteCapped: tmpl(
      'More than {{floor, number}} loans on this pair are not shown under any duration, because their agreed terms are not confirmed from their opening record.',
      ['floor'],
    ),
    tapeUnavailable: 'We couldn’t load recent loans right now.',
    // #1131 slice B — the crossable-band previewMatch strip. Shown ONLY
    // when the contract's own previewMatch says Ok (§5.2 honesty rule:
    // bid >= ask alone is NOT matchable — range constraints can still
    // fail) and the partial-fill master flag is on.
    match: {
      matchable: tmpl(`Matchable at {{rate}}`, ['rate']),
      pairTitle: tmpl(
        '{{rate}} bps · offers #{{lenderId}} × #{{borrowerId}}',
        ['rate', 'lenderId', 'borrowerId'],
      ),
      body: 'These top-of-book offers can cross. Anyone who is neither the lender nor the borrower can execute this match and earn the matcher fee. You pay the network gas to execute it.',
      amount: tmpl(
        `{{amount}} {{symbol}} would match.`,
        ['amount', 'symbol'],
      ),
      execute: 'Execute match',
      executing: 'Matching…',
      executed: 'Match executed — the crossed offers settled into a loan.',
      // Pre-write live recheck failed (Codex #1145 round-5): the book
      // moved between render and click — the pair the band showed is no
      // longer contract-confirmed matchable. Nothing was sent.
      noLongerMatchable:
        'These offers can no longer cross — the book moved before the match was sent. Nothing was sent.',
      // Pre-write live master-flag recheck failed (Codex #1145
      // round-6): governance switched offer matching off after the
      // band rendered — the honest reason is the kill switch, not a
      // book move. Nothing was sent.
      matchingDisabled:
        'Offer matching was just switched off by protocol governance, so this match can’t be sent right now. Nothing was sent.',
    },
    // #1131 slice D — gasless signed orders merged into the ladder.
    signed: {
      badge: 'Signed',
      badgeTooltip:
        'A signed offer: its maker signed it without a transaction, and it becomes a loan in one transaction by whoever takes it. Signed offers are listed by the offer-book service, not read from the blockchain, until someone takes them.',
      partialBadgeTooltip:
        'Part of this signed offer has been taken. The rest still counts and can be matched automatically while automatic matching is switched on, but it can no longer be taken directly.',
      // #2386 — one note at the top of the market states what the page
      // knows about the signed book (the header, list and chart all show
      // rates drawn from it).
      depthLoading:
        'Still loading signed offers — for now the rates shown come only from offers posted on the blockchain, so the best rates and the middle rate may be missing some signed offers.',
      depthUnavailable:
        'We couldn’t load signed offers from the offer-book service, so this shows only offers posted on the blockchain. The best rates and the middle rate may be missing some signed offers.',
      // #2398 r4 — no positive claim about what WAS included: a kept row
      // can expire before the next refresh while the next one is unfetched.
      depthPartial:
        'Not every signed offer may be loaded, so the rates and amounts shown — even at the best rate — and the running totals may leave some out.',
      // #3411 — the offer-book service is re-checking some signed offers
      // after the blockchain replaced blocks it had already read.
      depthRebuilding:
        'The offer-book service is re-checking some signed offers against the blockchain, because the blockchain replaced some recent blocks. Until it finishes, those offers are left out, so the rates, amounts and running totals shown may be missing some.',
      // #2398 r4 — a deployment fact, not an outage.
      depthUnconfigured:
        'Signed offers aren’t available on this deployment — its offer-book service isn’t set up — so this shows only offers posted on the blockchain.',
      rangedBadgeTooltip:
        'A signed offer with a size range. It still counts, but only automatic matching can take it, in parts, and only while automatic matching is switched on — it cannot be taken whole in one go.',
      // #3327 — a signed offer whose maker limited who may take it, or
      // that needs a co-signer this app cannot ask yet: depth, no Fill.
      restrictedBadgeTooltip:
        'A signed offer its maker has limited: it is reserved for wallets its maker chose, or each fill needs approval from the maker’s co-signer, which this app can’t request yet. It counts as depth but has no Fill button here.',
      reservedForOtherTaker:
        'This offer is reserved for another wallet, so it can’t be taken from this one.',
      // #4810 — an order whose maker chose who may take it first: a named
      // wallet, then a list, then everyone from a set time. This app sends
      // no list proof, so a listed wallet waits for the open time too.
      reservedForChosenTakers:
        'This offer is open only to wallets its maker chose, and this app can’t yet show that a wallet is one of them, so it can’t be taken here.',
      opensToAllAt: tmpl(
        `This offer is open only to wallets its maker chose until {{when}}. From then, any wallet can take it.`,
        ['when'],
      ),
      takerRuleMalformed:
        'This offer’s rule for who may take it is not one the protocol accepts, so no wallet can take it.',
      needsCoSigner:
        'This offer needs its maker’s co-signer to approve each fill, and this app can’t request that approval yet, so it can’t be taken here.',
      feeAboveCap:
        'The protocol fees are now higher than the maker of this offer agreed to, so it can’t be taken while they stay that high. It becomes takeable again if the fees come back down.',
      fill: 'Fill',
      confirmTitle: 'Fill signed order',
      confirmLede:
        'You execute the whole fill in one transaction: your side moves from your wallet, the maker’s side from their vault, and the loan starts immediately.',
      payCollateral: tmpl(
        `You lock {{amount}} {{symbol}} as collateral and receive the loan amount.`,
        ['amount', 'symbol'],
      ),
      payPrincipal: tmpl(
        `You lend {{amount}} {{symbol}}.`,
        ['amount', 'symbol'],
      ),
      rateLine: tmpl(`{{rate}} APR · {{days}}`, ['rate', 'days']),
      gone: 'This signed order is no longer fillable (filled, cancelled, or expired). The book will catch up shortly. Nothing was sent.',
      makerNotFunded:
        'The maker’s vault doesn’t currently cover this order, so the fill would fail on the blockchain. Nothing was sent — the maker must top up their vault first.',
      illiquid:
        'One of this order’s assets isn’t priced by the protocol right now, and this compact confirm can’t walk you through the in-kind default terms that implies. Nothing was sent.',
      // Shown only on deploys with tiered identity verification
      // enforced (never on this retail deploy, where enforcement is
      // off and the preflight passes through).
      kycBlocked:
        'This deployment’s identity-verification rules don’t cover one side of this order at this value, so the fill would fail on the blockchain. Nothing was sent or approved.',
      // Shown only on deploys with the progressive risk-access gate
      // enabled (never on this retail deploy, where the gate is off
      // and the preflight passes through after one read).
      riskBlocked:
        'This deployment’s risk-access rules block one side of this order right now — the maker or your wallet needs an on-chain access level or standing consent this compact confirm can’t collect. Nothing was sent or approved.',
      accept: 'Fill order',
      accepting: 'Filling…',
      accepted: 'Signed order filled — the loan is live.',
      close: 'Close',
    },
    chart: {
      title: 'Rates people agreed',
      loading: 'Loading chart…',
      // §5.3 rule 5 — the header shows the last executed print, never
      // a %-change ticker.
      lastFill: tmpl(`last agreed: {{rate}} · {{ago}}`, ['rate', 'ago']),
      lastFillNone: 'no loans agreed yet',
      // Two empty states (Codex #1139 round-1 P3, tightened round 4):
      // `empty` may only claim "never filled" when the evidence covers
      // the whole history (range = all, or a confirmed-empty tape) AND
      // the tape holds no fill — a tape-proven fill always gets the
      // range-scoped line, even at range = all (the 60 s candle-cache
      // skew window after a first fill). See chartEmptyKind.
      empty:
        'No loans agreed yet at this duration — the chart only shows rates people actually agreed.',
      emptyRange: 'No loans agreed in this period — try a longer one.',
      // #1142 — the pair has loans in range whose agreed terms are not
      // confirmed, so no duration holds them and one may belong here. The
      // empty line claims only what is known; `unplacedNote` gives the count.
      emptyUnplaced: 'No loans with confirmed terms at this duration in this period.',
      // The tape already shows a loan in this period that the chart's last
      // refresh did not include; no claim about the period holds until the
      // chart catches up (Codex #2689 r5).
      emptyCatchingUp:
        'The chart has not caught up with the newest loans yet. It refreshes every minute.',
      unplacedNote: tmpl(
        '{{count}} loans on this pair in this period are not shown under any duration, because their agreed terms are not confirmed from their opening record.',
        ['count'],
        { one: '{{count}} loan on this pair in this period is not shown under any duration, because its agreed terms are not confirmed from its opening record.' },
      ),
      // The server stops counting at a cap; past it the line says "more
      // than" rather than presenting the cap as the count.
      unplacedNoteCapped: tmpl(
        'More than {{floor, number}} loans on this pair in this period are not shown under any duration, because their agreed terms are not confirmed from their opening record.',
        ['floor'],
      ),
      unavailable: 'We couldn’t load the rate history right now.',
      retry: 'Retry',
      quotedMid: 'middle rate',
      quotedMidHint:
        'Dashed line = the midpoint between the best offer to lend and the best request to borrow among the open offers on this page. It is worked out from those two — not a rate anyone has offered or agreed.',
      // #2378 r6 — the ladder's saved-copy warning is hidden behind the
      // Chart tab on mobile, so the hint carries it too.
      quotedMidHintSaved:
        'Dashed line = the midpoint between the best offer to lend and the best request to borrow in a saved copy of the open offers (the live read didn’t load), so it may be out of date. It is worked out from those two — not a rate anyone has offered or agreed.',
      sparseNote: tmpl(
        'Few loans so far — {{count}} in this period, each drawn on its own. Bars appear once there are enough loans to summarise.',
        ['count'],
        { one: 'Few loans so far — {{count}} in this period, drawn on its own. Bars appear once there are enough loans to summarise.' },
      ),
      // #1247 PAG-009 — the server scans the newest 10,000 fills; a
      // busy market's oldest history falls off. Say so instead of
      // letting an "all" chart read as complete.
      truncatedNote:
        'Long history — only the most recent loans are shown. The oldest ones are not drawn.',
      intervalLabel: 'Each bar covers',
      rangeLabel: 'Period shown',
      attribution: 'Charts by TradingView',
      tooltipFills: tmpl('{{count}} loans', ['count'], { one: '{{count}} loan' }),
      // #1142 — the bucket total leaves out loans whose amount is not recorded.
      tooltipPrincipalFloor: tmpl(
        'at least {{amount}} (amount not recorded for {{count}})',
        ['amount', 'count'],
      ),
      tooltipPrincipalUnrecorded: 'amount not recorded',
      mobileBook: 'Book',
      mobileChart: 'Chart',
      mobileViewLabel: 'Desk view',
    },
    history: {
      tab: 'History',
      caption:
        'Everything this wallet ever traded on the desk — every market, every status. Repaid, claimed, and transferred positions stay listed.',
      empty: 'No desk history for this wallet yet.',
      unavailable: 'We couldn’t load your history right now.',
      loadMore: 'Load more',
      loadingMore: 'Loading…',
      loading: 'Loading your history…',
      roleLender: 'Lender',
      roleBorrower: 'Borrower',
      started: 'started',
      // #2467 — a fill's executed rate and term, when the indexer cannot
      // back them against the loan's initiation event.
      termsUnknown: 'terms at the start not available',
    },
    ticket: {
      rateBpsNote: 'Rates are stored in basis points (1% = 100 bps)',
      selfCollateral: 'Collateral can’t be the same token as the loan asset.',
      collateralAmount: 'Collateral amount',
      expiryGtcTitle: 'Stays open until you cancel it',
      // #2378 r4 — a free signed offer's signature carries a 7-day deadline.
      expiryGtcSignedHint: 'A free signed offer stays open for up to 7 days, then expires on its own. You can cancel it sooner (cancelling needs a network fee).',
      expiryGttTitle: 'Closes by itself at the time you pick',
      title: 'Post an offer',
      sideLend: 'Lend',
      sideBorrow: 'Borrow',
      amountLend: 'Amount to lend',
      amountBorrow: 'Amount to borrow',
      rateLend: 'Lowest yearly rate you’ll accept (%)',
      rateBorrow: 'Highest yearly rate you’ll pay (%)',
      collateralRequire: 'Collateral you require',
      collateralLock: 'Collateral you lock',
      collateralFixedNote:
        'Set by the pair you picked — switch the pair at the top to use a different collateral asset.',
      expiryLabel: 'How long it stays open',
      expiryGtc: 'Until I cancel',
      expiryCustom: 'Pick a date…',
      expiryInvalid: 'Pick a date and time in the future.',
      expiryTooFar:
        'An offer can stay open for at most one year — pick a date within the next 365 days.',
      fillModeLabel: 'Can it be taken in parts?',
      fillPartial: 'Yes, in parts',
      fillAon: 'Only all at once',
      fillIoc: 'Short-lived',
      fillPartialHint: 'In parts: different people can each take a piece, down to a minimum size.',
      fillAonHint: 'All at once: it is only taken as one whole loan, for the full amount.',
      fillIocHint: 'Short-lived: it stays open only until the closing time you set, so it needs one.',
      iocNeedsExpiry: 'A short-lived offer needs a closing time — pick 24h, 7d, or a date.',
      tenorNote: tmpl(
        `Loan length: {{label}} — change it with the buttons above.`,
        ['label'],
      ),
      overDurationCap: tmpl(
        `Loans can currently last at most {{max}} days — pick a shorter length above.`,
        ['max'],
      ),
      post: 'Post offer',
      posting: 'Posting…',
      posted: 'Offer posted',
      postedNext:
        'Your offer is now open. You can change or cancel it under “Your open offers” below until someone takes it — a new offer may have to stay open for a few minutes before it can be cancelled.',
      // #1131 slice D — gasless posting mode.
      modeLabel: 'How to post',
      modeOnchain: 'Post now (network fee)',
      modeGasless: 'Sign only (free)',
      modeOnchainHint:
        'Posts the offer with a transaction. Your funds are set aside in your vault straight away.',
      modeGaslessHint:
        'You only sign a message — no transaction and no network fee. Your funds move only when someone takes the offer.',
      gaslessEscrowNote:
        'Nothing is set aside when you sign. When someone takes the offer, the funds come from your vault’s free balance at that moment. Cancelling later does need a transaction, with a network fee.',
      gaslessNeedsIndexer:
        'Signing only needs the offer-book service, which isn’t set up right now. “Post now” still works.',
      // #1145 round-2 — signed lender orders carry a single collateral
      // requirement, so partial slices can’t keep the contract’s
      // constant collateral-to-principal ratio; only a full fill can
      // consume them. Shown as the fill-mode note (and the disabled
      // Partial chip’s tooltip) in gasless lender mode.
      gaslessLenderAonNote:
        'A signed lend offer can only be taken all at once, as one whole loan. To let people take it in parts, choose “Post now” instead.',
      gaslessPost: 'Sign and post',
      gaslessPosting: 'Signing…',
      gaslessConsentRequired:
        'Review and accept the risk disclosures and terms first — for a gasless order, your signature is what records that consent.',
      gaslessIlliquid:
        'One of these tokens has no usable price or too little trading right now, so an order on this pair can’t be signed here. Nothing was signed.',
      gaslessPosted:
        'Signed offer posted — no network fee spent. It becomes a loan when someone takes it.',
      gaslessFundsWarn: tmpl(
        `Heads up: your vault has less than the {{amount}} {{symbol}} this offer needs. If the funds aren’t there when someone takes it, it will fail — add funds to your vault to keep it usable.`,
        ['amount', 'symbol'],
      ),
      gaslessRejected: tmpl(
        `The book rejected this order ({{reason}}). Nothing was posted.`,
        ['reason'],
      ),
      // #3242 — the book's ingest applies the protocol's value floor to the
      // order's smallest amount, since no taker could fill it directly.
      gaslessBelowFloor:
        'This order is smaller than the smallest offer the protocol accepts in this token, so no one could take it. Nothing was posted. Raise the amount and sign again.',
      // #3327 — the ingest gate refuses an order below the signer's
      // cancel floor (a cancel-all made earlier).
      gaslessBelowCancelFloor:
        'This order would fall under a cancel-all made from your wallet earlier, so it would be cancelled as soon as it was posted. Nothing was posted. Please sign again.',
      // #4233 — an account signature carrying the set-up call (EIP-6492)
      // from an account with no code on this network yet: the contracts
      // never read that wrapper, so the book refuses it.
      // The account's settings version moved between signing and posting.
      gaslessSettingsChanged:
        'A protection setting of your vault changed after you signed, so this order could not be filled. Nothing was posted. Check your vault’s settings, then sign again.',
      gaslessNotSetUpOnNetwork:
        'This account is not set up on this network yet. Set it up, then post again. Nothing was posted.',
      // #3327 — the fees the review showed are the caps the order signs,
      // so a change between review and signing stops the post.
      feesChanged:
        'The protocol fees changed after you reviewed this order. Nothing was posted. Check the new fees and sign again.',
      gaslessUnavailable:
        'We couldn’t reach the order book right now — the order was NOT posted. Please try again in a moment.',
      // Leg labels interpolated into securityBlocked / securityUnknown
      // (#1360). Display-only — the ticket never matches on these, so
      // localizing them carries no gate-recheck hazard.
      legLoanAsset: 'loan asset',
      legCollateral: 'collateral',
      securityBlocked: tmpl(
        `Posting is held: an independent security check flags the {{leg}} ({{reasons}}).`,
        ['leg', 'reasons'],
      ),
      securityUnknown: tmpl(
        `Posting is held until the independent security check for the {{leg}} succeeds.`,
        ['leg'],
      ),
      // UX-009 — the FIRST unmet gate, shown under the disabled Post
      // button so the greyed state always says why (the ticket has no
      // review checklist like the guided flow's).
      blockNetwork: 'Switch to a supported network to post.',
      blockNoMarket: 'Pick a market in the header first.',
      blockAmount: 'Enter the amount above.',
      blockRate: 'Enter a rate between 0 and 100%.',
      blockCollateral: 'Enter the collateral amount above.',
      blockLoading: 'Loading market details — one moment.',
      blockConsent: 'Review and accept the risk terms above to post.',
      blockGaslessService:
        'Signing only needs the offer-book service, which isn’t available right now — choose “Post now” instead.',
      // UX-016 — consent auto-clears whenever a term changes; say so
      // beside the cleared box so the un-tick doesn't read as a bug.
      consentRecheck: 'Terms changed — please re-confirm.',
      // UX-027 — Max chip + a fee/commitment summary before consent.
      max: 'Max',
      feePreviewTitle: 'What this costs and sets aside',
      setAsideNow: tmpl(
        `Set aside now: {{amount}} {{symbol}}.`,
        ['amount', 'symbol'],
      ),
      commitAtFill: tmpl(
        `{{amount}} {{symbol}} — taken from your vault only when someone takes the offer.`,
        ['amount', 'symbol'],
      ),
      lockNow: tmpl(
        `Locked now as collateral: {{amount}} {{symbol}}.`,
        ['amount', 'symbol'],
      ),
      lockAtFill: tmpl(
        `{{amount}} {{symbol}} collateral — locked only when someone takes the offer.`,
        ['amount', 'symbol'],
      ),
      netYield: tmpl(
        `If someone takes the offer and the loan is repaid, you earn about {{net}}% a year after the {{feePct}}% protocol fee on your interest.`,
        ['net', 'feePct'],
      ),
      lifNote: tmpl(
        `Starting fee: {{feePct}}% of the loan amount (about {{amount}} {{symbol}}), charged when the loan starts.`,
        ['feePct', 'amount', 'symbol'],
      ),
      // #3327 — a gasless order signs these fees as its caps.
      feeCapNote: tmpl(
        `Your signed order fills only while the protocol fees stay at or below these: {{interestPct}}% of interest and {{startPct}}% to start a loan. If either rises, no one can take it while it stays higher, but it becomes takeable again if the fee comes back down. To stop the order for good, cancel it.`,
        ['interestPct', 'startPct'],
      ),
    },
    orders: {
      loading: 'Loading your open orders…',
      tab: 'Your open offers',
      empty: 'You have no open offers. Post one with the form above.',
      // Partial-fill row sub-line + fill-bar tooltip.
      fillSummary: tmpl(
        ' · taken {{filled}} ({{pct}}) · {{remaining}} left',
        ['filled', 'pct', 'remaining'],
      ),
      filledTooltip: tmpl('{{pct}} taken', ['pct']),
      unavailable: 'We couldn’t load your open offers right now.',
      heldNotCreated: 'Managed by the holder of its position',
      holderUnread: 'Who may change it could not be read',
      cancel: 'Cancel',
      cancelling: 'Cancelling…',
      cancelCooldown: tmpl(
        `You can cancel in {{secs}}s — a new offer has to stay open for a short moment first.`,
        ['secs'],
      ),
      amend: 'Change',
      amendTitle: 'Change this offer in one transaction — it keeps its place.',
      amendLoadFailed:
        'We couldn’t read this offer’s live values, and amending must start from them. Please try again.',
      // Shown while the amend form reads the offer's current values.
      readingValues: 'Reading the offer’s live values…',
      // Unit hint on the rate / rate-max amend inputs.
      rateUnit: 'stored in hundredths of a percent',
      // The amend form's dismiss button.
      close: 'Close',
      amendMinAmount: 'Smallest amount',
      amendMaxAmount: 'Largest amount',
      amendAmountAon: 'Amount (taken all at once)',
      amendRate: 'Yearly rate (%)',
      amendRateMax: 'Highest yearly rate (%)',
      amendCollateral: 'Collateral',
      amendCollateralMax: 'Most collateral',
      amendNoChange: 'Nothing changed yet.',
      amendMalformed:
        'Enter plain decimal numbers only — digits with an optional decimal point.',
      amendInvalid: 'Each smallest value must be at or below its largest, and no largest value can go below what has already been taken.',
      amendPositive: 'Amounts and collateral must be greater than zero.',
      amendGrowNote: tmpl(
        `Making this offer bigger sets aside {{amount}} {{symbol}} more from your wallet — approve the token first.`,
        ['amount', 'symbol'],
      ),
      amendAllowanceLost:
        'The token approval for this grow is no longer sufficient — nothing was changed. Please approve again.',
      approveFirst: 'Approve first',
      approving: 'Approving…',
      save: 'Save changes',
      saving: 'Amending…',
      amended: 'Offer changed.',
      // #1131 slice D — the wallet's own gasless signed orders.
      signedTitle: 'Your signed offers (this pair and loan length)',
      signedNote:
        'Offers you posted by signing only, for the pair and loan length selected above. Signed offers for another pair or loan length are not shown — switch them above to manage those.',
      signedCancel: 'Cancel (network fee)',
      signedCancelling: 'Cancelling…',
      signedCancelNote:
        'Posting was free, but cancelling needs a transaction with a network fee: it is the only way to withdraw a signature the offer book already holds.',
      signedCancelled: 'Signed offer cancelled.',
      // #1247 PAG-011 — the wallet-scoped book read is still capped
      // per side; never let a clipped page read as the full set.
      signedTruncated:
        'You have more signed offers for this pair than we can list at once — this is not all of them.',
      signedUnreadable:
        'Some of your signed offers for this pair are in a form this version of the app can’t read, so they are not listed here.',
      // #3411 — the maker's own order while the offer book re-checks it.
      signedReplayPending:
        'The offer-book service is re-checking this offer against the blockchain, so it is not shown to others for now and the amount above may already have been taken. It can still be taken by anyone holding its signature, so you can still cancel it.',
    },
    positions: {
      loading: 'Loading your positions…',
      tab: 'Positions',
      empty: 'No open positions in this wallet.',
      unavailable: 'We couldn’t load your positions right now.',
      health: 'Health',
      notPriced: 'No auto-liquidation',
      manage: 'Manage',
      allPositions: 'All positions →',
      // Row sub-line: remaining-days and partial-repay marker. "d" is the
      // day-unit abbreviation and stays put; the surrounding words move.
      daysLeft: tmpl('{{days}}d left', ['days']),
      daysOverdue: tmpl('{{days}}d overdue', ['days']),
      partialRepayOk: ' · partial repay OK',
    },
  },

  // #1355 — the Full VPFI fee-entitlement tariff surface. Copy rules
  // (RL-6 §A.4 + rev-15 frozen wording): Full is a FEE-DISCOUNT
  // mechanism, described as deterministic bookkeeping over fees — never
  // yield, income, or a VPFI purchase/price; it NEVER waives the asset
  // fees (dual-fee honesty); and the tariff is non-refundable, priced
  // on the full term at open.
  tariff: {
    // ── The opt-in control on accept / fill review screens ──
    optInTitle: 'Full VPFI tariff (optional)',
    optInLabel:
      'Pay this loan’s Full VPFI tariff from my Vaipakam Vault for a deeper discount on my own side’s fees.',
    quoteLine: tmpl(
      'Current tariff quote: {{amount}} VPFI — non-refundable, priced on the loan’s full term.',
      ['amount'],
    ),
    quoteLoading: 'Fetching the tariff quote…',
    quoteUnavailable:
      'This loan’s tariff can’t be quoted right now, so the Full option isn’t available for it.',
    fullUnavailableNow:
      'The Full option isn’t available for this loan right now — it can’t complete at open, so it can’t be authorized.',
    engagedUnavailableHint:
      'To continue, untick the option above — the acceptance then proceeds without it — or try again once it’s available.',
    creatorFullBlocked:
      'This offer carries its creator’s Full tariff commitment, which can’t complete right now, so the acceptance would be rejected by the blockchain. Try again later or choose another offer.',
    saleDisclosureChecking: 'Checking this position’s fee records…',
    saleDisclosureFailed:
      'We couldn’t read this position’s fee records right now — the sale options return once the check succeeds.',
    dualFeeNote:
      'Full never replaces the normal fees — the loan’s asset fees still apply in full. Paying the tariff adds an extra 10% discount on your own side’s fees, on top of any vault-holding discount, up to the overall 50% cap.',
    nonRefundNote:
      'The tariff is priced on the loan’s full term when it opens and is not refunded if the loan closes early.',
    maxCStarLabel: 'Highest tariff I authorize (VPFI)',
    maxCStarHelp:
      'The exact tariff is re-priced at the moment the loan opens; it can never exceed this ceiling. Set it a little above the quote so a small move between now and then doesn’t block you.',
    ceilingOvertaken: tmpl(
      'The live tariff quote is now {{quote}} VPFI — above the {{ceiling}} VPFI ceiling you authorized. Opening the loan now would not give you the Full tariff: it would be rejected, or opened without Full if you allowed that below. Raise the ceiling to keep the Full tariff, or untick the option to open without it.',
      ['quote', 'ceiling'],
    ),
    raiseCeiling: tmpl('Raise my ceiling to {{ceiling}} VPFI', ['ceiling']),
    // #1949 — the MAKER of a signed order authorizes the tariff for fills
    // that happen later, priced at each fill.
    makerCeilingBelowQuote: tmpl(
      'The live tariff quote for this order’s full size is {{quote}} VPFI — above the {{ceiling}} VPFI ceiling you are about to sign. A fill priced above your ceiling can’t charge the Full tariff, so it would be rejected, or filled without Full if you allowed that below. Smaller partial fills may still price under it. You can post this either way: what counts is the quote when a fill actually happens, and it may fall back.',
      ['quote', 'ceiling'],
    ),
    makerSignedNote:
      'This choice is signed into your order, so it can’t be changed after you post it — cancel and post again to change it. Each fill is charged its own tariff when it happens, never more than that fill’s share of your ceiling.',
    armedCeilingBelowQuote: tmpl(
      'The live tariff quote for the largest fill still possible on this offer is {{quote}} VPFI — above the {{ceiling}} VPFI ceiling you are about to authorize. A fill priced above your ceiling can’t charge the Full tariff, so it would be rejected, or opened without Full if you allowed that below. Smaller partial fills may still price under it. You can save this either way: what counts is the quote when a fill actually happens, and it may fall back.',
      ['quote', 'ceiling'],
    ),
    ceilingOvertakenSubmit:
      'The live tariff quote has risen above the ceiling you authorized, so this acceptance would not give you the Full tariff. Raise the ceiling on the option above, or untick it to open the loan without the Full tariff.',
    maxCStarRequired:
      'Set the highest tariff you authorize (in VPFI) before opting in — a Full opt-in without a ceiling can’t be signed.',
    balanceShort: tmpl(
      'Your vault holds {{balance}} VPFI free — below the {{needed}} VPFI quote, so the Full opt-in would fail when the loan opens.',
      ['balance', 'needed'],
    ),
    downgradeLabel: 'If the Full tariff can’t complete, open the loan without it',
    downgradeHelpAllow:
      'If the tariff can’t be charged when the loan opens (above your ceiling, vault balance short, or the option switched off), the loan still opens — without Full, and without charging any tariff.',
    downgradeHelpStrict:
      'If the tariff can’t be charged when the loan opens, the whole acceptance is rejected and nothing moves. Tick the box above if you’d rather the loan open without Full in that case.',
    // ── Maker-side control on standing offers ──
    armButton: 'Full tariff',
    armTitle: 'Full VPFI tariff on this offer',
    makerNote:
      'While this is on, an accepted fill opens the loan with your Full opt-in: the tariff is charged from your vault at that moment, within your ceiling, for a deeper discount on your own side’s fees.',
    armEnableLabel: 'Opt this offer into the Full tariff',
    makerLenderMatchCaveat:
      'On a lending offer, your Full opt-in applies when someone accepts your offer directly. A matched fill from the order book currently opens without it — your vault is not charged there and no deeper discount applies to that loan.',
    armDarkNote:
      'The Full tariff option is currently switched off protocol-wide. You can clear an existing opt-in here; new opt-ins are unavailable until it is switched on.',
    armSave: 'Save',
    armSaving: 'Saving…',
    armSaved: 'Saved — the offer now carries your Full opt-in.',
    armClearedSaved: 'Saved — the offer no longer carries a Full opt-in.',
    // ── Loan Details / Claim Center display ──
    sectionTitle: 'VPFI fee modes on this loan',
    borrowerModeLabel: 'Borrower',
    lenderModeLabel: 'Lender',
    modeNone: 'standard fees',
    modeHold: 'vault-holding discount',
    modeFull: 'Full tariff paid',
    tariffPaidLine: tmpl('{{amount}} VPFI tariff absorbed', ['amount']),
    precloseNoRefundWarn:
      'This loan carries a paid Full tariff. It was priced on the full term when the loan opened and is not refunded on an early close.',
    precloseMaybePaidWarn:
      'We couldn’t read what was paid when this loan opened. If a Full tariff was paid, it is not refunded on an early close.',
    lenderPlanEnded: tmpl(
      'the Full tariff paid at the start ({{amount}} VPFI) covered the first term; it ended when the loan was extended',
      ['amount'],
    ),
    lenderPaidUnread: 'we couldn’t read whether a Full tariff was paid when the loan opened',
    nftTravelNote:
      'The lender’s Full fee mode is tied to the position itself — it travels with the position NFT to a buyer of this position.',
  },

  vpfi: {
    nothing: 'Nothing.',
    // Interpolated receipt / hint lines (extracted from Vpfi.tsx inline
    // templates so they translate).
    depositYouLock: tmpl(
      '{{amt}} moves from your wallet into your Vaipakam Vault.',
      ['amt'],
    ),
    depositProtectionUnknown: 'We couldn’t read this account’s protection settings, so adding to it is off until we can tell whether this wallet may fund it.',
    depositRetired: tmpl(
      'This account was moved to a new wallet, so this wallet can’t add to it. It is now managed by {{controller}}.',
      ['controller'],
    ),
    checkingAvailability: tmpl('Checking VPFI availability on {{chain}}…', ['chain']),
    availabilityCheckFailed: tmpl(
      'We couldn’t check VPFI availability on {{chain}} right now. Please try again in a moment.',
      ['chain'],
    ),
    walletBalanceHint: tmpl('In your wallet: {{amount}} VPFI', ['amount']),
    withdrawableHint: tmpl(
      'Withdrawable now: {{free}} VPFI of {{vault}} in your vault',
      ['free', 'vault'],
    ),
    receiptDeposit: {
      youReceive: 'Nothing now — a growing fee discount on eligible loans over time.',
      youCanLose: 'Nothing — free VPFI in your vault stays withdrawable.',
      fees: 'No Vaipakam fee for adding VPFI to your vault.',
      whenThisEnds: 'You can ask to withdraw your free VPFI at any time. It is paid at once, unless your protection delay or the platform’s withdrawal limit makes it wait.',
    },
    receiptWithdraw: {
      youCanLoseLead: 'Future fee discounts —',
      fees: 'No Vaipakam fee on withdrawals.',
      whenThisEnds: 'Immediately — your remaining balance keeps earning discount history.',
    },
    depositDone: 'VPFI added. Your discount history starts building from now.',
    optOutSyncFailed: 'Your opt-out is saved on this network, but syncing it to other networks didn’t go through — it will sync with your next VPFI action, or try toggling again.',
    educationTitle: 'How the discount works',
    // UX3-003 — the discount is three separate checks (CLAUDE.md "VPFI Fee
    // Discounts"): a minimum continuous-holding period, a recency-weighted
    // average over a governance-set window (14–30 days, default 30), and a
    // clamp to the lowest tier reached over the current holding's own
    // history (capped at 30 days). The average and the clamp are two
    // DIFFERENT look-backs — never describe one in the other's window. The
    // clamp is why a top-up does not raise the discount straight away.
    educationBody:
      'Keep VPFI in your Vaipakam Vault and the protocol fee on eligible loans gets smaller. Three checks set your discount. First, you need to have kept VPFI in your vault without a break for a few days. Second, your average balance over the past few weeks sets the level, and recent days can count more. Third, the level can never be higher than the lowest your balance has been since you started holding, looking back up to 30 days. That third check is why adding more VPFI does not raise your discount right away: it rises once the days with a lower balance are outside that look-back.',
    offFeesSuffix: 'off eligible protocol fees',
    noSellNote: 'Vaipakam does not sell VPFI and pays no holding yield — you acquire it on the open market.',
    statusTitle: 'Your discount status',
    inYourVault: 'In your vault',
    inYourWallet: 'In your wallet',
    depositToActivate: ' — add to your vault to activate',
    activeDiscount: 'Active discount',
    noneRightNow: 'None right now',
    tierWhy: 'Why',
    countedForDiscount: 'Counted for the discount',
    withdrawableNow: 'Can be withdrawn now',
    notRead: 'We couldn’t read this right now',
    withdrawableUnread:
      'We couldn’t read how much can be withdrawn right now, so no withdrawal is offered. Please try again in a moment.',
    // Why the discount is what it is. The average and the look-back are two
    // separate rules with their own windows: never word one with the other's.
    tierReason: {
      noDiscount: 'no discount',
      discountOf: tmpl('{{discount}} off', ['discount']),
      tierNumber: tmpl('the discount of tier {{tier}}', ['tier']),
      consentOff: 'The switch below is off, so no discount applies to your fees.',
      consentOffNone:
        'The switch below is off, so no discount applies to your fees. With it on, none would apply right now either.',
      consentOffWould: tmpl(
        'The switch below is off, so no discount applies to your fees. With it on, {{rate}} off would apply now.',
        ['rate'],
      ),
      mirror:
        'This network applies the discount last sent from VPFI’s home network. The holding rules are worked out there, so adding VPFI here doesn’t change it.',
      noHolding: tmpl(
        'Your counted VPFI would give {{counted}}, but the start of your current holding isn’t recorded yet, so it doesn’t apply until it is.',
        ['counted'],
      ),
      tooYoung: tmpl(
        'Your counted VPFI would give {{counted}}, but your current holding began {{since}}. No discount applies until it has lasted, without falling to zero, until {{ends}}. From then the other holding rules decide.',
        ['counted', 'since', 'ends'],
      ),
      average: tmpl(
        'Your counted VPFI would give {{counted}}, but the weighted average of your holding over the recent window only reaches {{reached}}.',
        ['counted', 'reached'],
      ),
      lookback: tmpl(
        'Your counted VPFI would give {{counted}}, but in the look-back over your current holding it fell to {{lowest}}, and the discount never exceeds the lowest one held then.',
        ['counted', 'lowest'],
      ),
      heldDown: tmpl('Your counted VPFI would give {{counted}}, but the holding rules keep it lower for now.', [
        'counted',
      ]),
      unread: 'We couldn’t read why this discount applies right now.',
    },
    // UX3-002 — tier bands in plain words, with the contract's boundary
    // rules: Tiers 1–2 exclude their upper threshold, Tier 3 INCLUDES it,
    // Tier 4 starts strictly above it.
    tierBandUpTo: tmpl('{{min}} to under {{max}} VPFI', ['min', 'max']),
    tierBandThrough: tmpl('{{min}} to {{max}} VPFI', ['min', 'max']),
    tierBandAbove: tmpl('More than {{min}} VPFI', ['min']),
    consentToggle: 'Use my vaulted VPFI for fee discounts',
    consentToggleSub: 'Without this, holding VPFI gives no discount.',
    switchToChange: 'Switch to a supported network to change this.',
    vaultActionLabel: 'Vault action',
    deposit: 'Add to vault',
    withdraw: 'Withdraw',
    amountLabelDeposit: 'VPFI to move into your vault',
    amountLabelWithdraw: 'VPFI to withdraw',
    max: 'Max',
    overMaxHint: ' — that’s more than you have.',
    reviewDeposit: 'Review amount to add',
    reviewWithdraw: 'Review withdraw',
    phaseApproving: 'Approving VPFI…',
    phasePermitting: 'Signing the permission… — free, no gas',
    phaseSubmitting: 'Submitting…',
    phaseWaiting: 'Waiting for wallet…',
    depositCta: 'Add VPFI to your vault',
    withdrawCta: 'Withdraw VPFI',
    title: 'VPFI discounts',
    optional:
      'Optional: hold VPFI in your vault to reduce protocol fees on eligible loans. You never need VPFI to use Vaipakam.',
    noGasDiscount: 'Your VPFI discount does not reduce network gas.',
    withdrawWarning: 'Withdrawing VPFI can lower future fee discounts.',
    // UX-035 — the below-first-threshold band, stated so a small holder
    // isn't left guessing. The threshold is admin-tunable, so the note
    // is derived from the LIVE first tier threshold (Codex #1175) rather
    // than a hardcoded number that could contradict the table above.
    belowMinNote: tmpl(
      `Holding under {{floor}} VPFI earns no fee discount.`,
      ['floor'],
    ),
    // #2812 r3 — the tier table could not be read on this network (no
    // indexer snapshot, and the configuration read failed or answered in
    // another shape). No figures are shown in its place: a default set
    // would read as this network's live tiers.
    tierTableUnknown:
      'The discount tiers can’t be read from this network right now, so none are shown here.',
    // Owner decision 2026-11-20: the platform token arrives with the
    // rewards phase, installed on every network together, so no network
    // has it at launch and every fee is charged at its full rate.
    notInstalled: tmpl(
      `The platform token is not installed on {{chain}}. It arrives with the rewards phase, on every network together. Until then no fee discount applies to anyone, and every fee is charged at its full rate. Everything on Vaipakam works without it.`,
      ['chain'],
    ),
    tokenChanged:
      'The VPFI token configuration changed since you reviewed. Nothing was sent. Please check the updated numbers and try again.',
    tokenCheckRetry:
      'We couldn’t confirm the VPFI token just now, so nothing was sent. Please try again in a moment.',
    addToWallet: 'Add VPFI to MetaMask',
    addedToWallet: 'Asked your wallet to track VPFI.',
  },

  // #1247 (PAG-001…008) — the shared list-window affordance. Every
  // chain/indexer-fed list renders a bounded window with this button;
  // the count keeps it honest about what is still unrendered.
  lists: {
    // The label promises what ONE click reveals; when more is still
    // hidden beyond that page, say so (Codex #1265 r1 — "Show 475
    // more" revealing 25 would mislead on exactly the big-list path).
    showMore: tmpl(`Show {{next}} more`, ['next']),
    showMoreHidden: tmpl(`Show {{next}} more ({{total}} hidden)`, ['next', 'total']),
  },

  errors: {
    // #1961 review round 2 — refused at the write, not just at the route.
    // A user can reach a page whose exit controls are exempt and still
    // press something that is not an exit; this says why, in the terms
    // the gate itself uses.
    // Not knowing is not refusing. Covers every state short of a fresh
    // successful answer: never read, still reading, read failed, or too
    // old to trust. Saying "you need to accept the terms" in any of
    // them tells a user they declined something they may well have
    // already accepted (review round 6).
    termsCheckUnavailable:
      'We couldn\u2019t confirm whether Vaipakam\u2019s terms apply to your wallet just now \u2014 give it a moment and try again.',
    // Review round 10 P2: names a GATED destination, not "any other
    // page". Most of the pages a refused user is standing on are
    // exempt \u2014 settings, VPFI, desk, positions, claims, vault \u2014 and
    // exempt pages deliberately never show the prompt, so the old
    // wording could send somebody between four of them and back to the
    // same refusal. Home is gated, so it is the one instruction that
    // always works.
    termsNotAccepted:
      'You need to accept Vaipakam\u2019s terms before doing this. Open the Home page and you\u2019ll be asked once \u2014 repaying, claiming and withdrawing keep working either way.',
    settingsLoosened:
      'A setting that protects your vault was loosened since you last added to it from this browser, so nothing was sent. If you made that change, press the button again to go on. If you did not, stop here and check Protection first.',
    // F-20260703-005 (#988) — say HOW MUCH more whenever the caller can
    // compute the shortfall; the amount-less form is the fallback for
    // sites that can't (e.g. unknown decimals).
    needMore: tmpl(`You need more {{asset}} to continue.`, ['asset']),
    needMoreBy: tmpl(
      `You need about {{shortBy}} more {{asset}} to continue.`,
      ['shortBy', 'asset'],
    ),
    // Fallback name for the {{asset}} slot in needMore(By) when the token's
    // on-chain symbol can't be read (preflights.ts).
    requiredAssetFallback: 'the required asset',
    // #1529 review round 13 — a flow that failed AND could not tidy up
    // the spending approval it had asked for. Two separate things went
    // wrong and the second one leaves the wallet in a state the user has
    // to act on, so it cannot be swallowed behind the first. Appended to
    // the flow's own error rather than replacing it: the original failure
    // is still what they were trying to do.
    approvalCleanupFailed:
      'Also: the spending approval this step asked for could not be put back. Check this token’s approvals in your wallet.',
    // The step stopped before anything used its approval: the wallet is about
    // to ask for one more confirmation, and this says why.
    approvalPuttingBack:
      'Nothing used the approval you gave, so your wallet will now ask you to put it back as it was.',
    // The transaction was sent and its result never arrived. The approval
    // stays, because the transaction may still need it.
    approvalKeptUnconfirmed:
      'The transaction was sent, but its result isn’t known yet, so the approval it needs was left in place. Check the transaction in your wallet before you try again.',
    partialOverPrincipal:
      'That covers the loan’s whole remaining amount. Use “Repay this loan” instead — it settles the loan properly and releases your collateral.',
    notAToken:
      'That address doesn’t look like a token on this network. Double-check it or pick a suggested asset.',
    // #1645 — what `OfferPreviewFacet.previewAccept` answers, in words.
    // The contract prescribes the wording for several of these because
    // the obvious phrasing sends the reader somewhere that cannot help
    // them; those notes are repeated on the entries that carry them.
    // Read `src/contracts/acceptErrors.ts` before rewording any of it.
    acceptBlocked: {
      alreadyAccepted:
        'Someone has already taken this offer. Nothing was sent — refresh to see what’s still open.',
      // Compliance wording follows the catalog's existing convention
      // ("compliance-flagged", not the oracle's name). Close-outs stay
      // available for a flagged wallet, which is the part worth saying:
      // it is the difference between "blocked" and "stuck".
      flaggedAcceptor:
        'Your wallet is compliance-flagged, so new positions are blocked. Existing loans can still be repaid or closed.',
      flaggedCreator:
        'The wallet that created this offer is compliance-flagged, so it can’t be taken. Nothing was sent.',
      flaggedHolder:
        'The wallet that holds this offer’s position token is compliance-flagged, so it can’t be taken. Nothing was sent.',
      assetPaused:
        'One of this offer’s assets is paused by the protocol right now, so the transaction would be rejected. Nothing was sent.',
      // Shown only on deploys with country-pair trading rules enabled
      // (never on this retail deploy, where the check is unconditional).
      countryBlocked:
        'This deployment’s trading rules don’t allow these two wallets to trade with each other. Nothing was sent.',
      // The CREATOR's consent, not the reader's. `previewAccept` checks
      // only `offer.creatorRiskAndTermsConsent` — the acceptor's own
      // consent travels inside the accept call, so the preview cannot
      // see it and deliberately does not test it. Telling the reader to
      // give consent would send them to fix something that is not theirs
      // and is already given.
      consentRequired:
        'The wallet that created this offer hasn’t recorded the risk-and-terms agreement the protocol requires, so it can’t be taken. Nothing was sent.',
      // Shown only on deploys with tiered identity verification enforced
      // (never on this retail deploy, where enforcement is off).
      kycBlocked:
        'This deployment’s identity-verification rules don’t cover one side of this offer at this value. Nothing was sent.',
      expired:
        'This offer has expired and can’t be revived. The creator would need to post a new one.',
      partiallyFilled:
        'This offer is partly filled, so it can only be advanced by matching — not taken directly. Nothing was sent.',
      cancelled: 'This offer has been cancelled. Nothing was sent.',
      saleLoanNotActive:
        'The loan this position was sold against has already closed, so the position no longer exists. Nothing was sent.',
      // The buyer here is the linked loan's CURRENT borrower — a
      // different case from taking your own offer, and worth naming
      // precisely so they don't go looking for a mistake in the listing.
      saleSelfBuy:
        'You’re the borrower of the loan this position lends against, so you can’t buy the lender’s side of your own debt. Nothing was sent.',
      saleLoanPastMaturity:
        'The loan behind this position has passed its due date, so the position can’t change hands now. Nothing was sent.',
      // NO figure is quoted, deliberately: `previewAccept` returns no
      // health values, and a number this call never measured would be
      // worse than none. See the header note in acceptErrors.ts.
      saleBelowFloor:
        'This position no longer meets the safety margin its sale required, so buying it would be rejected. Nothing was sent.',
      // Must NOT read as a health shortfall — this code is every
      // non-floor admission refusal, including one the protocol could
      // not measure at all.
      saleAdmissionBlocked:
        'This position doesn’t currently meet the protocol’s conditions for changing hands. Nothing was sent.',
      // Contract directive: blame the LISTING, never the buyer's terms.
      // They signed the listing faithfully; re-signing reproduces the
      // same out-of-date vehicle, so the only useful next step is the
      // seller's.
      saleListingStale:
        'This listing is out of date — it no longer matches the position it sells, so the sale was refused before anything moved. You did nothing wrong here; the seller needs to list it again.',
      // Contract directive: no listing-, offer- or buyer-specific
      // reason. While the protocol is paused none of them are
      // actionable, relisting included.
      protocolPaused:
        'The protocol is paused right now, so no positions can be opened or taken. Nothing was sent — try again once it resumes.',
      selfTrade:
        'This is your own offer, so you can’t take it. Cancel it instead if you want it off the book.',
      // #2407 — a refinance request can be taken only if it is its loan's
      // recorded request and no early-close offset is open on that loan.
      refinanceUntakeable:
        'This refinance request can’t be taken right now — either it isn’t the request the protocol has on record for its loan (an older one, or one the borrower replaced), or the borrower has an early-close offset open on the loan. Nothing was sent.',
      // #3025 — loan creation re-runs the cadence rule, and the switch, the
      // threshold or a leg's liquidity moved since the offer was posted.
      cadenceNotAdmitted:
        'This offer’s interest-payment schedule isn’t allowed on these terms any more: the periodic-interest settings, the size threshold or an asset’s market status changed after it was posted. Its creator needs to cancel it and post it again. Nothing was sent.',
      // #3358 — the offer's price-move guard: the pair moved past the
      // creator's limit, is not calm against the hourly checkpoints, or a
      // price or checkpoint is missing. One sentence covers all four, since
      // each means the same thing to the taker: not now.
      priceGuardRefused:
        'The creator of this offer limited how far the price may move before it is taken. The price has moved past that limit, or it is moving too fast (or can’t be read) to check right now, so the offer can’t be taken. Nothing was sent.',
      // #3443 — an offer can be taken only once its terms have stood the
      // minimum age (a few seconds); this clears by itself.
      termsTooFresh:
        'This offer was posted or changed a few seconds ago, and an offer can be taken only once its terms have stood for a few seconds. Try again shortly. Nothing was sent.',
      // #3328 — a collection offer lends against any one token of a
      // collection; each fill opens one loan through the collection-offer
      // route, so the direct accept refuses it. This app has no fill for it,
      // and the copy says so rather than pointing at a button that is not here.
      collectionParent:
        'This is a collection offer. It lends against one token of a collection per loan, and it can be taken only through the protocol’s collection-offer fill, which this app does not offer yet, not by accepting it directly. Nothing was sent.',
      // #3734 — a party to the loan (the taker, or the offer's maker) has
      // not accepted the Terms of Service in force on this network. The
      // preview does not say which, so the copy names both cases.
      termsNotAccepted:
        'This offer can’t be taken right now: one side has not accepted the Terms of Service in force on this network. If it’s you, accept the Terms and try again. If it’s the offer’s creator, the offer can be taken once they accept. Nothing was sent.',
      // #3635 A — a rate-linked offer: its link cannot be used now (the
      // reference is unreadable for the term, or the market is unusual for a
      // term over 30 days), or the linked bound crossed its typed limit.
      rateReferenceUnavailable:
        'This offer’s rate follows the market reference, and that reference can’t be read for this loan’s term right now, so the offer can’t be taken. It may clear later. Nothing was sent.',
      rateReferenceUnusual:
        'This offer’s rate follows the market reference, and the market is unusual right now, so an offer for a term over 30 days can’t be taken. It may clear later. Nothing was sent.',
      rateRangeEmpty:
        'This offer’s rate follows the market reference, which has moved past the offer’s own rate limit, so no rate is acceptable right now. It may clear later. Nothing was sent.',
      // #3864 — the network is closing: no new position may open on it,
      // whatever either side's Terms standing. Open loans run to their end.
      networkClosing:
        'This offer can’t be taken right now: this network is closing, so no new loan may start on it. Loans already open run to their own end, and repaying, claiming and withdrawing keep working. Nothing was sent.',
      takeoverOffer:
        'This request is reserved for taking over a named loan, so it can’t be accepted or matched. Nothing was sent.',
      // #4164 — the platform's exposure limit for the collateral asset.
      exposureLimitReached:
        'This offer can’t be taken right now: its collateral would take the total pledged in that asset past the platform’s limit for it. The room can come back as loans in that asset close or as the asset proves deeper markets. Nothing was sent.',
      // #4399 — the asset's pledged total is short; new loans in it are
      // stopped until a correction.
      pledgeRecordShort:
        'This offer can’t be taken right now: new loans against this collateral asset are stopped until the platform’s record of the total pledged in it is corrected. Loans already open are not affected. Nothing was sent.',
      // #4475 — the collateral's opening stamp is outside the bound the
      // borrower's offer carries; loan creation would refuse it.
      openingStampOutsideBound:
        'The collateral’s liquidation line or discount is now outside the limit the borrower set on this request, so the loan would not open. Nothing was sent.',
      lendingLimitReached:
        'This offer can’t be taken right now: the loan would take the total owed in the asset being lent past the platform’s limit for that asset. Room comes back as loans in it are repaid or as the asset proves deeper markets. Nothing was sent.',
      assetsNotAsAgreed:
        'This offer can’t be taken right now: how easily one of its assets can be sold has changed since the offer was made, or that asset’s price can’t be relied on at the moment. Its maker has to post it again on today’s terms if this lasts. Nothing was sent.',
      saleCannotComplete:
        'This position can’t be bought as it is listed: it has changed since it was listed, or the sale no longer meets the seller’s own limits. The seller has to list it again. Nothing was sent.',
      payeeHasNoVault:
        'This offer can’t be taken yet: the wallet that holds it now has no vault, and the loan’s money can only go into a vault. Anyone can make that vault for them; after that the offer can be taken. Nothing was sent.',
      // A refusal we have no words for — the app can be older than the
      // deployment it is talking to, and this vocabulary grows by
      // appending. Says only what is certainly true.
      unknown:
        'The protocol won’t accept this offer right now. Nothing was sent — refresh and try again, or check back shortly.',
    },
    // Pre-submit guard errors (thrown by the contract hooks when a
    // precondition the UI normally enforces is somehow unmet). Routed
    // through the catalog so they translate wherever a flow surfaces
    // err.message raw rather than through submitErrorText.
    walletConnectFirst: 'Connect a wallet on a supported network first.',
    walletNotConnected: 'Wallet not connected',
    walletClientUnavailable: 'Wallet client not available',
    publicClientUnavailable: 'Public client not available',
    noRpcClient: 'No RPC client for the active chain.',
    txRejected: 'You cancelled in your wallet. Nothing was sent.',
    txFailed:
      'The transaction didn’t go through. Nothing was taken beyond network gas. Please try again.',
    sanctionsBlocked:
      'This wallet is flagged by Vaipakam’s sanctions screen, so new positions and payouts are blocked. Nothing was sent. Repaying and closing existing positions stays open.',
    openingBlocked:
      'This wallet is flagged by Vaipakam’s sanctions screen, so new positions are blocked. Nothing was sent. Repaying and closing existing positions stays open.',
    openingScreenUnavailable:
      'Vaipakam’s sanctions screen can’t be read right now, and no new position can be opened until it can. Nothing was sent. Repaying and closing existing positions stays open. Please try again later.',
    sanctionsCheckRetry:
      'We couldn’t run the compliance check just now — nothing was sent. Please try again in a moment.',
    checkRetry:
      'We couldn’t verify this on-chain just now — nothing was sent. Please try again in a moment.',
    assetPaused:
      'One of this deal’s assets is temporarily paused by the protocol, so this action can’t go through right now. Nothing was sent — please try again later.',
    positionMoved:
      'This position is no longer held by the connected wallet (it may have been transferred or already claimed). Nothing was sent — refresh to see the current state.',
    accountManagedElsewhere: tmpl(
      'This account was moved to a new wallet, so this wallet can no longer act on its positions. {{manager}} manages the account now and can.',
      ['manager'],
    ),
    collateralTokenChanged:
      'This loan’s collateral token changed while the page was open. Nothing was sent. Check the figures and enter the amount again.',
    pastGrace:
      'This loan is past its due date and grace window, so repayment is closed on the blockchain — the default process applies now. Nothing was sent.',
    partialPastGrace:
      'This loan’s grace period has ended, so it now takes only the whole debt, not a part of it. Nothing was sent.',
    loanAlreadySettled:
      'This loan looks already settled on-chain — nothing was sent. Refresh in a moment to see its final state.',
    nothingToClaim:
      'There’s nothing for this side to claim on the blockchain right now — the payout may be zero or already collected. Nothing was sent.',
    preclosePastGrace:
      'This loan is past its due date and grace window, so closing early is no longer possible — nothing was sent. The default process applies now.',
    refinancePastGrace:
      'This loan is past its due date and grace window, so it can no longer be refinanced — nothing was sent. The default process applies now.',
    saleListingMatured:
      'This loan is past its due date, so the position can no longer be listed for sale — nothing was sent.',
    saleListingTooCloseToMaturity:
      'This loan is less than an hour from its due date — too close for a listing to stand its minimum window, so it can no longer be listed for sale. Nothing was sent; the normal claim at maturity is unaffected.',
    saleRelistCooldownActive: tmpl(
      'A listing on this loan ended recently, and listing again is paused for the borrower’s one-day action window. This position can be listed again after {{time}}. Nothing was sent.',
      ['time'],
    ),
    refinanceNotOriginalBorrower:
      'This position changed hands since the loan began, so its collateral can’t carry over into a refinance — nothing was sent. Repaying or closing early stays available.',
    lenderBlockedPartial:
      'The lender’s wallet can’t receive a direct partial payment right now (compliance flag). Repaying the loan in full stays open — that path holds the funds for a screened claim instead.',
  },

  fees: {
    // Fee percentages come from the LIVE protocol config
    // (data/fees.ts) — governance can retune them, and the receipt a
    // user signs against must quote the deployed values.
    borrowerLIF: tmpl(
      `Vaipakam charges a {{pct}} loan initiation fee on the borrowed amount.`,
      ['pct'],
    ),
    lenderYieldFee: tmpl(
      `Vaipakam keeps {{pct}} of the interest you earn.`,
      ['pct'],
    ),
    lenderRentalFee: tmpl(
      `Vaipakam keeps {{pct}} of the rental fees you earn.`,
      ['pct'],
    ),
    // The late-fee ladder tracks contract CONSTANTS (no governance
    // setter), so a static string is accurate here.
    lateFee:
      'Late repayment adds 1% of the outstanding amount after day one, growing 0.5% per day, capped at 5%.',
    // Help's fee FAQ (question + full answer). Centralised so the lazy
    // live-value card and Help's static-default fallback render the same
    // wording (UX2-008 — the live fee read pulls the Diamond ABI, so it
    // lives in a lazy chunk with a default-value fallback; these strings
    // are ABI-free and shared by both).
    faqQuestion: 'What fees does Vaipakam charge?',
    // #4226 — the opening fee is by the day, so the answer states the rule
    // with its three live settings, never one flat rate.
    faqAnswer: tmpl(
      `Vaipakam charges a loan opening fee on the borrowed amount that depends on the loan’s term: {{firstPct}} for a term of {{firstDays}} days, by the day for a shorter term, and past {{firstDays}} days {{firstPct}} plus {{yearPct}} a year for the days beyond, pro rata. It is never more than {{limitPct}} for each year of the term, by the day. Vaipakam keeps {{yieldPct}} of the interest you earn. Late repayment adds 1% of the outstanding amount after day one, growing 0.5% per day, capped at 5%. Network gas is separate and goes to the blockchain, not to Vaipakam.`,
      ['firstPct', 'firstDays', 'yearPct', 'limitPct', 'yieldPct'],
    ),
    // Non-committal variant for the disconnected /help fallback — the
    // exact loan-initiation and interest-fee percentages are live,
    // governance-tunable config (a wallet-free RPC read pulls the ABI,
    // which /help stays clear of on first paint, UX2-008). Quoting a
    // hardcoded default here could publish a stale rate if governance
    // has retuned it (Codex #1200 r2), so this states the fee STRUCTURE
    // and directs the user to connect for the exact current numbers.
    faqAnswerGeneric:
      'Vaipakam charges a loan initiation fee on the amount borrowed, which grows with the loan’s term, and keeps a share of the interest a lender earns. Late repayment adds 1% of the outstanding amount after day one, growing 0.5% per day, capped at 5%. Network gas is separate and goes to the blockchain, not to Vaipakam. Connect your wallet to see the exact current rates.',
  },

  faucet: {
    title: 'Get test assets',
    lede: 'Mint mock tokens and a test NFT so you can try borrowing, lending, and renting on a test network — no real value, no cost beyond gas.',
    // Shown when someone lands on /faucet on a network without mocks
    // (any mainnet, or a testnet we haven't seeded).
    notTestnetTitle: 'Test assets aren’t available here',
    notTestnetBody: tmpl(
      `The faucet only works on our test networks. You’re on {{chainName}}, which uses real assets — switch to a test network to mint practice tokens.`,
      ['chainName'],
    ),
    // A testnet we support but haven't seeded with faucet assets yet.
    noMocksBody: tmpl(
      `Test assets haven’t been set up on {{chainName}} yet. Try a different test network, or check back soon.`,
      ['chainName'],
    ),
    backHome: 'Back to home',
    testnetNote: tmpl(
      `You’re on {{chainName}}, a test network. These tokens exist only for testing and have no real value.`,
      ['chainName'],
    ),
    switchTitle: tmpl(
      `Switch your wallet to {{chainName}} to mint test assets.`,
      ['chainName'],
    ),
    minting: 'Minting…',
    viewTx: 'View transaction',
    // UX-023 — the mint-success banner carries the next hop so the
    // guided faucet→first-offer path doesn't break after hop one.
    nextSteps: 'Next: put it to work —',
    nextBorrow: 'Borrow against it',
    nextLend: 'Lend it out',
    // NFT mints route to the RENTAL flow, not the ERC-20 lend flow
    // (Codex #1168 r1) — NFTs aren't loan principal here.
    nextRent: 'List it for rent',
    footer:
      'Minted assets land in your wallet. Use “My vault” and the Borrow, Lend, and NFT Rental screens to put them to work.',
    mintedTokens: tmpl(
      `Minted {{units, number}} {{symbol}} to your wallet.`,
      ['units', 'symbol'],
    ),
    // The full token ID matters: the NFT Rental listing form needs the
    // EXACT id, so the success banner shows it whole with a copy button
    // (never truncated — a random 256-bit id can't be retyped).
    mintedNft:
      'Minted a test rental NFT to your wallet. Its token ID — you’ll need it to list the rental:',
    copyTokenId: 'Copy token ID',
    copiedTokenId: 'Copied.',
    // #2023 — this button used to say "Copied." whether or not it had. The
    // id is displayed just above, so naming the failure is enough.
    copyTokenIdFailed: 'Could not copy — select the ID above instead.',
    liquid: {
      title: 'Liquid test token (tLIQ)',
      blurb:
        'Priced by a test oracle, so it behaves like a liquid asset — health factor, liquidation, and refinancing all work with it. Pair it with mWETH (one as the loan, one as collateral) when a flow needs two different liquid tokens.',
      action: tmpl(`Mint {{units, number}} tLIQ`, ['units']),
    },
    liquid2: {
      // Symbol is resolved from the token's live on-chain symbol() (#1103).
      // During the window where the bundled deployment still points this slot
      // at the pre-relabel token (before an operator reruns the mock deploy +
      // deployment sync), the row shows the ACTUAL ticker a click will mint
      // instead of a stale "mUSDC". Until the read resolves (or if it errors)
      // the symbol is `null` and we show a GENERIC label — never asserting a
      // specific ticker we haven't confirmed, which would re-open the exact
      // stale-label window this resolves (Codex #1109 P2).
      title: tmpl(`Mock USD Coin ({{symbol}})`, ['symbol']),
      titleGeneric: 'Mock USD Coin (test stablecoin)',
      blurb:
        'A test USDC priced at $1 by a test oracle — a second, distinct liquid token so you can run a deal where both the loan and the collateral are liquid (with a realistic price spread against tLIQ / mWETH) without pairing a token against itself.',
      action: tmpl(`Mint {{units, number}} {{symbol}}`, ['units', 'symbol']),
      actionGeneric: tmpl(`Mint {{units, number}} test stablecoin`, ['units']),
    },
    mweth: {
      title: 'Mock wrapped ETH (mWETH)',
      blurb:
        'An oracle-priced test token that plays the “wrapped ETH” role in demos. It is NOT real WETH — it mints for free and has no value.',
      action: tmpl(`Mint {{units, number}} mWETH`, ['units']),
    },
    nft2: {
      title: 'Second rentable test NFT (vART)',
      blurb:
        'Another ERC-4907 collection — handy when you want to list one NFT and rent a different one, or run several rentals at once.',
      action: 'Mint a vART NFT',
    },
    addToWallet: tmpl(`Add {{symbol}} to MetaMask`, ['symbol']),
    addedToWallet: 'Asked your wallet to track it.',
    illiquid: {
      title: 'Illiquid test token (tILQ)',
      blurb:
        'No price feed, so it behaves like an illiquid asset — both sides must consent, and default transfers the collateral in kind.',
      action: tmpl(`Mint {{units, number}} tILQ`, ['units']),
    },
    illiquid2: {
      title: 'Second illiquid test token (tILQ2)',
      blurb:
        'Also unpriced. Pair it with tILQ (one as the loan, one as collateral) to try a deal where NEITHER side has a price — both parties must consent, no health factor applies, and default hands the collateral over in kind.',
      action: tmpl(`Mint {{units, number}} tILQ2`, ['units']),
    },
    nft: {
      title: 'Rental test NFT (vRENT)',
      blurb: 'An ERC-4907 rentable NFT for trying the NFT rental flows.',
      action: 'Mint a test NFT',
    },
  },

  // Locale-aware duration / relative-time primitives consumed by
  // lib/format.ts (formatDurationDays / formatTimeAgo). The English
  // one/other forms reproduce the previous hardcoded output exactly;
  // translated bundles get locale-correct plural categories from
  // i18next. Number placeholders use `{{count, number}}` so the count
  // is locale-formatted too.
  units: {
    durationDay: tmpl('{{count, number}} days', ['count'], { one: '1 day' }),
    durationMonth: tmpl('{{count, number}} months', ['count'], { one: '1 month' }),
    durationYear: tmpl('{{count, number}} years', ['count'], { one: '1 year' }),
    // #2808 — the parts of an exact span (how far a pause moved a date),
    // largest first: "2 days 3 hours".
    durationHour: tmpl('{{count, number}} hours', ['count'], { one: '1 hour' }),
    durationMinute: tmpl('{{count, number}} minutes', ['count'], { one: '1 minute' }),
    durationUnderMinute: 'under a minute',
    timeJustNow: 'just now',
    timeMinutesAgo: tmpl('{{count}}m ago', ['count']),
    timeHoursAgo: tmpl('{{count}}h ago', ['count']),
    timeDaysAgo: tmpl('{{count}}d ago', ['count']),
  },
  vault: {
    unreadableCount: tmpl('{{count}} assets', ['count'], { one: 'one asset' }),
    nftCollectionsNote: tmpl(
      'Your vault has received NFTs from {{list}}. That list stays after a token is withdrawn, so the app cannot tell from it what you hold now: enter a collection and token id in the Add or withdraw card to check.',
      ['list'],
    ),
    unreadableWarn: tmpl(
      'We couldn’t read {{assets}} just now ({{list}}) — the list below may be missing balances. This usually clears on the next refresh.',
      ['assets', 'list'],
    ),
    // #2536 — the asset list comes from the wallet's positions, and one
    // of those lists was read from the slower backup source.
    sourcesDegraded:
      'Your loan or offer list was read from the backup source just now, which can trail the chain by a minute or two, so an asset behind a position opened or received very recently may be missing below. It appears once the backup source catches up.',
    sourcesPartial:
      'Part of your offer list could not be read just now, so an asset behind an offer you hold may be missing below, however old that offer is. Try again in a moment.',
    noBalancesInWindow: tmpl(
      'No balances among the first {{count}} tokens checked — widen the scan below to keep looking.',
      ['count'],
    ),
    loading: 'Reading your vault…',
    addressLabel: 'Vault address:',
    // Chain suffix after the vault address ("… on Base Sepolia").
    onChain: tmpl('on {{chain}}', ['chain']),
    noVaultTitle: 'No vault yet',
    emptyTitle: 'Nothing in your vault yet',
    emptyBody: 'Assets appear here when you post offers, open loans, or add VPFI.',
    badgePartlyLocked: 'Partly locked',
    badgeFree: 'Free',
    lockedFreeBreakdown: tmpl('{{locked}} locked · {{free}} free', ['locked', 'free']),
    title: 'My vault',
    lede: 'Your own on-chain account. Only your wallet controls it — Vaipakam never pools user funds.',
    noVaultYet:
      'Your vault is created automatically with your first offer, loan, or the first thing you add to it. Nothing to set up.',
    // UX-023 — both vault empty states point forward instead of
    // dead-ending.
    emptyCta: 'Get started',
    emptyCtaFaucet: 'Get test assets',
    unavailable:
      'We couldn’t read your vault right now. Your funds are unaffected — please try again in a moment.',
    lockedHint:
      'Locked amounts back your open offers, active loans and rentals, or wait in a queued payout. They free up when those close or the payout is paid or cancelled.',
  },

  /** Claim-All batch preview labels (data/claimAll.ts). The pure builder
   *  picks which phrase applies per loan/role/status; these are the
   *  translatable strings it composes into each row's label. */
  claimAll: {
    loanNoun: 'Loan',
    rentalNoun: 'Rental',
    itemLabel: tmpl(`{{noun}} #{{id}} — {{what}}`, ['noun', 'id', 'what']),
    lenderProceeds: 'your proceeds',
    lenderRentalFeesNft: 'fees + your NFT back',
    lenderBasketSlices: 'basket collateral still to collect',
    borrowerBufferBack: 'your buffer back',
    borrowerSurplus: 'surplus after liquidation, if any',
    borrowerResidual: 'residual after the internal match',
    borrowerCollateralBack: 'collateral back',
    rewardsLabel: tmpl(`Interaction rewards — {{amount}} VPFI`, ['amount']),
    vaultVpfiLabel: tmpl(`Vault VPFI — {{amount}} VPFI`, ['amount']),
  },

  /** Plain-language loan-state badge labels (lib/loanState.ts). The pure
   *  module derives which key applies from the indexer row; these are the
   *  translatable strings it resolves to via loanStateLabel(). */
  loanState: {
    repaid: 'Repaid',
    defaulted: 'Defaulted',
    closed: 'Closed',
    beingSettled: 'Being settled',
    pastDue: 'Past due',
    // #2463 follow-up — shown only when the chain says the grace period
    // has ended (`isLoanDefaultable`), never from a client-side clock.
    pastGrace: 'Past grace',
    dueToday: 'Due today',
    dueInDays: tmpl('Due in {{count}} days', ['count'], { one: 'Due in {{count}} day' }),
    // #2808 — the protocol is paused, and a pause moves every open loan's
    // due date later for as long as it lasts, so no date is final yet.
    duePaused: 'Paused — due date moving later',
    // #2808 — the loan-clock dates could not be established for this row;
    // the original date is not shown in their place.
    dueUnknown: 'Due date unknown',
  },

  activity: {
    loading: 'Loading your activity…',
    title: 'Activity',
    lede: 'Everything your wallet has done on Vaipakam, newest first.',
    empty: 'No activity yet. It appears here as you use Vaipakam.',
    // UX2-007 — the empty feed hands over the first move instead of
    // pointing nowhere (the UX-023 forward-CTA pattern).
    emptyCtaBorrow: 'Borrow something',
    emptyCtaLend: 'Lend something',
    unavailable:
      'We couldn’t load your activity right now. Please try again in a moment.',
    truncatedNote:
      'Showing recent activity only — the protocol feed is busy and older events may not be listed.',
    // #1023 (Codex #1287 r1) — a wallet with more loan history than
    // one participation read returns filters against a partial id
    // set, which can drop even RECENT events tied to its oldest
    // loans; say "may be missing", not merely "older not shown".
    participantTruncatedNote:
      'This wallet has more loan history than we can check at once — some events tied to its oldest loans may be missing here.',
    // UX2-007 tail — states the page's recent-only scope without
    // asserting that older events DO exist (which read as an unnecessary
    // hedge for genuinely-new wallets). True whether the wallet is new
    // or has history older than the recent scan window (#1200).
    truncatedEmpty:
      'Nothing of yours in recent protocol activity. This page lists recent activity only, so anything older isn’t shown here.',
    // UX-008 — one substantive sub-line per row.
    plusMore: tmpl(` · +{{n}} more in this transaction`, ['n']),
    // Row context refs — the loan / offer a row belongs to.
    loanRef: tmpl(`Loan #{{loanId}}`, ['loanId']),
    offerRef: tmpl(`Offer #{{offerId}}`, ['offerId']),
    // #2383 r1 — a row's value, stated or disclosed. A known amount whose
    // token details are still loading, or could not be read, is SAID to be
    // there (never dropped), and raw base units are named as base units.
    valueLoading: tmpl(`amount loading ({{token}})`, ['token']),
    valueUnreadable: tmpl(
      `{{amount}} base units of {{token}} (its token details could not be read)`,
      ['amount', 'token'],
    ),
    // An ERC-1155 whose number of copies the record does not carry.
    quantityUnknown: 'number of copies not recorded',
    // The same action moved or offered something not itemised on the row.
    valuePlusUnstated: '+ an amount not itemised here',
    valueNotRecorded: 'Amount not recorded',
    // A lender claim's event names only the claim's own amount; funds held
    // for the lender from earlier top-ups are paid out with it.
    heldForLenderNote:
      'A lender claim also pays out any funds held for the lender from earlier top-ups — those are not included in the amount shown.',
    // #2876 — the viewer's own part of a collateral sale's proceeds, from the
    // split event. The lender's part always waits for the lender's claim; the
    // borrower's remainder is paid to the wallet unless the sale held it.
    // #4537 — a basket loan's collateral in a vault other than the holder's.
    collateralIntoVaultOf: tmpl(`Added to the vault of {{owner}}, which holds this loan’s collateral.`, ['owner']),
    collateralFromVaultOf: tmpl(`Released from the vault of {{owner}}, which held this loan’s collateral.`, ['owner']),
    saleShareLender: tmpl(`Your share as lender: {{amount}}, held for you until you claim it.`, ['amount']),
    saleShareBorrowerPaid: tmpl(`Your share as borrower: {{amount}}, sent to your wallet.`, ['amount']),
    saleShareBorrowerHeld: tmpl(
      `Your share as borrower: {{amount}}, held for you until you claim it.`,
      ['amount'],
    ),
    viewTx: 'View transaction',
    // #2643 — a loan whose ending event was never recorded, closed by the
    // indexer reading its status from the chain. An OBSERVATION, not an
    // event: it says the loan had ended by a block, never when or how, and
    // carries no transaction and no actor.
    repairTitle: tmpl(`Loan #{{loanId}} has ended`, ['loanId']),
    repairBody: tmpl(
      `A check of the chain found this loan {{status}} by block {{block}}. When and how it ended was not recorded, so there is no transaction to show.`,
      ['status', 'block'],
    ),
    // The chain time of the block the check read, not of the ending.
    repairCheckedAgo: tmpl(`checked {{ago}}`, ['ago']),
    // #2658 (#2702 r2) — a status edge into an end state, named by its
    // destination (lib/activityView STATUS_EDGE_LABELS; parity-tested).
    statusEdgeLabels: {
      Repaid: 'Loan repaid',
      Defaulted: 'Loan defaulted',
      Settled: 'Loan settled',
      FallbackPending: 'Settlement pending after a failed sale',
      InternalMatched: 'Loan closed by internal matching',
    } as Record<string, string>,
    // #5003 — an Auto-lend balance withdrawal that was not paid at once.
    lendingWithdrawalLabels: {
      Queued: 'Withdrawn from Auto-lend balance, payout queued',
      KeptInVault: 'Withdrawn from Auto-lend balance, kept in vault',
    } as Record<string, string>,
    // A vault movement that stayed in the vault, or whose destination was not
    // read (lib/activityView VAULT_MOVE_LABELS; parity-tested). A movement
    // out keeps `labels.VaultOutflow`.
    vaultMoveLabels: {
      inside: 'Released inside your vault',
      unknown: 'Vault movement',
    } as Record<string, string>,
    repairStatus: {
      repaid: 'repaid',
      defaulted: 'defaulted',
      settled: 'settled',
      internal_matched: 'closed by internal matching',
    } as Record<string, string>,
    // A status this app has no name for: say it ended, not which way.
    repairStatusOther: 'closed',
    // The indexer could not say which loans it closed this way.
    repairUnknownNote:
      'This list may be missing the ending of a loan whose closing event was never recorded: that part of the history could not be read just now.',
    // #3411 — actions in blocks the chain has not yet called safe. Shown at
    // once so a fresh action is visible, and labelled because such a block
    // can still be replaced, in which case the row disappears.
    pendingHeading: 'Not final yet',
    pendingBadge: 'Pending, not final yet',
    pendingNote:
      'These actions are recorded on the chain but not final yet. They usually become final within a few minutes. Until then the chain can still replace them, and then they leave this list.',
    // The indexer's read of pending actions is incomplete or not known.
    pendingIncompleteNote:
      'Some very recent actions may not be listed yet. They appear here within a few minutes, once they are final.',
    loadMore: 'Load older activity',
    loadingMore: 'Loading…',
    // UX-008 — readable, translatable labels for each feed row, keyed by
    // the raw contract event kind. The pure lib/activityView.ts module
    // owns each kind's category + coalescing priority (and an English
    // label used only as the ultimate fallback); the DISPLAY label is
    // translated here. The component prefers this map and falls back to
    // the module's humanizeKind result for a kind the app doesn't know
    // yet (English — unavoidable for an unmapped event). A unit test
    // (lib/activityView.test.ts) asserts every ACTIVITY_LABELS key has a
    // matching entry here so the two can't drift.
    labels: {
      OfferCreated: 'Offer created',
      OfferAccepted: 'Offer accepted',
      OfferCanceled: 'Offer cancelled',
      OfferClosed: 'Offer closed',
      OfferModified: 'Offer amended',
      OfferMatched: 'Offers matched',
      OfferConsumedBySale: 'Offer used for a sale',
      LoanInitiated: 'Loan started',
      LoanInitiatedDetails: 'Loan started',
      LoanTermFromDueBy: 'Loan term set by the repay-by date',
      LoanRepaid: 'Loan repaid',
      PartialRepaid: 'Partial repayment',
      PartialRepayLateFee: 'Late fee on a partial repayment',
      LoanSettled: 'Loan settled',
      LoanSettlementBreakdown: 'Loan settled',
      LoanDefaulted: 'Loan defaulted',
      LastSaleStarted: 'Last sale of a loan’s collateral started',
      LastSaleBought: 'Collateral bought at the last sale',
      LastResortInKind: 'Collateral handed over, unsold at the last sale',
      SafetyStepRun: 'Signed step run',
      SafetyStepNonceCancelled: 'Signed step withdrawn',
      OwedAtDefaultRecorded: 'Amount owed at default recorded',
      OwedAtInternalMatchRecorded: 'Amount cleared by internal matching recorded',
      FallbackShortfallAtInternalMatch: 'Amount left unpaid at internal match recorded',
      LoanTermsChanged: 'Loan terms changed',
      LoanChangeAgreed: 'New loan terms agreed by one side',
      LoanChangeWithdrawn: 'Agreement to new loan terms taken back',
      LoanRefinanced: 'Loan refinanced',
      RefinancePayoffSettled: 'Loan refinanced',
      LoanPreclosedDirect: 'Loan closed early',
      LenderFundsClaimed: 'Funds claimed',
      BorrowerFundsClaimed: 'Collateral claimed',
      OffsetCompleted: 'Loan offset',
      OffsetOfferCreated: 'Offset offer created',
      TakeoverOfferPosted: 'Takeover offer posted',
      LoanSold: 'Loan sold',
      LoanSaleCompleted: 'Loan sale completed',
      LoanSaleOfferLinked: 'Loan listed for sale',
      LoanObligationTransferred: 'Loan position transferred',
      IntentLoanRolled: 'Loan rolled over',
      CollateralAdded: 'Collateral added',
      InternalMatchExecuted: 'Loan matched internally',
      InternalMatchLegSettled: 'Internal match part settled',
      PrepayListingPosted: 'Collateral listed for sale',
      PrepayListingMatched: 'Collateral sale matched',
      PrepayListingUpdated: 'Collateral listing updated',
      PrepayListingCanceled: 'Collateral listing cancelled',
      PrepayCollateralSaleSettled: 'Collateral sale settled',
      BuyerPaymentReceived: 'Collateral buyer paid',
      LockPlatformSideWaiting: 'Vault locked, queued payouts still to be cancelled',
      NftSaleBought: 'NFT collateral bought',
      NftSaleOrderNotPosted: 'NFT sale runs without a marketplace order',
      NftSaleStarted: 'NFT collateral sale started',
      ReadyIdlePeriodChangeCancelled: 'Ready balance idle period change cancelled',
      ReleasedLotReturned: 'NFT came back to the vault',
      SafetyPayoutStepRun: 'Signed payout step run',
      SwapToRepayExecuted: 'Repaid via collateral swap',
      SwapToRepayPartialExecuted: 'Partial repay via swap',
      SwapToRepayIntentCommitted: 'Swap-to-repay set up',
      SwapToRepayIntentFilled: 'Swap-to-repay filled',
      SwapToRepayIntentCancelled: 'Swap-to-repay cancelled',
      SwapToRepayIntentForceCancelled: 'Swap-to-repay cancelled',
      SwapToRepayIntentLotPulled: 'Swap-to-repay collateral taken',
      FallbackCustodyMoved: 'Collateral holding updated',
      FallbackEndScheduled: 'Settlement date set after a failed sale',
      FallbackFinishedInKind: 'Settled in kind after a failed sale',
      PeriodicInterestSettled: 'Interest settled',
      PeriodicInterestAutoLiquidated: 'Auto-liquidated for interest',
      RepayPartialPeriodAdvanced: 'Interest period advanced',
      ForcedSaleSettled: 'Collateral sold for what was owed',
      BorrowerHeldExtraPaid: 'Held sale extra paid out',
      LenderPaymentHeld: 'Payment held for the lender',
      HeldForLenderClaimed: 'Held payment claimed',
      HeldRecommittedToIntent: 'Held payment lent again',
      ClaimRunConsentSet: 'Collection allowance changed',
      ClaimRunFor: 'Collected for the holder',
      GraceSaleOrderPosted: 'Grace-period sale order posted',
      GraceSaleOrderEnded: 'Grace-period sale order ended',
      SettlementLegParked: 'Payment held in the payer’s vault',
      SettlementLegReleased: 'Held payment delivered',
      TreasuryShareParked: 'Protocol fee held in the vault',
      TreasuryShareReleased: 'Held protocol fee paid',
      HeldLegParked: 'Lender payment held in the payer’s vault',
      HeldLegReleased: 'Held lender payment delivered',
      LenderLegPaid: 'Lender payment made',
      RepaymentPaidFromVault: 'Repayment paid from vault',
      RepaidWithVaultAsset: 'Repaid by selling a vault token',
      CollateralAddedFromVault: 'Collateral added from vault',
      ForcedSaleFallbackDeferred: 'Collateral sale failed; it can be tried again',
      ExtensionFeeCharged: 'Initiation fee paid for the added term',
      CollectionOfferCreated: 'Collection offer posted',
      CollectionOfferReduced: 'Collection offer reduced',
      CollectionOfferFilled: 'Collection offer filled',
      SignedCollectionOfferFilled: 'Signed collection offer filled',
      InstantBorrowed: 'Instant borrow',
      InstantLoanOpened: 'Loan started by an instant borrow',
      InstantSlotSet: 'Instant market settings updated',
      FlashConsentSet: 'Flash lending setting updated',
      FlashLoan: 'Flash loan taken and repaid',
      FlashLoanSource: 'Your balance lent in a flash loan',
      InstantTakenOver: 'Loan taken over by another lender',
      CollateralSwapped: 'Collateral swapped for another asset',
      LoanSoldToSlot: 'Loan sold to an Auto-lend buyer',
      ReadyMoved: 'Ready balance updated',
      ReadyTopUpRequested: 'Ready balance top-up requested',
      ReadyTopUpCancelled: 'Ready balance top-up cancelled',
      ReadyIdlePeriodSet: 'Ready balance idle period set',
      ReadyIdlePeriodChangeRequested: 'Ready balance idle period change requested',
      ReadyUntilSet: 'Ready balance expiry updated',
      SellerInterestClaimRecorded: 'Seller interest claim recorded',
      SellerInterestPaid: 'Seller interest paid',
      SellerInterestWithdrawn: 'Seller interest withdrawn',
      SellerInterestClaimClosed: 'Seller interest claim closed',
      SignedOfferFilled: 'Signed offer filled',
      SignedOfferMatched: 'Signed offers matched',
      SignedOfferCancelled: 'Signed offer cancelled',
      SignedOfferNonceBurned: 'Signed offer voided',
      AcceptNonceVoided: 'Signed acceptance voided',
      AdoptionNonceVoided: 'Signed approval to add tokens voided',
      SignedOfferCancelFloorRaised: 'Older signed offers cancelled',
      InteractionRewardsClaimed: 'Rewards claimed',
      RewardDeliveredToVault: 'Rewards delivered to your vault',
      VPFIDepositedToVault: 'VPFI added to vault',
      VaultVpfiDebited: 'VPFI spent from vault',
      VaultOutflow: 'Moved out of vault',
      VaultGrantSettled: 'Vault allowance settled',
      RewardEntryForfeitSettled: 'Rewards forfeited',
      AutoDailyDeducted: 'Daily rental fee paid',
      AutoExtendBorrowerCapsChanged: 'Automatic extension limits updated',
      TermAfterContinuingSet: 'Term after continuing set',
      AutoExtendLenderCapsChanged: 'Automatic extension limits updated',
      AutoListOptOutCleared: 'Automatic grace-period listing on',
      AutoListOptedOut: 'Automatic grace-period listing off',
      AutoRefinanceCapsChanged: 'Automatic refinance limits updated',
      AdvanceTaken: 'Advance taken',
      AdvanceRepaidByHolder: 'Advance repaid',
      AdvancePaidFromPosition: 'Advance repaid from a loan payment',
      AdvancePaidOut: 'Advance paid out',
      AdvancePayoutDeferred: 'Advance payout deferred',
      AdvanceClosed: 'Advance closed',
      AdvanceShortfallRaised: 'Advance shortfall grew',
      AdvanceInKindSplit: 'Collateral split with an advance',
      AdvanceSlotSet: 'Advance consent updated',
      BuyingSlotSet: 'Loan-buying consent updated',
      SwapInSlotSet: 'Collateral-swap consent updated',
      SaleInstructionSet: 'Sale instruction set',
      SaleInstructionCleared: 'Sale instruction cleared',
      AdvancesEnabledSet: 'Advances switched on or off',
      SellNowFilled: 'Position sold',
      SellNowSourceSkipped: 'Buyer skipped',
      BorrowingReserveFunded: 'Borrowing reserve funded',
      BorrowingReserveWithdrawn: 'Borrowing reserve withdrawn',
      BorrowingReserveFundedFromVault: 'Borrowing reserve funded from vault',
      SharedTopUpSet: 'Shared top-up set',
      SharedTopUpChangeQueued: 'Shared top-up change scheduled',
      SharedTopUpCleared: 'Shared top-up turned off',
      SharedTopUpMoved: 'Collateral moved between your loans',
      ReserveRefillRuleSet: 'Reserve refill rule set',
      ReserveRefillRun: 'Reserve refilled from your vault',
      ReserveRefillSkipped: 'Reserve refill did not run',
      RefillRuleEndedByPlatform: 'Reserve refill rule ended by the platform',
      BorrowingOpened: 'Borrowing opened',
      RateAuctionOpened: 'Rate auction opened',
      AuctionBidPlaced: 'Rate auction bid placed',
      RateAuctionLoanOpened: 'Loan opened from a rate auction',
      AuctionFundsHeld: 'Held for a rate auction',
      AuctionFundsReleased: 'Released from a rate auction',
      BorrowingLoanAdded: 'Loan added to a borrowing',
      BorrowingLoanDropped: 'Loan left a borrowing',
      BorrowingLoanSeparated: 'Loan separated from its borrowing',
      BorrowingGatherQueued: 'Loan scheduled to join a borrowing',
      BorrowingGatherCancelled: 'Scheduled join to a borrowing cancelled',
      ExtendChargeDrawn: 'Extension charge paid',
      InterestPaidFromReserve: 'Interest paid from loan reserve',
      InterestPaidFromWallet: 'Interest paid',
      DueRepaymentRun: 'Repaid from loan reserve',
      CollateralTopUpRun: 'Collateral topped up from loan reserve',
      StandingInstructionsSet: 'Standing instructions set',
      StandingInstructionsCleared: 'Standing instructions cleared',
      StandingInstructionSkipped: 'Standing instruction skipped',
      ExitInstructionSet: 'Exit instruction set',
      ExitInstructionChangeQueued: 'Exit instruction change scheduled',
      ExitInstructionCleared: 'Exit instruction cleared',
      ExitInstructionChangeApplied: 'Scheduled exit instruction change now in force',
      ExitInstructionChangeCancelled: 'Scheduled exit instruction change cancelled',
      AutoExtendBorrowerCapsChangeQueued: 'Automatic extension limit raise scheduled',
      AutoExtendBorrowerCapsChangeApplied: 'Scheduled automatic extension limit raise now in force',
      AutoExtendBorrowerCapsChangeCancelled: 'Scheduled automatic extension limit raise cancelled',
      ExitInstructionRun: 'Loan closed by exit instruction',
      ExitReductionRun: 'Loan reduced by exit instruction',
      InterestPaymentBooked: 'Interest payment booked',
      RepaymentLegsFromReserve: 'Repayment paid from loan reserve',
      StandingInstructionAttemptFailed: 'Standing instruction did not go through',
      IntentCalmCheckSet: 'Auto-lend price check changed',
      LenderIntentIntegratorNamed: 'Auto-lend integrator named',
      LenderIntentRateTermsSet: 'Auto-lend rate link set',
      RelendReturnsSet: 'Auto-lend setting to lend again what comes back changed',
      IntegratorShareSettled: 'Integrator fee share settled',
      MatcherSliceSettled: 'Matcher fee share settled',
      ReferralShareSettled: 'Referral fee share settled',
      InviterBound: 'Invitation accepted',
      AccountClawedBack: 'Balance moved to the recovery address',
      RecoveredBalanceSwept: 'Remaining balance moved to the recovery address',
      RefinancePayoffPermitSet: 'Refinance payoff permit signed',
      RefinancePayoffPermitCleared: 'Refinance payoff permit removed',
      RefinancePayoffPulled: 'Refinance payoff paid',
      BorrowerSurplusClaimed: 'Surplus claimed',
      CollateralConsolidated: 'Collateral consolidated',
      FeeEntitlementRepriced: 'Fee terms updated',
      FeeEntitlementStamped: 'Fee terms recorded',
      HFLiquidationTriggered: 'Liquidation triggered',
      IntentMatched: 'Order matched',
      IntentPriorityFill: 'Priority credit used for a fill',
      LiquidationDiscounted: 'Liquidated at a discount',
      LiquidationFallback: 'Collateral sale failed',
      LiquidationFallbackSplit: 'Collateral split recorded',
      LoanCuredFromFallback: 'Loan restored by adding collateral',
      LoanFallbackPending: 'Settlement pending after a failed sale',
      LoanKeeperEnabled: 'Keeper permission updated',
      LoanPartiallyLiquidated: 'Loan partly liquidated',
      BasketSaleSettled: 'Basket collateral sale settled',
      BasketPeriodicInterestSettled: 'Interest paid from a basket collateral sale',
      BasketLegSold: 'Basket collateral asset sold',
      BasketLegReturned: 'Basket collateral asset returned to the vault',
      BasketLiquidated: 'Basket loan liquidated',
      BasketDefaulted: 'Basket loan defaulted',
      BasketReduced: 'Basket loan reduced by a liquidation',
      BasketRepaySettled: 'Basket loan repayment from a collateral sale',
      BasketExitRun: 'Basket loan exit instruction ran',
      BasketLegMoved: 'Basket collateral moved to the borrowing’s holder',
      BasketCollateralAdded: 'Basket loan collateral added',
      BasketCollateralWithdrawn: 'Basket loan collateral partly withdrawn',
      BasketLegTopUpRun: 'Basket loan leg topped up from reserve',
      ReserveLegSet: 'Reserve leg set for a basket borrowing',
      BasketInKindSplit: 'Basket loan closed out in kind',
      BasketLegSplit: 'Basket collateral asset split in kind',
      BasketTreasuryShareTaken: 'Protocol share of a basket collateral asset taken',
      BasketSliceHandedOver: "Basket collateral owed to the lender's side handed over",
      BasketSliceKept: "Basket collateral owed to the lender's side, waiting for their claim",
      BasketRestHeld: "Basket collateral held for the borrower's side until their claim",
      BasketRestReleased: "Basket collateral held for the borrower's side claimed",
      LoanSaleListingTornDown: 'Loan sale listing removed',
      LoanStatusChanged: 'Loan status updated',
      NotificationFeeBilled: 'Notification fee charged',
      OfferCreatorFullTariffSet: 'Fee choice recorded for the offer',
      OfferKeeperEnabled: 'Keeper permission updated',
      OfferSaleProceedsCredited: 'Sale proceeds credited to the vault',
      OfferEscrowReturned: "Offer's set-aside amount is free in the vault again",
      OfferRefundCollected: 'Held offer refund collected',
      OfferRefundHeld: 'Offer refund held for the token holder',
      OfferFullTariffConsentBy: 'Full-tariff consent given on an offer',
      CollateralSaleProceedsSplit: 'Sale proceeds split',
      ParallelSaleLockReleased: 'Collateral sale listing released',
      ParallelSaleReleaseConsolidationDeferred: 'Collateral move deferred',
      PartialCollateralWithdrawn: 'Collateral partly withdrawn',
      PostParallelSaleListing: 'Collateral sale listing posted',
      PrepaySaleListingSynced: 'Collateral sale listing rechecked',
      PrepaySaleOfferSynced: 'Sale offer rechecked',
      SanctionedProceedsLocked: 'Share held in the vault while this wallet is flagged',
      SwapAdapterAttempted: 'Swap route tried',
      SwapAdapterSucceeded: 'Swap route used',
      SwapAllAdaptersFailed: 'Every swap route failed',
      TierExclusionUpdated: 'VPFI discount-tier exclusion updated',
      VaultRentalUpdated: 'Rental access updated',
      BorrowerShareHeldElsewhere: "Borrower's share held in the lender's vault until it can be moved",
      BorrowerShareReleased: "Held borrower's share moved to the holder's vault",
      ClaimPartKept: 'Part of a claim left for later',
      FailedSaleRecordEnded: 'Record of failed sales ended',
      FinalRecoveryDivided: 'Final recovery divided on the lender side',
      InKindRateRecorded: 'Rate for a settlement in collateral recorded',
      LenderInterestFeeLowered: "Interest fee lowered by the lender's discount",
      LenderSalePaymentDivided: 'Payment for a lender position divided',
      LoanFeesLoweredAtSale: "Loan's fees lowered at the sale",
      PartSaleSettled: 'Part sale of the collateral settled',
      PositionSideStayed: "A side's assets stayed in the recorded party's vault",
      SellerInterestParked: "Seller's interest held until it can be moved",
      SellerInterestParkReleased: "Held seller's interest moved to the seller's vault",
      SellerSlicePaid: "Seller's part of the collateral set aside",
      SwapAdapterSkipped: 'Swap route passed over',
      SwapToRepayIntentEndedByStep: 'Swap-to-repay order ended by another step',
      SwapToRepaySettled: 'Repayment from a collateral sale divided',
      TreasuryFeeSplit: 'Protocol fee divided',
      OfferClosedInPause: 'Offer closed while the platform is paused',
      OutflowEscapeUncounted: 'Withdrawal paid outside the withdrawal limit',
      OutflowOwnAddition: 'Withdrawal of a recent own addition',
      OutflowPastUnitRoom: 'Withdrawal above what the platform limit had left',
      OutflowReleasedSourceEnded: 'Held withdrawal released without a price',
      OwnLimitNoted: 'Own withdrawal limit counted by the platform',
      RecoveryAssetUnread: 'Asset left in the vault because it could not be read',
      ApprovalForAll: 'Approval for all position NFTs',
      NFTMinted: 'Position NFT minted',
      OfferCreatedDetails: 'Offer created',
      BasketLegsOffered: 'Offer collateral basket set',
      BasketLegsOpened: 'Loan collateral basket set',
      BasketLegsStamped: 'Basket collateral lines recorded',
      OfferCanceledDetails: 'Offer cancelled',
      OfferPriceGuardSet: 'Offer price guard updated',
      UserVaultCreated: 'Vault created',
      TermsAccepted: 'Terms of use accepted',
      VaultRiskTierSet: 'Risk level changed',
      IlliquidPairConsentSet: 'Consent for an illiquid asset pairing updated',
      MidTierPairAckSet: 'Mid-tier asset pairing confirmed',
      RiskStrictModeSet: 'Strict mode setting updated',
      VaultDeposited: 'Added to vault',
      VaultWithdrawRequested: 'Vault withdrawal requested',
      UntrackedAdopted: 'Tokens added to vault',
      UntrackedDisowned: 'Unsolicited tokens disowned',
      PayoutQueued: 'Payout queued',
      PayoutReleased: 'Payout released',
      PayoutPartlyReleased: 'Payout partly released',
      OutflowMetered: 'Payout counted toward the 24-hour limit',
      OutflowQueuedByLimit: 'Payout held by the 24-hour limit',
      PayoutCancelled: 'Payout cancelled',
      PayoutHeldInVault: 'Payout kept in vault',
      PaymentCreditedToVault: 'Payment credited to vault',
      EscapeWithdrawal: 'Withdrawal during protocol pause',
      PayoutCosigned: 'Payout co-signed',
      ProtectedModeEnabled: 'Protected mode turned on',
      ProtectedModeDisabled: 'Protected mode turned off',
      SettingChangeRequested: 'Protected setting change requested',
      SettingChangeCancelled: 'Protected setting change cancelled',
      SettingChangeApplied: 'Protected setting change applied',
      ProtectedDelaySet: 'Payout delay changed',
      ProtectNftsSet: 'Position NFT protection changed',
      CosignRequirementSet: 'Co-signing requirement changed',
      ProtectionApplied: 'Protected mode settings applied',
      AllowlistAddRequested: 'Payout address addition requested',
      AllowlistAddCancelled: 'Payout address addition cancelled',
      AllowlistAdded: 'Payout address added',
      AllowlistRemoved: 'Payout address removed',
      SignerAddRequested: 'Recovery signer invited',
      SignerAccepted: 'Recovery signer accepted',
      SignerAddCancelled: 'Recovery signer invitation cancelled',
      SignerAdded: 'Recovery signer added',
      SignerRemoveRequested: 'Recovery signer removal requested',
      SignerRemoveCancelled: 'Recovery signer removal cancelled',
      SignerRemoved: 'Recovery signer removed',
      VaultLocked: 'Vault locked',
      OwnLimitTightened: 'Own withdrawal limit tightened',
      OwnLimitLoosening: 'Looser withdrawal limit asked for',
      OwnLimitCancelled: 'Withdrawal limit change cancelled',
      TrustedAddressNamed: 'Trusted address named',
      TrustedAddressRemoved: 'Trusted address removed',
      VaultUnlocked: 'Vault unlocked',
      ReplacementProposed: 'Wallet replacement proposed',
      ReplacementApproved: 'Wallet replacement approved',
      ReplacementScheduled: 'Wallet replacement scheduled',
      ReplacementCancelled: 'Wallet replacement cancelled',
      ReplacementDelaySet: 'Wallet replacement wait changed',
      ReplacementDelayRequested: 'Shorter wallet replacement wait requested',
      ReplacementDelayLoweringDropped: 'Shorter wallet replacement wait withdrawn',
      PrimaryReplaced: 'Wallet replaced',
      AccountRecovered: 'Account recovered by its recovery address',
      DestinationVerified: 'Payout address confirmed',
      PositionMoveRequested: 'Move of positions to another account requested',
      PositionMoveCancelled: 'Move of positions cancelled',
      PositionMoveDropped: 'Move of positions dropped',
      ProtectionEnabled: 'Account protection turned on',
      ProtectionDisabled: 'Account protection turned off',
      ProtectionRoleChanged: 'Account manager or recovery address changed',
      ProtectionSettingRequested: 'Account protection setting change requested',
      ProtectionSettingCancelled: 'Account protection setting change cancelled',
      ProtectionSettingApplied: 'Account protection setting change applied',
      RecoveryAddressRequested: 'Recovery address change requested',
      RecoveryAddressCancelled: 'Recovery address change cancelled',
      RecoveryAddressDropped: 'Recovery address change dropped',
      RecoveryAddressSet: 'Recovery address set',
      RecoveryAddressCleared: 'Recovery address removed',
      RecoveryClaimRequested: 'Recovery claim started',
      RecoveryClaimEnded: 'Recovery claim ended',
      RecoveryClaimSettingRequested: 'Recovery claim setting change requested',
      RecoveryClaimSettingCancelled: 'Recovery claim setting change cancelled',
      RecoveryClaimSettingChanged: 'Recovery claim setting changed',
      SignerChangeCancelled: 'Signer change cancelled',
      AutoOptInOnNewLoanChanged: 'Automatic refinance setting for new loans updated',
      DefaultAutoRefinanceCapsChanged: 'Default automatic refinance limits updated',
      KeeperAccessUpdated: 'Keeper access setting updated',
      KeeperActionsUpdated: 'Keeper permissions updated',
      KeeperRevoked: 'Keeper removed',
      VPFIDiscountConsentChanged: 'VPFI fee discount setting updated',
      NotificationFeeConsentSet: 'Paid notification billing consent updated',
      LenderIntentSet: 'Standing lending intent set',
      LenderIntentCancelled: 'Standing lending intent cancelled',
      BasketSlotSet: 'Basket Auto-lend slot set',
      BasketSlotCancelled: 'Basket Auto-lend slot cancelled',
      LenderIntentPrioritySet: 'Priority routing setting updated',
      LendingBalanceAdded: 'Added to Auto-lend balance',
      LendingBalanceSet: 'Auto-lend balance updated',
      LendingBalanceWithdrawn: 'Withdrawn from Auto-lend balance',
      SlotLedgerSet: 'Amount an Auto-lend slot has lent updated',
      LendingBalanceWaitingSince: 'Auto-lend balance waiting time updated',
      SlotFillWaitingSince: 'Auto-lend slot lent, with how long its money waited',
      PerkPurchased: 'Perk bought with VPFI',
      PerkCreditConsumed: 'Perk credit used',
      RewardEntryHorizonStamped: 'Reward claim window started',
      RewardEntryExpiryArmed: 'Reward entered its final notice period',
      RewardEntryExpiryBegun: 'Unclaimed reward returning to the rewards programme',
      RewardEntryExpired: 'Unclaimed reward returned to the rewards programme',
      StagingDelivered: 'Rewards settled for a day',
      RewardSanctionsHeldApart: 'Rewards set aside while this wallet is flagged',
      RewardSanctionsHeldReleased: 'Set-aside rewards ready to claim',
      StagingClaimantForfeited: 'Rewards forfeited while this wallet is flagged',
      RewardEntryRepointRefused: 'Reward entry kept with its earner after a position transfer',
      RewardEntrySplitAtTransfer: 'Reward entry split at a position transfer',
      LenderEntryStamped: "Lender's discount recorded on taking the position",
      Transfer: 'Transfer',
      Approval: 'Approval',
    } as Record<string, string>,
    // UX-050 — when the indexer is degraded, the event feed can't
    // render, but the user's positions are chain-authoritative — point
    // there instead of dead-ending.
    unavailableFallback: 'Your current loans and rentals are always available on',
    positionsLink: 'My positions',
  },

  rewards: {
    unavailable: 'We couldn’t check your rewards right now — please try again in a moment.',
    title: 'Interaction rewards',
    blurb:
      'VPFI rewards from your lending and borrowing activity. They become claimable after a loan closes and the reward day finalizes.',
    empty: 'No rewards yet. Rewards appear after lending or borrowing activity.',
    // A claim waits for a named reward day: its figures from every network, or
    // the VPFI that pays it.
    waitingFigures: tmpl(
      'Your claim waits for reward day {{day}}: that day’s figures from every network are not final yet. Nothing is needed from you.',
      ['day'],
    ),
    waitingFunding: tmpl(
      'Your claim waits for reward day {{day}}: the VPFI for that day has not fully arrived on this network yet. Nothing is needed from you.',
      ['day'],
    ),
    claim: 'Claim rewards',
    readyToClaim: tmpl('{{amount}} VPFI ready to claim.', ['amount']),
    // #1787 — a claim reads one part (window) of a large wallet's reward
    // entries. The figure above is that claim's; later claims read the rest.
    windowPart: tmpl('This claim reads reward entries {{from}} to {{to}} of {{total}}; later claims can pay more.', [
      'from',
      'to',
      'total',
    ]),
    // #1787 — the part a claim would read has nothing to pay. The claim still
    // runs and its one effect is to move on to the next part, so it is offered
    // with exactly that description rather than hidden (hiding it would leave
    // the rest of the entries out of reach).
    windowMoveOn: tmpl(
      'A claim made now pays nothing. Your reward entries are read {{size}} at a time, and the part it would read (entries {{from}} to {{to}} of {{total}}) has nothing to pay yet. Claiming only moves on to the next part, so a later claim can reach the rest, and it still costs a network fee.',
      ['size', 'from', 'to', 'total'],
    ),
    claimMoveOn: 'Move on to the next part',
    // A claim that covers every entry, pays nothing and still runs.
    runsUnpaid:
      'A claim made now pays nothing. It only brings your reward record up to date, and it still costs a network fee.',
    runsUnpaidDays: tmpl(
      'A claim made now pays nothing for reward days {{from}} to {{to}}. It only moves your claim past those days, and it still costs a network fee.',
      ['from', 'to'],
    ),
    claimUnpaid: 'Move my claim on',
    // #2489 r2 — a held balance set aside for this wallet, claimable on its own
    // (never through the combined claim alone, which can fail for unrelated
    // reasons). Says nothing about why it was set aside.
    heldReady: tmpl('{{amount}} VPFI of your rewards was set aside for you and is ready to claim.', ['amount']),
    heldNote: 'You can claim it on its own, even when your other rewards can’t be claimed right now.',
    claimHeld: 'Claim set-aside rewards',
    heldUnread: 'We couldn’t check whether any rewards are set aside for you.',
    // #2489 r7 — the same balance while the wallet is flagged (the button is
    // disabled and the claim would revert), or while the screen has not
    // answered: say it is set aside, never that it is ready. The flagged
    // wording appears only on a wallet that is already shown the sanctions
    // banner, so it names no rule the rest of the app keeps quiet about.
    heldSetAside: tmpl('{{amount}} VPFI of your rewards is set aside for you.', ['amount']),
    heldBlockedNote: 'It can’t be claimed while this wallet is flagged; it becomes claimable once the flag is lifted.',
    // RL-3 claim horizon (#1956) — the Claim Center countdown. The date is the
    // contract's EARLIEST estimate under the CURRENT claim window (it assumes
    // the reward stays claimable): time the reward can't be claimed moves it
    // later, and a change to the claim window itself can replace it with an
    // earlier date (Codex #2489 r8) — the copy says both.
    expiryCountdown: tmpl(
      'Claim before {{date}}: a reward left unclaimed for its full claim window returns to the rewards programme. Time when your reward can’t be claimed moves the date later; a change to the claim window can bring it earlier.',
      ['date'],
    ),
    // The final-notice date carries the same two directions (Codex #2489 r13):
    // a shortened claim window re-baselines the entry and can bring it earlier.
    expiryFinalNotice: tmpl(
      'Final notice: claim before {{date}}, or this reward returns to the rewards programme. Time when your reward can’t be claimed moves the date later; a change to the claim window can bring it earlier.',
      ['date'],
    ),
    // #2489 r5 — the countdown scan failed (a transport fault, or an entry it
    // could not read). Shown instead of nothing, which would read as "no
    // deadline". States only that the check failed, not that any date moved.
    expiryUnavailable:
      'Couldn’t check the claim deadline right now. Your rewards are unaffected; the date shows again once the check succeeds.',
  },

  sanctions: {
    // "Flagged", not "listed", and by Vaipakam's SCREEN rather than by the
    // oracle: a wallet can be flagged because the sender it declared during
    // token recovery is listed while the oracle does not list the wallet
    // itself (#2439 recourseBannedSource).
    title: 'This wallet is flagged by Vaipakam’s sanctions screen.',
    line1:
      'The connected wallet is flagged by Vaipakam’s sanctions screen, which checks the wallet and any sender it declared when recovering tokens against the configured on-chain sanctions oracle.',
    line2:
      'New positions (offers, loans, rentals, adding to your vault) are blocked and will not go through.',
    // The restriction holds whoever flagged the wallet, so it is shown at
    // once; only the recourse below depends on which list flagged it.
    line3:
      'Repaying your loans stays open so your counterparties can be made whole. This wallet can’t close out an overdue loan or run an exit instruction, though any other wallet can, and claims and payouts to it are blocked while it is flagged.',
    // Shown instead of line3 when only the opening screen flags the wallet.
    line3OpeningOnly:
      'Everything else stays open to this wallet: repaying and closing loans, claiming, and withdrawing from your vault.',
    // Shown instead of either while the wider restriction has not been read.
    line3BarUnread:
      'Repaying your loans stays open. Whether claims and withdrawals are open to this wallet could not be read yet; the contract decides when you try.',
    // #2439 — the recourse names why the wallet is flagged: a test network's
    // own test list, the list it extends, the list a deployment screens
    // against, or the sender the wallet declared during token recovery. No
    // provider is named: the Diamond accepts any oracle, so its provider
    // cannot be inferred (and Chainalysis retired its on-chain oracle, #2443).
    recourseTestList:
      'This wallet is on this test network’s own test list, which its operator keeps for testing. If you did not expect this, contact the operator of this test network.',
    recourseBoth:
      'This wallet is on this test network’s own test list and on the sanctions list it extends. Removing it from the test list would not clear the other list’s flag; if you believe that flag is an error, contact that list’s provider.',
    recourseTestListUpstreamUnread:
      'This wallet is on this test network’s own test list. Whether the sanctions list it extends also flags it could not be checked just now. If you did not expect this, contact the operator of this test network.',
    recourseOtherList:
      'This wallet is on a sanctions list this network screens against. If you believe this is an error, email {{supportEmail}}.',
    recourseBannedSource:
      'None of the lists this deployment screens against flags the wallet itself: it is flagged because the sender it declared when recovering tokens is. The flag lifts on its own once that sender is removed from the list that flags it.',
    // Shown AFTER the wallet's own line, when its declared recovery sender
    // is flagged too: clearing either alone leaves the wallet flagged.
    recourseAlsoBannedSource:
      'The sender this wallet declared when recovering tokens is flagged as well, so the wallet stays flagged until that sender is also removed from the list.',
    // The sender is flagged, which flags the wallet by itself; whether the
    // wallet is ALSO listed could not be read, so it is not said either way.
    recourseBannedSourceWalletUnread:
      'The sender this wallet declared when recovering tokens is flagged, and that alone flags the wallet. Whether the wallet itself is also on a list could not be checked just now.',
    // Each sender line follows one of the three lines above and names the
    // list that flags the sender, so the user knows whom to contact.
    recourseSenderTestList:
      'That sender is on this test network’s own test list, which its operator keeps for testing. If you did not expect this, contact the operator of this test network.',
    recourseSenderBoth:
      'That sender is on this test network’s own test list and on the sanctions list it extends. Removing it from the test list would not clear the other list’s flag; if you believe that flag is an error, contact that list’s provider.',
    recourseSenderTestListUpstreamUnread:
      'That sender is on this test network’s own test list. Whether the sanctions list it extends also flags it could not be checked just now. If you did not expect this, contact the operator of this test network.',
    recourseSenderOtherList:
      'That sender is on a sanctions list this network screens against. If you believe this is an error, email {{supportEmail}}.',
    recourseBannedSourceUnread:
      'This wallet also declared a sender when recovering tokens, and whether that sender is flagged too could not be checked just now. If it is, the wallet stays flagged until that sender is also removed from the list.',
    // The lookup itself failed: not even whether a sender was declared is
    // known, so none is asserted.
    recourseSenderLookupUnread:
      'Whether this wallet declared a sender when recovering tokens could not be checked just now. If it did and that sender is flagged, the wallet stays flagged until that sender is also removed from the list.',
    // Shown until the first reading settles, so the banner never omits the
    // cause without saying it is still being checked.
    recourseUnknown:
      'Why this wallet is flagged could not be read just now, so the right contact cannot be named yet. Reload to try again.',
  },

  // #4339 — the connected wallet runs another contract's code (an EIP-7702
  // delegation). Shown on every page before anything is signed. Vaipakam
  // keeps no register of delegates an owner chose, so every delegate is one
  // Vaipakam does not know; a failed read is said to be unknown.
  walletDelegation: {
    title: 'This wallet runs another contract’s code.',
    delegatedTo: tmpl(
      'On this network your wallet is delegated (EIP-7702) to the contract {{delegate}}.',
      ['delegate'],
    ),
    reach:
      'That contract can take any step your wallet can, including every step on your vault, such as withdrawing from it or moving your positions.',
    neverAsks:
      'Vaipakam never asks you to set a delegation. Vaipakam does not know this contract. If you did not set it, do not sign anything here, and remove the delegation in your wallet.',
    unknownTitle: 'Whether this wallet runs another contract’s code could not be read.',
    unknownBody:
      'A wallet can be delegated (EIP-7702) to a contract that can take any step the wallet can, including every step on your vault. Check in your wallet that it has no delegation you did not set before you sign anything here.',
    checking:
      'Checking whether this wallet runs another contract’s code (EIP-7702). Until that is read, do not sign anything here unless you know your wallet has no delegation you did not set.',
  },

  // #4321 — the estimated network fee beside the loan amount, on every
  // step that opens or changes a loan. Facts only: never a suggestion of
  // another network, size or choice.
  networkFee: {
    label: 'Network fee (estimate)',
    coinValueShare: tmpl('{{coin}} {{symbol}} · {{value}} {{unit}} · {{share}}% of the loan amount', [
      'coin',
      'symbol',
      'value',
      'unit',
      'share',
    ]),
    coinValue: tmpl('{{coin}} {{symbol}} · {{value}} {{unit}}; its share of the loan amount could not be read', [
      'coin',
      'symbol',
      'value',
      'unit',
    ]),
    coinOnly: tmpl('{{coin}} {{symbol}}; its value in the unit of account could not be read', [
      'coin',
      'symbol',
    ]),
    estimateNote:
      'An estimate at the current network fee level. It can change before the transaction is confirmed.',
    l1DataNote:
      'This network also charges a data fee for posting the transaction to Ethereum, which this estimate does not include.',
    unknown: 'The network fee could not be estimated just now, so no figure is shown.',
    checking: 'Estimating the network fee…',
    title: 'Before you send',
    notSent:
      'Nothing has been sent yet. Your wallet asks you to confirm next. The estimate is checked again every 30 seconds while this stays open.',
    signedNote: tmpl(
      'You have signed the terms. That signature works only from your own wallet, and only until {{time}}; if you cancel now, nothing needs undoing.',
      ['time'],
    ),
    loanAmount: 'Loan amount',
    loanAmountSeveral: tmpl('Loan amount ({{n}} loans together)', ['n']),
    noLoanAmount: 'This loan has no amount in a token, so no share is shown.',
    loanAmountUnread: 'The loan amount could not be read.',
    reading: 'Reading…',
    refused: tmpl('No fee is shown: the network refuses this step as it stands now. {{reason}}', [
      'reason',
    ]),
    cancel: 'Cancel',
    continue: 'Continue to wallet',
    cancelled: 'You cancelled before sending. Nothing was sent.',
    helpTitle: 'Network fee before you send',
    helpLede:
      'On the networks marked below, a step that opens or changes a loan first shows its estimated network fee beside the loan amount, before your wallet asks you to confirm. On the others your wallet shows the fee as usual.',
    helpOn: 'Shown before you send',
    helpOff: 'Shown by your wallet only',
  },

  risk: {
    // Health badge tooltip (extracted from LoanRow.tsx).
    healthTitle: tmpl('Health {{ratio}} — 1.00 is the liquidation line', ['ratio']),
    notPriced:
      'Health factor and loan-to-value aren’t known: the protocol has no usable price for this loan’s assets right now. While that holds, the loan can’t be liquidated for its health.',
    healthy: 'Healthy',
    watch: 'Watch closely',
    danger: 'Close to liquidation',
    liquidatable: 'Can be liquidated now',
    explain:
      'If the collateral’s value falls too far against the borrowed amount, the loan can be liquidated. Adding collateral makes it safer.',
    // Codex #1166 r1 — while the list's health read is loading or
    // errored, a green time badge would silently re-assert the
    // false-safe state UX-003 removed; the badge goes neutral instead.
    listChecking: 'checking health',
    listCheckingTitle:
      'This loan’s health hasn’t been read yet, so the badge stays neutral. Liquidation protection still applies on-chain.',
    // UX-030 — the advanced numbers carry their own one-clause
    // definitions; a bare "HF 1.42 / LTV 51%" is noise to anyone who
    // hasn't already internalized the jargon.
    advancedDetail: tmpl(
      `(Health factor {{ratio}} — the collateral’s value measured against what’s owed; below 1.00 the loan can be liquidated. Loan-to-value {{ltvPct}} — the borrowed amount as a share of the collateral’s value.{{dropClause}})`,
      ['ratio', 'ltvPct', 'dropClause'],
    ),
    advancedDetailHealth: tmpl(
      `(Health factor {{ratio}} — the collateral’s value measured against what’s owed; below 1.00 the loan can be liquidated.{{dropClause}})`,
      ['ratio', 'dropClause'],
    ),
    /** One of the loan's assets is priced by its main source alone for now. */
    onePriceSource: tmpl(
      'One of this loan’s assets has only one price source answering right now. Until {{until}}, a liquidation may go ahead on that one price.',
      ['until'],
    ),
    advancedDetailDrop: tmpl(
      ` Roughly, liquidation begins if the collateral’s value falls about {{drop}}.`,
      ['drop'],
    ),
    // #2531 — the liquidation price, derived from the health factor and the
    // collateral's price read in the same block. Every state says what the
    // figure assumes or why there is none; nothing renders as a zero price.
    liquidationPriceAt: tmpl(
      'About {{price}} {{unit}} per {{symbol}}. If the collateral’s price falls below this, the loan can be liquidated. This holds the borrowed asset’s price and the amount owed where they are now; interest accruing moves it up.',
      ['price', 'unit', 'symbol'],
    ),
    liquidationPricePassed: tmpl(
      'About {{price}} {{unit}} per {{symbol}}. The collateral’s price is already below this, so the loan can be liquidated now.',
      ['price', 'unit', 'symbol'],
    ),
    // The numeraire symbol could not be read or decoded, so the unit is
    // named by what it is rather than guessed.
    liquidationPriceUnitUnknown: 'in the protocol’s reference currency',
    liquidationPriceNone:
      'None at today’s amount owed: no collateral price brings this loan to the liquidation line.',
    liquidationPriceNotPriced:
      'Not known: the protocol has no usable price for this loan’s assets right now. While that holds, no price move triggers a liquidation.',
    liquidationPriceUnknown:
      'Unknown: the collateral’s price could not be read just now, so no figure is shown.',
    liquidationPriceTokenUnknown:
      'Unknown: the collateral token’s details could not be read, so no figure is shown.',
  },

  // #2076 — the retired app's routes that need words, not just a redirect.
  legacyRoutes: {
    offerLookup: tmpl('Looking up offer #{{id}} on {{chain}}…', ['id', 'chain']),
    offerMissingTitle: tmpl('Offer #{{id}} wasn’t found on {{chain}}', ['id', 'chain']),
    offerMissingBody:
      'This link is from an earlier version of the app. The offer may have been taken, cancelled or expired. It may also be on another network: offer numbers repeat across networks, and the old link did not say which one it meant. Or the offer index and the network may not be answering right now.',
    toOfferBook: 'Open the Offer Book',
    autoLendTitle: 'Automatic lending isn’t in this app yet',
    autoLendBody:
      'This link is from an earlier version of the app. Setting up a standing lending intent is not available here yet, and intents set up in the earlier app cannot be viewed or changed here yet. You can post a lending offer instead.',
    toLend: 'Lend',
  },

  notFound: {
    title: 'This page doesn’t exist',
    body: 'The link may be old or mistyped. Nothing is lost — your positions are safe.',
    backHome: 'Back to Home',
  },
  offerFlow: {
    makeHolderVault: 'Make their vault',
    makeHolderVaultBusy: 'Making their vault…',
    makeHolderVaultNote: 'This costs you only the network fee and moves no money. After it, you can take the offer.',
    makeHolderVaultDone: 'Their vault exists now. You can take the offer.',
    // #3242 — the per-wallet open-offer cap, named before any signing.
    openOfferCapFull: tmpl(
      'You already have {{cap}} offers open, the most one wallet may have. Cancel one to post another; an expired offer counts until you cancel it.',
      ['cap'],
    ),
    openOfferCapNear: tmpl(
      'You have {{open}} of the {{cap}} offers one wallet may have open. An expired offer counts until you cancel it.',
      ['open', 'cap'],
    ),
    openOfferCapManage: 'See your offers',
    // Duration field hint when the picked term exceeds the protocol cap.
    durationCap: tmpl(
      'The protocol currently caps offers at {{max}} — pick a shorter duration.',
      ['max'],
    ),
    // Review-receipt lines (extracted from OfferFlow.tsx). Prose +
    // interpolated values; catalog refs (lend.defaultOutcome,
    // borrow.collateralWarning, match.illiquidWarning, interest-mode
    // notes) stay composed at the call site.
    receipts: {
      buyYouReceive: tmpl(
        'The lender position of running loan #{{loanId}}: up to ~{{interest}} interest from now to the due date if the borrower repays on time, plus the full {{principal}} back.',
        ['loanId', 'interest', 'principal'],
      ),
      buyYouLock: tmpl(
        '{{principal}} paid now to the exiting lender — the loan itself doesn’t change for the borrower.',
        ['principal'],
      ),
      buyCollateralLocked: tmpl('Their {{collateral}} is already locked.', ['collateral']),
      buyWhenEnds: tmpl(
        'Repayment is due by {{due}} (grace period: {{grace}}). You then claim your funds.',
        ['due', 'grace'],
      ),
      borrowerYouReceiveNow: tmpl(
        '{{principal}} now (minus the {{lif}} initiation fee).',
        ['principal', 'lif'],
      ),
      borrowerYouReceiveOnAccept: tmpl(
        '{{principal}} when a lender accepts your request.',
        ['principal'],
      ),
      borrowerYouLockNow: tmpl('{{collateral}} as collateral, now.', ['collateral']),
      borrowerYouLockStarting: tmpl(
        '{{collateral}} as collateral, starting now.',
        ['collateral'],
      ),
      borrowerYouMayOwe: tmpl(
        '{{principal}} plus up to ~{{interest}} interest by the due date.',
        ['principal', 'interest'],
      ),
      borrowerYouCanLose: tmpl(
        'Your {{collateral}} collateral if you do not repay on time.',
        ['collateral'],
      ),
      borrowerWhenEndsAccept: tmpl(
        'Repay within {{duration}} (grace period: {{grace}}), then claim your collateral back.',
        ['duration', 'grace'],
      ),
      borrowerWhenEndsPost: tmpl(
        'Repay within {{duration}} of acceptance (grace period: {{grace}}), then claim your collateral back.',
        ['duration', 'grace'],
      ),
      lenderYouReceive: tmpl(
        'Up to ~{{interest}} interest if the borrower repays on time, plus your {{principal}} back.',
        ['interest', 'principal'],
      ),
      lenderYouLockAccept: tmpl('{{principal}} lent to the borrower, now.', ['principal']),
      lenderYouLockPost: tmpl(
        '{{principal}} now, until your offer is accepted or you cancel it.',
        ['principal'],
      ),
      lenderCollateralLock: tmpl('They lock {{collateral}}.', ['collateral']),
      // #2421 — a refinance request's collateral, from the offer's recorded
      // carry-over decision.
      lenderCollateralCarriedOver: tmpl(
        'Their {{collateral}}, already locked under loan #{{loanId}}, carries over to your loan — it is not a new pledge.',
        ['collateral', 'loanId'],
      ),
      lenderCollateralFreshPledge: tmpl(
        'They lock a new {{collateral}} for your loan; the collateral under loan #{{loanId}} goes back to them when that loan closes.',
        ['collateral', 'loanId'],
      ),
      lenderCollateralMustLock: tmpl('They must lock {{collateral}}.', ['collateral']),
      lenderWhenEndsAccept: tmpl(
        'Repayment is due within {{duration}} (grace period: {{grace}}). You then claim your funds.',
        ['duration', 'grace'],
      ),
      lenderWhenEndsPost: tmpl(
        'Repayment is due {{duration}} after a borrower accepts (grace period: {{grace}}). You then claim your funds.',
        ['duration', 'grace'],
      ),
      youLockCollateral: tmpl('you lock {{collateral}} as collateral', ['collateral']),
      theyLockCollateral: tmpl('they lock {{collateral}} as collateral', ['collateral']),
      rateOutOfRange: tmpl(
        'Enter a number between 0 and {{max}} — the protocol caps rates at {{max}}% yearly.',
        ['max'],
      ),
    },
    lender: {
      assetLabel: 'Asset to lend',
      amountLabel: 'How much do you want to lend?',
      amountHint: 'This amount is locked while your offer is open. Cancel any time before acceptance.',
      rateLabel: 'Yearly interest rate you want (%)',
      collateralLabel: 'Collateral you require from the borrower',
      collateralHint: 'The borrower must lock this before they get your tokens.',
      acceptSubmitLabel: 'Fund this borrower',
    },
    borrower: {
      assetLabel: 'Asset to borrow',
      amountLabel: 'How much do you want to borrow?',
      amountHint: 'We’ll look for lenders offering close to this amount.',
      rateLabel: 'Highest yearly interest rate you’ll accept (%)',
      rateHint: 'Lenders offering at or below this rate can fund you.',
      collateralLabel: 'Collateral you will lock',
      acceptSubmitLabel: 'Borrow this now',
    },
    steps: {
      details: 'Details',
      offers: 'Offers',
      terms: 'Your terms',
      review: 'Review & sign',
      done: 'Done',
    },
    rowBorrow: 'Borrow',
    rowLend: 'Lend',
    // Offer-row main line: "Lend 100 mUSDC at 5% yearly" (the risk badge
    // renders after this text). action = rowLend/rowBorrow.
    rowMainLine: tmpl('{{action}} {{amount}} at {{rate}} yearly', ['action', 'amount', 'rate']),
    // Offer id chip in the offer-row sub-line ("· offer #40").
    offerNumber: tmpl('offer #{{id}}', ['id']),
    // Accept-mode banner opener — which side the caller is taking, with
    // the offer id in the template so each locale places it naturally.
    acceptingLendingOffer: tmpl('You’re accepting lending offer #{{id}}.', ['id']),
    fundingBorrowRequest: tmpl('You’re funding borrow request #{{id}}.', ['id']),
    // Security-leg labels interpolated into the token-security banner via
    // tokenSecurity.gate*(leg): "The loan asset …" / "The collateral …".
    securityLegLoanAsset: 'loan asset',
    securityLegCollateral: 'collateral',
    securityLegBasket: tmpl('collateral asset {{n}}', ['n']),
    counterAssetBorrowed: 'Borrowed asset',
    counterAssetCollateral: 'Collateral asset',
    liveFeesLoaded: 'Live fee terms loaded',
    liveFeesLoading: 'Loading live fee terms…',
    durationLabel: 'Duration',
    seeMatches: 'See matching offers',
    lookingForMatches: 'Looking for matches…',
    back: 'Back',
    selfCollateralError: 'The collateral must be a different asset than the one being borrowed — the protocol rejects same-asset offers.',
    collateralAmountLabel: 'Collateral amount',
    advancedOptions: 'Advanced options',
    allowPartialRepay: 'Allow the borrower to repay in parts',
    proRataInterest: 'Charge interest only for time used (pro-rata) instead of the full term',
    rentalWholeDaysNote: 'Rent is counted in whole days: part of a day counts as a full day, and at least one day is always charged.',
    // #2524 — the interest-schedule picker. Which schedules are open, and
    // why each closed one is closed, is the protocol's own cadence rule read
    // through `previewCadenceAdmission`; nothing here restates the rule.
    cadence: {
      legend: 'Interest payments',
      none: 'Once, when the loan is repaid',
      monthly: 'Every month',
      quarterly: 'Every quarter',
      semiAnnual: 'Every six months',
      annual: 'Every year',
      periodsNote:
        'On a schedule, each period’s interest is due at the end of that period. A period left unpaid past its grace can be settled by anyone, selling collateral to cover what is owed.',
      checking: 'Checking which interest schedules the protocol allows for these terms…',
      failed:
        'Couldn’t check which interest schedules the protocol allows for these terms, so only “once, when the loan is repaid” can be chosen for now.',
      unserved:
        'This network’s contracts don’t say which interest schedules they allow, so interest is paid once, when the loan is repaid.',
      switchedOffNote:
        'Paying interest in periods is switched off on this network, so interest is paid once, when the loan is repaid.',
      illiquidNote: tmpl(
        'Interest is paid once, when the loan is repaid. {{reason}}',
        ['reason'],
      ),
      refusal: {
        switchedOff: 'Switched off on this network.',
        illiquidBoth: 'Paying in periods needs both assets to be tokens the protocol can price, and neither is.',
        illiquidLending: 'Paying in periods needs both assets to be tokens the protocol can price, and the lent asset isn’t.',
        illiquidCollateral: 'Paying in periods needs both assets to be tokens the protocol can price, and the collateral isn’t.',
        illiquidKind: 'Paying in periods needs both the lent asset and the collateral to be tokens the protocol can price.',
        yearlyFloor: 'A loan longer than a year must pay interest at least once a year.',
        belowThreshold: tmpl(
          'Needs the smallest loan this offer can open to be worth at least {{threshold}}. It is worth about {{value}}.',
          ['threshold', 'value'],
        ),
        interval: tmpl('Needs a loan longer than {{days}} days.', ['days']),
        other: 'The protocol doesn’t allow this schedule for these terms.',
        unevaluated: 'The protocol couldn’t check this schedule for these terms, so it isn’t offered.',
      },
      selectedRefused: 'The schedule chosen isn’t allowed for these terms. Choose another one to continue.',
      selectedUnchecked:
        'The schedule chosen can’t be checked right now. Retry, or choose “once, when the loan is repaid”.',
      unitUnknown: 'in the protocol’s reference currency',
      receipt: tmpl('Interest payments: {{schedule}}', ['schedule']),
    },
    continueToReview: 'Continue to review',
    retry: 'Retry',
    beforeYouSign: 'Before you sign',
    preparingReview: 'Preparing your review…',
    waitingForWallet: 'Waiting for wallet…',
    receiptOweNothing: 'Nothing — the borrower owes you.',
    viewTransaction: 'View the transaction',
    viewPositions: 'View my positions',
    postAnother: 'Post another',
  },
  /** #4145 — how long lender offers on one pair took to fill (past facts). */
  deskAssetDepth: {
    title: tmpl('Lending in {{symbol}} on {{network}}', ['symbol', 'network']),
    titleNoSymbol: tmpl('Lending in this asset on {{network}}', ['network']),
    lede: 'Every pair with this lending asset on this network. Each figure is stated on its own, with the source it comes from.',
    figureHeading: 'Figure',
    amountHeading: 'Amount',
    sourceHeading: 'Source',
    groupWaiting: 'Waiting to lend',
    groupLent: 'Already lent',
    slotsAvailable: 'Auto-lend available, by the chain’s ledger',
    setAside: 'Set aside in lending balances',
    offers: 'Offers on the book',
    signed: 'Signed offers',
    flash: 'Available for flash loans',
    flashNotYet: 'Not available yet',
    lent: 'Lent now, on every route',
    lentFromSlots: 'Of it, from Auto-lend slots',
    lentInstant: 'Of it, through the instant market',
    sourceChain: 'Read from the chain',
    sourceChainAt: tmpl('Read from the chain at {{when}}', ['when']),
    sourceIndex: 'From the indexed record',
    loading: 'Loading…',
    chainUnknown: 'Could not be read from the chain',
    indexUnavailable: 'Could not be read from the index right now',
    indexMalformed: 'Came back in a form the app cannot check',
    tooMany: 'Not shown: more open offers than the view reads at once',
    replayPending: 'Not shown while the index re-reads which were taken or cancelled, after the network replaced some recent blocks',
    ruleChain:
      'The chain counts Auto-lend as of the start of today (UTC) and counts each lender’s balance once, however many slots it serves.',
    ruleSetAside:
      'Money set aside can serve every pair a lender has a slot on, so it is not split by pair; what slots could lend now is the part their open room allows.',
    ruleApart:
      'The chain figures and the offer figures are read at different times, so they are shown apart and never added together.',
    ruleLedger:
      'The ledger’s Auto-lend figure is not what a borrow will get: it can count a lender’s balance that is below the smallest fill of every slot that still has room, and slots whose terms are too new to fill yet. A borrow preview is the binding answer for one borrow.',
    ruleFlash: 'Flash loans are not on this network yet. This line shows their figure once they are.',
  },
  deskMarket: {
    title: 'Money waiting to lend on this pair',
    lede: 'What lenders could lend now, by rate and loan term, from Auto-lend slots, offers on the book and signed offers. Facts from the indexed record; no lender is named.',
    rangeLabel: 'Loan term',
    ranges: {
      'd1-7': 'Up to 7 days',
      'd8-30': '8–30 days',
      'd31-90': '31–90 days',
      'd91-180': '91–180 days',
      'd181-365': '181–365 days',
      'd366-plus': 'Over 365 days',
    },
    loading: 'Loading what lenders could lend…',
    unavailable:
      'This view could not be read right now. On a network whose index is still filling its Auto-lend record, it appears once that is done.',
    malformed: 'This view came back in a form the app cannot check, so it is not shown.',
    asOf: tmpl('From the indexed record through block {{block}} ({{when}}).', ['block', 'when']),
    asOfBlockOnly: tmpl('From the indexed record through block {{block}}.', ['block']),
    behind: 'This network’s index is behind, so these figures may miss recent changes.',
    tooMany: tmpl('{{source}}: not shown, because this pair has more than the view reads at once.', ['source']),
    replayPending: tmpl(
      '{{source}}: not shown while the index re-reads which of them were taken or cancelled, after the network replaced some recent blocks.',
      ['source'],
    ),
    empty: 'Nothing is waiting to lend on this pair for this loan term.',
    emptyPartial: 'No rate can be shown for this loan term from the sources that were read. The sources not read may hold money for it.',
    // The cap is checked when an offer is created and when a signed offer or
    // an Auto-lend slice becomes an offer; a stored offer is not re-checked
    // at match, so an offer listed before the cap fell can still open.
    capAbove: tmpl(
      'This network’s longest loan term is {{days}} days. New offers, signed offers and Auto-lend slots cannot open a loan in this range now. An offer already on the book from before the limit was lowered can still open one.',
      ['days'],
    ),
    capWithin: tmpl(
      'This network’s longest loan term is {{days}} days. New offers, signed offers and Auto-lend slots open loans only up to it. An offer already on the book from before the limit was lowered can still open a longer one.',
      ['days'],
    ),
    capUnknown:
      'This network’s longest loan term has not been read yet. New offers, signed offers and Auto-lend slots cannot open a loan above it.',
    rateHeading: 'Rate (yearly)',
    amountHeading: 'Amount',
    depthHeading: 'At this rate or lower',
    sourceAutoLend: 'Auto-lend slots',
    sourceOffers: 'Offers on the book',
    sourceSigned: 'Signed offers',
    atLeast: tmpl('at least {{rate}}', ['rate']),
    slotsOneTerm: tmpl('{{count}} slots, lending up to {{days}} days', ['count', 'days'], {
      one: '{{count}} slot, lending up to {{days}} days',
    }),
    slotsTerms: tmpl('{{count}} slots, lending up to {{min}}–{{max}} days', ['count', 'min', 'max']),
    instantPart: tmpl('{{amount}} of it also fills instant borrowing.', ['amount']),
    offerCount: tmpl('{{count}} offers', ['count'], { one: '{{count}} offer' }),
    moreRows: tmpl('{{count}} higher rates are not listed.', ['count'], { one: '{{count}} higher rate is not listed.' }),
    lenders: tmpl('Auto-lend money here comes from {{count}} lenders.', ['count'], {
      one: 'Auto-lend money here comes from {{count}} lender.',
    }),
    idleSlots: tmpl('{{count}} more Auto-lend slots cover this term but have no money to lend now.', ['count'], {
      one: '{{count}} more Auto-lend slot covers this term but has no money to lend now.',
    }),
    amountUnknownDecimals: 'amount not shown (token details not read)',
    depthCaption: 'Money waiting at each rate or lower, from the rows above.',
    ruleSlots:
      'An Auto-lend slot lends at any term from one day up to its longest, never more than 365 days, so the same money shows in every term it covers.',
    ruleBalance:
      'A lender’s lending balance can serve several slots; here it is counted once per loan term, going to their lowest-rate slots first.',
    ruleLinked:
      '“At least” marks slots and offers that follow a market rate: they lend at the rate shown or the market rate plus their margin, whichever is higher. An offer whose link the index has not recorded is shown the same way.',
    ruleOffers:
      'An offer shows under its own loan term. A signed offer’s money is checked only when someone takes it.',
    pausedOn:
      'This network is paused, so no loan opens from the money shown here until it resumes, whatever the switches below say.',
    pausedOff: 'This network is not paused.',
    pausedUnknown: 'Whether this network is paused could not be read.',
    autoLendOn: 'Auto-lend is on for this network.',
    autoLendOff: 'Auto-lend is off for this network, so slots do not lend now.',
    autoLendUnknown: 'Whether Auto-lend is switched on could not be read.',
    instantOn:
      'The instant market is on for this network. It serves only pairs whose two assets are both on the network’s blue-chip list, which this view does not check.',
    instantOff: 'The instant market is off for this network, so no slot fills instant borrowing now.',
    instantUnknown: 'Whether the instant market is switched on could not be read.',
    matchingOn: 'Matching is on for this network.',
    matchingOff: 'Matching is off for this network, so neither Auto-lend slots nor the instant market fill now.',
    matchingUnknown: 'Whether matching is switched on could not be read.',
    linkedOutOfDepth: tmpl(
      '{{amount}} in “at least” rows is left out of the running totals and the chart: its rate may be above the rates listed after it.',
      ['amount'],
    ),
  },
  lenderWait: {
    title: 'How lender offers on this pair fared',
    notice: 'Past facts, not a forecast: what happened to lender offers posted on this pair. It says nothing about how long yours will take.',
    windowLabel: tmpl('Last {{days}} days', ['days']),
    medianLabel: 'Half of the filled offers filled within',
    middleHalf: tmpl('The middle half filled between {{fast}} and {{slow}} after posting.', ['fast', 'slow']),
    counts: tmpl(
      '{{posted}} offers posted: {{filled}} filled, {{cancelled}} cancelled, {{expired}} expired, {{open}} still open.',
      ['posted', 'filled', 'cancelled', 'expired', 'open'],
    ),
    lenders: tmpl('Posted by {{count}} different wallets.', ['count'], { one: 'Posted by {{count}} wallet.' }),
    noneFilled: 'None of these offers has filled.',
    withheld: tmpl('Not enough activity to show: fewer than {{min}} offers were posted.', ['min']),
    notComputed: 'No figure for this pair yet: no lender offer has been counted here.',
    behind: 'This network’s index is behind, so no figure is shown.',
    historyIncomplete:
      'Not shown: this network’s record of lender offers does not reach back to the start of this window, so its counts would be incomplete.',
    unavailable: 'The figure could not be read right now.',
    malformed: 'The figure came back in a form the app cannot check, so it is not shown.',
    leftOut: tmpl(
      'Left out: {{oneAddress}} offers whose first fill was taken by the wallet that posted them, offers made at the moment they filled, and sale, offset and refinance offers.',
      ['oneAddress'],
    ),
    leftOutHeld: tmpl(
      'Also left out: {{count}} signed offers reserved for named wallets that filled, were cancelled or ended before they opened to everyone. A reserved offer counts from when it opens.',
      ['count'],
    ),
    rule: tmpl('Counted from offers posted in the window, at least {{min}} of them; times read as nearest rank.', ['min']),
    asOf: tmpl('Computed {{when}}.', ['when']),
    durUnderMinute: 'under a minute',
    durMinutes: tmpl('{{m}} min', ['m']),
    durHours: tmpl('{{h}} h {{m}} min', ['h', 'm']),
    durDays: tmpl('{{d}} d {{h}} h', ['d', 'h']),
    autoLendTitle: tmpl('Auto-lend money in {{asset}}, all pairs', ['asset']),
    autoLendScope: 'Money in Auto-lend slots only, across every pair, because one lending balance serves every pair with a slot. Money in offers on the book is covered above.',
    autoLendShare: tmpl('On average {{share}} of it was lent over the last {{window}} days.', ['share', 'window']),
    autoLendDays: tmpl(
      'From {{counted}} daily readings of the market ledger. {{empty}} readings held no Auto-lend money and have no share; days with no reading are left out, not filled in.',
      ['counted', 'empty'],
    ),
    autoLendWithheld: tmpl(
      'Not enough activity to show: fewer than {{min}} days with Auto-lend money in the last {{window}} days.',
      ['min', 'window'],
    ),
    autoLendStale: 'The latest reading of the market ledger is more than a day old, so no figure is shown.',
    autoLendNotComputed: 'No reading of Auto-lend money in this asset yet.',
    autoLendUnsettled: 'Some readings were taken at a block the network had not yet called settled.',
  },
  loanRow: {
    youRent: 'You rent',
    youRentOut: 'You rent out',
    // #2463 follow-up — the line under a "Past grace" row, by side (also the
    // badge's hover text). Grace having ended is a TIME fact; whether the
    // close-out can run right now also depends on things this row does not
    // read (a pause, an outage), so none says it CAN — each says it may and
    // points at the page. Closing out is permissionless, so none says only
    // the lender may.
    pastGraceLender:
      'The grace period has ended, so this position may now be closed out; its page shows whether that can be done right now. Anyone may close it out first.',
    pastGraceBorrower:
      'The grace period has ended, so anyone may now be able to close the loan out against the collateral. Its page shows whether you can still repay and where it stands.',
    pastGraceRenter:
      'The rental and its grace period have ended; your use of the NFT ended with the rental. Anyone may now be able to close it out, which settles the rental; its page shows where it stands.',
    // Shown as its own line on an open row while the chain's grace answer
    // is unread or failed: the loan may already be past grace, and the row
    // must not present its time label as the whole story.
    graceCheckingTitle:
      'Checking with the protocol whether this loan’s grace period has ended.',
    graceUnknownTitle:
      'The protocol could not be asked whether this loan’s grace period has ended, so it may already have; open the loan to see where it stands.',
  },
  settingsPage: {
    title: 'Settings',
    lede: 'Appearance, experience level, and more.',
    theme: {
      title: 'Theme',
      light: 'Light',
      dark: 'Dark',
      system: 'System',
    },
    experience: {
      title: 'Experience level',
      basic: 'Basic',
      advanced: 'Advanced',
      hint: 'Basic keeps every screen to the essentials. Advanced reveals more controls and market detail on the same pages — the rules of the protocol are identical in both.',
    },
    more: {
      title: 'More',
      claimsSub: 'Collect repayments, collateral, and rewards',
      offersSub: 'Browse every open offer on this network',
      vaultSub: 'Where your assets sit — totals, locked, and free',
      vpfiSub: 'Optional fee discounts, which start with the rewards phase',
      activitySub: 'Everything your wallet has done on Vaipakam',
      riskAccessSub: 'Choose how risky the assets in your deals may be',
      helpSub: 'Plain-language answers and build info',
      dataRightsSub: 'Download or erase what this app stores in your browser',
    },
  },
  common: {
    back: 'Back',
    tryAgain: 'Try again',
    // #3922 — shown beside a failure that came from the app's own services
    // (the indexer or the agent), and nowhere else.
    serviceReference: tmpl('Reference {{reference}}. Quote it if you contact support.', ['reference']),
    // #3922 — a failed read says when there is no reference to quote,
    // rather than leaving it blank.
    readNoAnswer: 'The indexer did not answer, so there is no reference for this read.',
    readNoReference: 'The indexer answered with an error but gave no reference for this read.',
    chainReadFailed: 'The network read failed; there is no reference for it.',
    chainReadAlsoFailed: 'The network read failed too; there is no reference for it.',
    waitingForWallet: 'Waiting for wallet…',
    // Fallback chain label when a chain id has no known name (offer-row,
    // rental prepay). "#42" style, so the number reads as an id.
    networkFallback: tmpl('network #{{id}}', ['id']),
    // Fallback shown when a value (e.g. the connected chain id) is not known.
    unknown: 'unknown',
    // #2389 r3 / #2390 — a typed amount with more decimals than the token
    // has. Refused, never rounded into a different amount; shared by every
    // money input through AmountPrecisionHint.
    amountTooPrecise: tmpl(
      '{{symbol}} can’t be split that finely — use at most {{decimals}} decimal places.',
      ['symbol', 'decimals'],
    ),
    // #3242 — an offer below the protocol's smallest offer value. The
    // figure is the live floor in the offer's token, from the protocol.
    amountBelowOfferFloor: tmpl(
      'The smallest offer the protocol accepts in this token is {{min}} {{symbol}}. Enter at least that much.',
      ['min', 'symbol'],
    ),
  },
  stepNav: {
    progressAria: 'Progress',
    // Compact one-line step indicator (phones): "Step 2 of 4 — Review".
    progress: tmpl('Step {{current}} of {{total}} — {{label}}', ['current', 'total', 'label']),
  },
  checklist: {
    ready: 'Ready',
    needsAttention: 'Needs attention',
    checking: 'Checking',
  },
  assetPicker: {
    placeholder: 'Choose an asset…',
    pasteOption: 'Paste a token address…',
    faucetBadge: 'Faucet test token',
    invalidAddress: 'Enter a valid contract address — “0x” followed by 40 hex characters.',
    // aria-label for the contract-address field, prefixed by the asset label.
    contractAddressAria: tmpl('{{label}} contract address', ['label']),
  },
  /* Public transparency dashboard (#1959). Wallet-free and a marketing
     deep-link target, so every string here is read by people who have
     never connected — it translates like the rest of the app. */
  analytics: {
    title: 'Protocol analytics',
    lede: tmpl(
      'Live figures for chain {{chain}}: counts from the public indexer, and token and fee figures read straight from the platform contract. No wallet needed — anyone can query the same sources.',
      ['chain'],
    ),
    refresh: 'Refresh',
    unreachable:
      'The indexer did not answer, so no figures are shown. Nothing is inferred from the silence — an unreachable indexer is not evidence of zero activity.',
    loading:
      'Reading the latest figures from the public indexer…',
    uninitialized:
      'The indexer answered, but has not read any blocks yet, so there are no figures to show. That is a fact about the indexer, not about the protocol — a database that has ingested nothing would report zero of everything, which is exactly why those zeros are withheld here rather than displayed.',
    contractLabel: 'Diamond contract',
    notReported: 'not reported',
    /* Round 54 P2 — kept SEPARATE from "not reported", because they are
       different facts about the indexer and this page's whole business
       is not blurring those. "Not reported" means the field was absent.
       This one means it arrived and could not be a count — negative,
       fractional, or not a finite number — so the figure is withheld and
       the reason is the producer's, not a gap. Telling a reader a value
       was missing when it was in fact impossible would hide a defect in
       the very system the page exists to let them audit. */
    notUsable: 'reported, but not a usable count',
    loansHeading: 'Loans',
    offersHeading: 'Offers',
    offersScope:
      'On-chain offers only. Gasless signed orders are not counted here, though they are fillable and do appear in the offer book.',
    active: 'Active',
    repaid: 'Repaid',
    defaulted: 'Defaulted',
    liquidated: 'Liquidated',
    settled: 'Settled',
    total: 'Total',
    erc20Active: 'ERC-20 loans active',
    // Round 41 P2 — the indexer counts an active row whose lending
    // asset is still the `'0x'` placeholder, but excludes it from both
    // typed subtotals. Naming the difference is the whole point: an
    // unexplained gap on a transparency page is worse than the gap.
    unclassifiedActive: 'Active, type not yet read',
    unclassifiedActiveNote:
      'Some active loans arrived before the indexer had read what asset they are in, so they are counted in the total but not yet in either type below it. They move into the right one as the details are filled in.',
    // Self-review, 2026-09-09. The residual used to be clamped with
    // `Math.max(0, …)`, which is right that a negative count must not be
    // rendered and wrong about what to do instead: it folds "the
    // endpoint contradicted itself" into "there is no residual", so
    // three counters that do not add up were shown side by side with
    // nothing saying so. A reader can do the subtraction themselves.
    //
    // The standing principle is that an unstated unknown is a defect, so
    // the page states it. Deliberately about the FIGURES rather than
    // about the reader's position: nothing here is at risk, the split is
    // simply not trustworthy, and saying more than that would be its own
    // invention.
    activeSplitContradiction: 'These counts do not add up',
    activeSplitContradictionNote:
      'The totals below disagree: the loans broken down by type add up to more than the number of active loans they are meant to be part of. That is a fault in how these figures were counted, not in any loan — nothing here is at risk, and this page cannot tell you the correct split until the counts agree. The total and the breakdown are both shown as reported so you can see the discrepancy rather than take our word for it.',
    nftRentalsActive: 'NFT rentals active',
    accepted: 'Accepted',
    cancelled: 'Cancelled',
    expired: 'Expired',
    consumedBySale: 'Consumed by sale',
    fullyFilled: 'Fully filled',
    // Round 28 P2 — this is a settlement state (a liquidation sale
    // that failed and left the collateral held for retry or
    // distribution), not a row whose metadata is still loading.
    // "Awaiting details" invited a reader of the transparency page to
    // dismiss exposed collateral as an indexing gap.
    fallbackPending: 'Settlement pending',
    internalMatched: 'Internally matched',
    other: 'Other',
    // An offer the chain still calls active, whose expiry the indexer
    // never managed to read. Named rather than counted as active,
    // because nothing has established it is still fillable.
    activeUnknownExpiry: 'Active, expiry unknown',
    // Says what the offer Total actually counts. Cancelled offers are
    // dropped from the index once they are past the retention window,
    // so this figure is the records currently held — not every offer
    // ever made. A page whose claim is that its numbers can be checked
    // must not let "Total" be read as a lifetime count it is not.
    offersRetentionNote:
      'Total counts the offers currently on record. Cancelled offers are dropped from the index after about a month, so this is not a lifetime count — it can go down as old cancellations age out.',
    transparencyHeading: 'Transparency',
    transparencyBody:
      'The loan, offer and recycling figures above are read from the public indexer API, which is keyless and open-CORS. You do not have to trust this page — query the same endpoints yourself and compare. The token and fee figures below are read from the contract itself.',
    cursorBlock: 'Indexer cursor block',
    lastIngest: 'Last ingest',
    chain: 'Chain',
    unknown: 'unknown',
    caveat:
      'These counts are as current as the cursor above, not as current as the chain. If the last ingest is old, the numbers are old — that is why the age is shown here rather than left for you to guess. Settlement figures come from indexed events, so a state change that has not been ingested yet will not appear.',
    ageSeconds: tmpl('{{n}}s ago', ['n']),
    ageMinutes: tmpl('{{n}} min ago', ['n']),
    ageHours: tmpl('{{n}} h ago', ['n']),
  },
  /* #2437 — the VPFI token and treasury-fee figures on /analytics, read
     from the platform contract's own view functions at one stated block.

     COPY GATE (RL-6, VPFITokenomicsRedesignResearch.md §A.4): supply and
     fee-flow transparency only. Never a price, a return, scarcity or a
     purchase; nothing implies anyone decides an amount. Every caveat that
     can make a figure lower than the truth is stated beside it. */
  chainFigures: {
    heading: 'Read from the contract',
    intro:
      'These figures do not come from the indexer. They are read straight from the platform contract on this chain, all at the one block named here, through public view functions anyone can call.',
    loading: 'Reading the contract…',
    unreachable:
      'The contract could not be read just now, so none of these figures are shown. That is a fact about the connection, not about the figures.',
    readAt: 'Read at block',
    readAge: 'Age of this reading',
    views: 'View functions read',
    tokenHeading: 'VPFI token',
    tokenAddress: 'Token contract',
    totalSupply: 'Total supply on this chain',
    cap: 'Supply cap',
    headroom: 'Can still be minted under the cap',
    minter: 'Address allowed to mint',
    noMinter: 'none set',
    canonicalNote:
      'VPFI is issued on this chain. New VPFI can be minted only by the address above, and never past the cap.',
    mirrorNote:
      'VPFI is not issued on this chain. It arrives here by bridge from the chain where it is issued, so the supply shown is the amount on this chain only. The cap and the address allowed to mint belong to that chain, and this page shows them when it is read for that chain.',
    unbound: 'No VPFI token is set up on this chain.',
    tokenUnread: 'The token figures could not be read from the contract.',
    feesHeading: 'Fees collected',
    feesTotal: 'Since fee records began',
    fees24h: 'Last 24 hours',
    fees7d: 'Last 7 days',
    feesUnread: 'The fee figures could not be read from the contract.',
    feesUnit: tmpl(
      'Each fee is valued in {{unit}} at the moment it was collected, and is not valued again later.',
      ['unit'],
    ),
    feesUnitUnknown:
      'Each fee is valued in the platform\'s reference currency at the moment it was collected. That currency could not be read, so no unit is shown.',
    feesLowerBound:
      'A fee the platform could not value at that moment is not in these figures; where there is one, the figure says “at least” and how many were left out. The 24-hour and 7-day figures add up at most the latest 10,000 fee records, so on a very busy chain they can be lower than what was collected. If the reference currency has ever been changed, fees from before the change are counted in the old one.',
    treasury: 'Treasury',
    treasuryExternal:
      'Fees are sent to this address as they are collected. It is an ordinary address you can check on the explorer, so this page shows no balance for it.',
    treasuryDiamond: 'The platform contract keeps its own fees.',
    held: 'Fees held by the contract, at current value',
    heldNote:
      'Counts only assets that appear in loans open right now, each at its current value, and includes amounts the contract has placed elsewhere on the treasury\'s behalf. An asset no longer in an open loan is not counted, so this can be lower than what is held.',
    atLeast: tmpl('at least {{value}} ({{n}} not valued)', ['value', 'n']),
    treasuryUnset: 'No treasury address is set on this chain.',
    treasuryUnread: 'The treasury address could not be read from the contract.',
    belowPrecision: tmpl('less than {{n}}', ['n']),
  },
  /* M5 (#1218 / #1349) — the public recycling account on /analytics.
     Ported from the retired dashboard's `recycling.*` keys, with two
     defects fixed: both recovery reservations are now listed beside the
     remainder they are subtracted from, and "is the pool backed?" is the
     indexer's answer (by the comparison the custody arrangement selects)
     rather than one this page worked out itself.

     COPY GATE (RL-6, VPFITokenomicsRedesignResearch.md §A.4): programme
     longevity and bookkeeping only — never yield, rate, income, supply,
     scarcity or price; nothing here is sized by holding, offers a
     purchase, or implies anyone decides an amount. "Drawn" is what the
     programme committed, not supply.

     HONESTY GATE: a figure that is not determined says WHY in its own
     cell. The retired dashboard left those cells blank under a footnote
     saying blanks were not zeros; a blank reads as zero to anyone who
     skips the footnote, so each refusal now carries its reason where it
     is shown. */
  recycling: {
    title: 'Recycling account',
    lede: 'Where each day’s reward pool came from, and how much of it was drawn. Figures are recorded as the programme runs; nothing here is decided after the fact.',
    loading: 'Loading the recycling account…',
    unavailable:
      'The recycling account is not available right now. Nothing is shown rather than showing zeros, which would look like a quiet programme.',
    scopeLocalOnly:
      'This deployment has not closed a programme day itself, so programme-wide totals are not available from it. What it observed locally is shown instead.',
    scopeEmpty:
      'This deployment has not recorded any programme day yet, so programme-wide totals are not available from it.',
    absorbedTotal: 'Absorbed into the recycling balance',
    drawnTotal: 'Drawn from the scheduled floor',
    // The two programme-wide totals on a deployment that cannot state
    // them. Shown as DECLINED, with the reason, rather than omitted or
    // printed as the 0 the endpoint leaves there — a declined total and
    // a zero one are opposite claims.
    totalDeclined:
      'Not stated here: this deployment has not closed a programme day itself, so it cannot give a programme-wide figure.',
    absorbedLocal: 'Absorbed on this deployment',
    absorbedMirror: 'Absorbed on other reward chains',
    absorbedPreLaunch: 'Absorbed on this deployment before the schedule started',
    runway: 'Programme longevity',
    runwayDays: tmpl('About {{days}} days of the recent daily pool', ['days']),
    // A positive runway under a tenth of a day: labelled, never "About 0".
    runwayBelowPrecision: tmpl(
      'Less than {{days}} days of the recent daily pool',
      ['days'],
    ),
    runwaySelfFunded: 'Self-funding — the scheduled floor is currently zero',
    runwayNoArmedDays:
      'Not calculable yet: no closed day has run under the committed schedule.',
    runwayAttributionRebuilding:
      'Not calculable yet: the attribution records are still being rebuilt.',
    runwayUnknown: 'Not calculable from the records available.',
    runwayUnrecognised: tmpl(
      'Not calculable from the records available (reason code: {{code}}).',
      ['code'],
    ),
    splitScopeNote:
      'The two figures above count every day on record, including days that have not closed yet. The combined total counts only days that have closed. That is why the parts add up to more than the total here — a difference in what each figure covers, not a discrepancy.',
    coverageFrom: tmpl(
      'Records begin at programme day {{day}}. Earlier days are not shown rather than shown as quiet.',
      ['day'],
    ),
    // The window is stated from the day range the indexer actually served,
    // never from the number of days requested: a deployment with five
    // recorded days answering a 30-day request shows five rows, and "the
    // most recent 30 days" would describe a table that is not on screen.
    windowRange: tmpl('The table covers programme days {{from}} to {{to}}.', [
      'from',
      'to',
    ]),
    windowSingleDay: tmpl('The table covers programme day {{day}}.', ['day']),
    // Scope-dependent second sentence. "Whole programme" is true only where
    // the programme-wide totals are actually displayed (global scope); on a
    // local-only deployment those totals are declined, and what remains
    // above is this deployment's own absorption record — every recorded
    // day, not only the table's. An empty deployment shows no table, so it
    // carries neither sentence.
    windowTotalsWholeProgramme: 'The totals above are for the whole programme.',
    windowTotalsRecordedHere:
      'The absorbed figures above count every day recorded here, not only the days in the table.',
    tableCaption: 'Per-day composition of the reward pool, by programme day',
    colDay: 'Programme day',
    colFloor: 'Scheduled floor',
    colRecycled: 'Recycled portion',
    colSelfFunded: 'Self-funded share',
    colDrawn: 'Drawn',
    colAbsorbedLocal: 'Absorbed here',
    colAbsorbedMirror: 'Absorbed elsewhere',
    colAbsorbed: 'Absorbed (combined)',
    dayLabel: tmpl('Day {{day}}', ['day']),
    estimateBadge: 'estimate',
    // Per-cell refusals. Each names its reason in the cell itself.
    cellNoPool: 'no pool — the day has not closed',
    cellEmptyPool: 'not applicable — the day’s pool was empty',
    cellNotCommitted: 'none committed — estimate',
    cellMirrorPending: 'not reported until the day closes',
    cellCombinedPending: 'not combined until the day closes',
    noRecordedDays: 'No programme day has been recorded yet in this window.',
    belowPrecision: tmpl('less than {{min}}', ['min']),
    sharePct: tmpl('{{pct}}%', ['pct']),
    // A positive share that rounds down to zero tenths — labelled, never
    // "0%". Shared with the loop-closure proportions.
    shareBelowPrecision: tmpl('less than {{min}}%', ['min']),
    // The footnote is split so each badge's explanation appears only when
    // a row on screen carries that badge; the cell rules always apply.
    footnoteEstimate:
      'An “estimate” day is one the programme had scheduled but not yet committed to, so nothing is shown as drawn for it.',
    footnoteCells:
      'Where a figure is not determined, its cell says why — no unknown is shown as a blank or as zero. Amounts are in VPFI, shown to four decimal places; a positive amount smaller than that is labelled as such rather than shown as zero.',
    drawnBounds:
      'What was drawn is what the day committed, not what was finally paid, and it can differ in both directions. It reads high near the lifetime issuance limit, where the amount finally transferred is trimmed below what was committed. It reads low for a day whose chain contribution was zeroed and later made good by a separate disbursement, and for a cross-chain payment that was stranded and re-sent, because no commitment was recorded for that value. It is therefore not an upper bound, and anything built on it should expect both.',

    // ── The retained reserve and the tokens behind it ──────────────────
    backingHeading: 'The retained reserve and the tokens behind it',
    platformRetained: 'Retained by the platform',
    outstandingRecycled: 'Committed to users, not yet paid out',
    keeperBudget: 'Set aside inside the pool for upkeep',
    bucketLabel: 'Recycled pool',
    retainedNote:
      'Retained by the platform is the recycled pool, less what is committed to users and not yet paid out, less the share set aside for upkeep, floored at zero. Every amount it subtracts is listed here so the figure can be checked.',
    vpfiBalance: 'VPFI held by the platform contract',
    strandedRecoveryReserved: 'Reserved: value held back mid-transfer, awaiting its return',
    recoveryPositionReserved: 'Reserved: earmarked against the recovery position',
    olderReading: 'not determinable — this reading predates the figure',
    outsideBucket: 'Platform contract balance after the amounts set against it',
    // Which amounts the remainder above subtracts depends on where reward
    // custody is held, so the note says which — and, when the reading
    // does not record it, says that instead of guessing.
    outsideBucketNoteDiamond:
      'This is the platform contract’s balance less the recycled pool and both reservations listed above, floored at zero. It is not a measure of free or unclaimed value: value the platform holds for users in other ways still sits inside it.',
    outsideBucketNoteHolder:
      'This is the platform contract’s balance less the value held back mid-transfer, floored at zero — the recycled pool and the recovery earmark are held at the custody address, not in this balance. It is not a measure of free or unclaimed value: value the platform holds for users in other ways still sits inside it.',
    outsideBucketNoteUnknown:
      'This is the platform contract’s balance less whichever of the amounts listed above are held in it, floored at zero. Which ones apply depends on where reward custody is held, which this reading does not record. It is not a measure of free or unclaimed value.',
    strandedLabel: 'Released from the pool and never credited back',
    custodyLabel: 'Where reward custody is held',
    custodyDiamond: 'In the platform contract — custody has not moved',
    custodyHolder: 'At the dedicated custody address',
    custodyUnknown: 'Not determinable — this reading does not record it',
    // Codex #2521 r1 — the indexer names the schema update it is still waiting
    // for, so a stalled rollout is not mistaken for an ordinary old reading.
    custodyPendingMigration: tmpl(
      'Not determinable yet — the data service has not applied its schema update {{migration}}, so this reading cannot record where custody is held. The capture after that update will.',
      ['migration'],
    ),
    holderBalance: 'VPFI held at the custody address',
    holderAttributed: 'Attributed to the custody address',
    holderBalanceUnreadable: 'could not be read for this reading',
    holderNotDeterminable: 'not determinable for this reading',
    // Once custody has moved, the reserve is backed at the custody address,
    // not by the platform contract's balance. When that address could not be
    // read, the reserve is withheld rather than shown beside a balance that
    // does not back it — the pair is published together or not at all.
    retainedWithheldHolderUnread:
      'not shown — custody is at the dedicated custody address, and the balance behind this figure there could not be read for this reading. It is published only alongside that balance, never on its own.',
    holderAttributedWithheld:
      'not shown — the custody address’s balance it is set against could not be read for this reading',
    comparisonLabel: 'Comparison used',
    comparisonDiamond:
      'The platform contract’s balance against the recycled pool plus both reservations',
    comparisonHolder:
      'The custody address against everything attributed to it, and the platform contract against the reservation it keeps',
    backedLabel: 'Recycled pool fully backed?',
    backedYesDiamond:
      'Yes — the platform contract holds at least the recycled pool plus both reservations',
    backedYesHolder:
      'Yes — the custody address holds at least everything attributed to it, and the platform contract covers the reservation it keeps',
    backedShortDiamond: tmpl(
      'No — the platform contract is short by {{amount}} VPFI of the recycled pool plus both reservations',
      ['amount'],
    ),
    backedNo: 'No',
    backedShortHolder: tmpl(
      'The custody address holds {{amount}} VPFI less than is attributed to it.',
      ['amount'],
    ),
    backedShortHolderDiamond: tmpl(
      'The platform contract is short by {{amount}} VPFI of the reservation it keeps.',
      ['amount'],
    ),
    backedCustodyUnknown:
      'Not determinable: this reading does not record where reward custody is held, so which comparison applies cannot be chosen. Neither is assumed.',
    backedHolderBalanceUnknown:
      'Not determinable: custody is at the dedicated custody address, and that address’s balance could not be read for this reading.',
    backedSubtrahendUnknown:
      'Not determinable: an amount this comparison subtracts is missing from this reading.',
    backedNotServed:
      'Not determinable: this indexer does not publish the answer, and this page does not work it out for itself.',
    backedMalformed:
      'Not determinable: the published answer could not be read as a valid one.',
    asOfLabel: 'Chain state as of',
    asOfValue: tmpl(
      'Block {{block}} ({{at}}), read from contract {{contract}}. The platform reads these figures on a rotating schedule, so they trail the chain.',
      ['block', 'at', 'contract'],
    ),
    // #2210 — whether the block above is one the chain confirmed as settled.
    // Three states, never two: a reading that predates the record (or an
    // indexer that does not publish it) is "Not recorded", never "Yes". The
    // cause of a fallback is NOT named: it is taken on any failure of the
    // settled read, a timeout included, so a stated cause would be a guess.
    blockFinalityLabel: 'Block confirmed by the chain as settled',
    blockFinalitySettled: 'Yes',
    blockFinalityEstimated: 'No, estimated',
    blockFinalityUnknown: 'Not recorded',
    // Shown only beside "No, estimated": what an estimated block means for
    // the figures pinned to it.
    blockFinalityEstimatedNote:
      'The chain did not report a settled block when these figures were read, so the block is an estimate a fixed number of blocks behind the newest one. If the chain later reorganised past that point, these figures would describe a block that is no longer part of it.',
    backingUnavailable:
      'The retained reserve is not shown. It is published only alongside the tokens actually behind it, never on its own, and no current reading of those tokens is available to publish.',
    backingReasonNotCaptured: 'No reading of the chain has been taken yet.',
    backingReasonReadFailed: 'The latest reading of the chain could not be taken or stored.',
    backingReasonStale: 'The latest reading is older than the capture schedule allows.',
    backingReasonChainBehind: 'The chain the reading came from has stopped advancing.',
    backingReasonOtherDeployment:
      'The stored reading belongs to a different deployment of the platform contract.',
    backingReasonNotServed: 'This indexer does not publish the reading.',
    backingReasonMalformed: 'A figure in the reading is not a well-formed amount.',
    backingReasonIncomplete:
      'The reading is missing a figure, the moment it describes, or the contract it came from.',
    backingReasonUnrecognised: tmpl(
      'The indexer gave a reason this page does not recognise (reason code: {{code}}).',
      ['code'],
    ),
  },
  /* RL-2 (#1303) loop closure on /analytics, shown for the first time.
     Same copy gate and honesty gate as the recycling account above. The
     daily figure is a FLOW and the lifetime one a STOCK; the copy keeps
     them apart because they are not interchangeable. */
  loopClosure: {
    title: 'Loop closure',
    lede: 'How much of the reward VPFI paid out by claims stays inside the platform — kept in users’ vaults or absorbed back into the recycling balance.',
    loading: 'Loading the loop-closure figures…',
    unavailable:
      'The loop-closure figures are not available right now. Nothing is shown rather than showing zeros.',
    lifetimeRatio: 'Proportion still inside the platform, lifetime',
    retainedStock: 'Reward VPFI still held in users’ vaults',
    cumAbsorbed: 'Absorbed into the recycling balance, lifetime',
    cumDistributed: 'Paid out by claims, lifetime',
    notApplicable: 'not applicable — nothing paid out',
    measuresNote:
      'The daily proportion is a flow: of what claims paid out that day, the part kept in vaults or absorbed that day. The lifetime proportion is a stock: reward VPFI still held in vaults plus everything absorbed, over everything ever paid out. They measure different things, so neither can be read off the other.',
    lowerBoundNote:
      'Both are deliberately conservative. A reward that is spent on a platform fee the same day it lands is counted once, never twice, so these proportions can understate how much stays inside but never overstate it. They are rounded down.',
    daysNote:
      'Days here are calendar days in UTC — the day the tokens left the platform — not programme days, so they do not line up with the recycling account’s days.',
    windowNote: tmpl(
      'The table covers the most recent {{days}} calendar days, including days with nothing paid out.',
      ['days'],
    ),
    tableCaption: 'Per-day loop closure, by calendar day (UTC)',
    colDay: 'Day (UTC)',
    colDistributed: 'Paid out by claims',
    colKept: 'Kept in vaults',
    colAbsorbed: 'Absorbed',
    colRatio: 'Proportion kept inside',
    /* #1349 M5 — which days are KNOWN. The indexer states the moment before
       which every claim is recorded, and marks each day complete, still
       being recorded, or not yet reached. A day it has not recorded is
       never shown as zero or "nothing paid out": that would state as a fact
       something the record does not cover. */
    recordedBefore: tmpl(
      'Claims are recorded up to {{at}}. A day still being recorded shows its amounts so far and no proportion; a day the record has not reached yet shows as not yet recorded, never as zero.',
      ['at'],
    ),
    recordedBeforeUnknown:
      'The indexer has not yet stated how far its record of claims reaches, so no day is shown as complete.',
    dayPartial: 'still being recorded — amounts so far',
    ratioNotFinal: 'not final — the day is still being recorded',
    notRecorded: 'not yet recorded',
  },
  /* Public, read-only governance parameters (#1959). */
  protocolConsole: {
    title: 'Protocol console',
    lede: tmpl(
      'Current values for the protocol-wide settings governance can change on chain {{chain}}: fees, risk and price-oracle limits, durations, switches and the treasury. They come from the public indexer’s snapshot while it is current, and straight from the contracts when it is not; the line at the bottom of the page says which. Settings that differ per asset or per chain, the reward and recycling settings other than the day-close grace window, and the few protocol-wide settings the contracts offer no way to read are not shown here; the parameter reference lists them all. Public and read-only — no wallet needed, and no controls here change anything. Governance changes go through the timelock, not this page.',
      ['chain'],
    ),
    refresh: 'Refresh',
    reference: 'Parameter reference',
    // The off-state used to promise the reference "remains public" and
    // link to it. It does not: the marketing site's reference page reads
    // the SAME flag and redirects to its home page, so the only action
    // this posture offered could not deliver what it said (review round
    // 2 P2). Says nothing about the reference now, and offers no link.
    hiddenBody:
      'Parameter visibility is turned off on this deployment, so the live values are not shown here. This is a display setting only — the parameters themselves are on-chain and readable by anyone directly from the contracts.',
    unavailable:
      'Neither the public indexer’s snapshot nor the contracts on this chain could be read just now. Nothing is inferred from that — the values are unknown here, not unset on-chain.',
    /* #2074 — the snapshot was not current, so the page tried the contracts
       directly, and that failed too. What follows is the snapshot, with
       whatever warnings it carries. */
    chainReadFailed:
      'The indexer’s snapshot below is not current, and reading the contracts directly failed, so it is the latest account this page can give. Treat its values as possibly out of date.',
    oldSnapshot:
      'This snapshot is older than the indexer’s regular refresh, so it may be missing a recent governance change.',
    /* Round 65 P2 — the state between "here are the values" and "there is
       no snapshot", which used to be reported as the latter.

       The published snapshot arrived, but without the named values this
       page insists on. That happens when an older worker sends only the
       positional bundle, and — the case worth protecting — when the
       indexer withholds the names because a stored bundle's length no
       longer matches the current contract. Guessing at that point would
       show a real number under the wrong label, which is the one failure
       this page was built to avoid. Saying "no snapshot" instead was
       also wrong, just more quietly: it discarded the age, the block and
       the staleness verdict, all of which are real. */
    labelsUnavailable:
      'A configuration snapshot exists for this chain, but its values did not arrive with the names this page needs to label them. Rather than guess which number belongs to which setting — and risk showing a real value under the wrong name — the values are withheld. The provenance below is still accurate, and the parameters themselves remain readable directly from the contracts.',
    // Distinct from `undated` on purpose: this is the indexer telling us
    // the values ARE behind, not that their age is unknown.
    /* Round 64 P2 — this used to send readers to the parameter reference
       "for what is in force now", and that reference cannot answer the
       question. Its live-value pipeline reads THIS SAME `/config/:chainId`
       snapshot, rejects the zero-timestamp stale row, and falls back to
       the compile-time defaults — so it can display the original starting
       values at precisely the moment this console knows governance has
       moved them. Sending someone there for current values hands them a
       confident wrong answer instead of an admitted unknown, which is the
       one thing this page exists not to do.

       The reference is still the right place to understand what each knob
       MEANS and where it started. For what is in force right now, only
       the chain can say. */
    knownStale:
      'The indexer has seen a governance change that came after this snapshot, so these values are known to be out of date — not merely of uncertain age. Treat them as historical. For what is in force right now, read the parameters from the contracts on this chain, or on a public explorer; the parameter reference explains what each setting means and where it started, but it cannot tell you the current value.',
    undated:
      'This snapshot carries no usable timestamp, so there is no way to tell how old these values are. They may be current or they may be long superseded — read them as unverified rather than as the protocol’s present configuration.',
    stale:
      'This snapshot is more than a day old, so treat the values below as historical. Config changes normally reach the snapshot within one ingest scan.',
    notReported: 'not reported',
    feesHeading: 'Fees',
    treasuryFee: 'Treasury fee',
    treasuryFeeHint: 'Cut of interest at settlement.',
    // #4226 — the bundle carries the FIRST-PERIOD rate of the opening fee.
    loanInitiationFee: 'Loan opening fee, first-period rate',
    loanInitiationFeeHint: 'Charged once, at accept: the rate for a loan of the whole first period. A shorter loan pays it by the day.',
    lifFirstPeriod: 'Loan opening fee, first period',
    lifFirstPeriodHint: 'The days the first-period rate covers; a loan up to this term pays that rate by the day.',
    lifYearlyRate: 'Loan opening fee, yearly rate',
    lifYearlyRateHint: 'Added by the day after the first period: a longer loan pays the first-period rate plus this rate for each year beyond the first period, pro rata.',
    lifYearlyLimit: 'Loan opening fee, limit per year',
    lifYearlyLimitHint: 'The most the opening fee may come to for each year of the loan’s term.',
    liquidationHandlingFee: 'Liquidation handling fee',
    matcherFee: 'Matcher fee',
    matcherFeeHint:
      'Paid only to a third party who submits a match, never to the borrower or the lender of the loan: this share of the opening fee the borrower is charged. Accepting an offer yourself pays none, and neither does a borrower’s own instant borrow.',
    notificationFee: 'Notification fee (per loan side)',
    notificationFeeHint:
      'Charged in VPFI once per loan side, at the first paid-tier notification, to a wallet that agreed to pay it. This is the figure in force, which is the protocol’s default when governance has not set one.',
    vpfiValue: tmpl('{{amount}} VPFI', ['amount']),
    riskHeading: 'Risk',
    maxSlippage: 'Max liquidation slippage',
    maxIncentive: 'Most a liquidation’s caller is paid',
    volatilityLtv: 'Volatility LTV threshold',
    volatilityLtvHint: 'LTV at which the volatility collapse rule applies.',
    rentalBuffer: 'NFT rental buffer',
    minHealthFactor: 'Loan-admission health-factor floor',
    minHealthFactorHint:
      'The health factor a new loan must clear when it opens. Open loans keep the floor they opened under.',
    swapToRepaySlippage: 'Swap-to-repay max slippage',
    rateModel: 'Quote-time rate model',
    /* Codex #2683 r1 — the quote is a DORMANT opt-in: no offer path calls
       it today, so a registered model changes no rate. Said, so a set
       address does not read as live rate guidance. */
    rateModelHint:
      'A contract registered to suggest rates when offers are quoted. Nothing calls it yet, so even when one is set it changes no rate today. Not set means none is registered.',
    /* #2748 — the band a registered model's quote is clamped to. Two of the
       three knobs are percentage POINTS of APR and one is a share OF the
       market rate; the labels say which, because the console renders all
       three as a percent. */
    rateBandPointsCap: 'Rate band: cap (percentage points)',
    rateBandHint:
      'How far a registered rate model may move a quote from the market rate. Each side of the band is the smaller of this cap and the share of the market rate below, but never less than the floor. With the defaults, a 4% market allows 2% to 6%.',
    rateBandMarketShare: 'Rate band: share of the market rate',
    rateBandPointsFloor: 'Rate band: floor (percentage points)',
    riskAccessGate: 'Risk-access tiers',
    riskAccessGateHint:
      'While on, a wallet must have chosen a risk tier that covers the less liquid asset of a pair before it posts, accepts, matches, refinances or takes over a loan in it. Off skips this check everywhere.',
    /* How a liquidation ends a loan, and the liquidator discount. The discount tiers are LIQUIDITY tiers of the
       collateral's market, not VPFI tiers, so the labels say which. */
    liquidationHeading: 'Liquidation sizing and discounts',
    closingLine: 'Liquidation: line between a part sale and a full close',
    closingLineHint:
      'At or above this health factor and under 1, a liquidation sells only part of the collateral and the loan stays open. Below it, the loan is closed whole. A loan keeps the line it recorded when it opened.',
    closingTarget: 'Liquidation: health factor a part sale must reach',
    closingTargetHint:
      'A part sale that would leave the loan under this health factor is undone. A loan keeps the target it recorded when it opened.',
    verySmallDebt: 'Liquidation: very small debt',
    verySmallDebtHint:
      'A loan that owes this little, or one a part sale would leave owing this little, is closed whole',
    liqDiscountTier1: 'Liquidator discount, liquidity tier 1 (thinnest market)',
    liqDiscountTier2: 'Liquidator discount, liquidity tier 2',
    liqDiscountTier3: 'Liquidator discount, liquidity tier 3 (deepest market)',
    liqDiscountHint:
      'The discount on the collateral price a liquidator receives, by how deep the collateral’s market is: the thinner the market, the wider the discount. Paid in collateral at the liquidation, not from the treasury.',
    hfBpsValue: tmpl('health factor {{hf}} ({{bps}} bps)', ['hf', 'bps']),
    oraclesHeading: 'Price oracles',
    /* #3272 part 2 — every price comes from the price guard; the rows below
       its own are its settings, which the Diamond cannot change. */
    priceGuard: 'Price guard',
    priceGuardHint:
      'The contract every price the protocol uses comes from. The settings below this row are its settings, not the protocol’s: the protocol reads them and cannot change them.',
    priceGuardDelay: 'Price guard change delay',
    priceGuardDelayHint:
      'How long a proposed change to the price guard’s settings waits before anyone may apply it, so it can be reviewed and cancelled first. It can be zero on a test network, where a change applies at once.',
    priceGuardOwner: 'Price guard owner',
    priceGuardOwnerHint: 'May propose a change to the price guard’s settings. A change still waits the delay above.',
    priceGuardGuardian: 'Price guard guardian',
    priceGuardGuardianHint:
      'May cancel a proposed change, and may stop a secondary price source from counting at once. Cannot make a change or shorten the wait.',
    protocolRegistry: 'Protocol registry',
    protocolRegistryHint:
      'The registry that names the price guard. It is recorded once, when the protocol is set up. Pointing it at a different guard is the registry’s own delayed change, and the protocol refuses a guard that prices in another reference currency.',
    secondaryOracleMaxDeviation: 'Secondary-oracle max deviation',
    secondaryOracleMaxStaleness: 'Secondary-oracle max staleness',
    pythOracle: 'Pyth oracle',
    /* Codex #2683 r3 — the cross-check needs BOTH the oracle and the feed
       id; the contracts skip it when either is unset. */
    pythOracleHint:
      'Cross-checks the main price reading. It runs only while both this oracle and the feed id below are set; if either is not set, the cross-check is off.',
    pythFeedId: 'Pyth cross-check feed id',
    pythFeedIdHint:
      'The Pyth price feed the cross-check reads. Not set turns the cross-check off, even when an oracle is set.',
    pythMaxStaleness: 'Pyth max staleness',
    pythMaxDeviation: 'Pyth cross-check max deviation',
    pythConfidenceMax: 'Pyth confidence ceiling',
    sequencerUptimeFeed: 'Sequencer uptime feed',
    sequencerUptimeFeedHint:
      'On a layer-2 chain, holds prices back while the sequencer is down and for one hour after it comes back. Not set means there is no such guard.',
    /* #2680 — the feed registry and the keys the oracle asks it under. */
    feedRegistry: 'Price-feed registry',
    feedRegistryHint:
      'This chain’s own registry of price feeds. Which feed prices which token is recorded there, not in these settings, and each change to it waits a delay during which it can be vetoed.',
    feedRegistryPrimaryKey: 'Registry key for main prices',
    feedRegistryPrimaryKeyHint:
      'The key the registry is asked under for a token’s main price: the pricing anchor’s key. It is the reference currency’s own key unless the price guard was built with a separate anchor, which is then converted to the reference currency.',
    feedRegistryEthKey: 'Registry key for ETH prices',
    feedRegistryEthKeyHint: 'The key the registry is asked under for prices quoted in ETH.',
    wethContract: 'Wrapped ether (WETH) token',
    wethContractHint: 'The token the protocol treats as ETH when it prices assets.',
    limitsHeading: 'Limits and timing',
    autoPause: 'Auto-pause duration',
    /* #2843 — the cooldown between auto-pause windows (#2744), and when the
       one running ends. The hint says what it does NOT cover: a window
       opened under the manual pause neither waits nor starts a cooldown. */
    autoPauseCooldown: 'Auto-pause cooldown',
    autoPauseCooldownHint:
      'After an automatic pause that stopped the protocol ends, how long the incident monitor must wait before it may pause it automatically again. An automatic pause that starts while the protocol is already paused by hand neither waits for this nor starts it.',
    autoPauseAvailableAt: 'Next automatic pause allowed',
    autoPauseAvailableAtHint:
      'The earliest time the incident monitor may pause the protocol automatically again: when the last automatic pause that stopped it ended, plus the cooldown above. Changing the cooldown moves this time at once.',
    autoPauseNeverFroze: 'no automatic pause has stopped the protocol yet, so there is no cooldown to wait out',
    availableNow: tmpl('now (the cooldown ended {{when}})', ['when']),
    availableFrom: tmpl('not before {{when}}, in {{span}}', ['when', 'span']),
    maxOfferDuration: 'Max offer duration',
    minOfferValue: 'Smallest offer',
    minOfferValueHint:
      'The least an offer’s principal must be worth when it is posted or its amount is changed. It applies only to a liquid token with a price; NFTs and illiquid tokens are never refused for their value. Offers that come from an existing loan are exempt. Raising it closes no open offer.',
    maxOpenOffers: 'Open offers per wallet',
    maxOpenOffersHint:
      'The most offers one wallet may have open at once, every offer type counted. An expired offer counts until it is cancelled. Lowering it closes no open offer. Offers that come from an existing loan are exempt.',
    depthHeading: 'Loan-to-value by market depth',
    depthTieredLtv: 'Depth-tiered loan-to-value',
    depthTieredLtvHint:
      'While on, the most a new loan may borrow against its collateral follows how deep the collateral’s market is.',
    liquiditySlippage: 'Depth probe slippage',
    liquiditySlippageHint: 'The price move a trade of each size below may cause and still count as that tier.',
    twapWindow: 'Average price window',
    twapWindowHint: 'The window the market’s average price is taken over, to check the spot price against it.',
    twapConsistency: 'Allowed gap from average price',
    liquidityFloorSize: 'Trade size, lowest tier',
    liquiditySizeHint: 'The trade size a market must absorb for each tier.',
    liquidityTier1Size: 'Trade size, tier 1',
    liquidityTier2Size: 'Trade size, tier 2',
    liquidityTier3Size: 'Trade size, tier 3',
    tier1MaxInitLtv: 'Default starting loan-to-value cap, tier 1',
    tierMaxInitLtvHint:
      'Each depth tier’s cap on a new loan while no usable reading from other platforms exists. The tier’s own ceiling still bounds it.',
    tier2MaxInitLtv: 'Default starting loan-to-value cap, tier 2',
    tier3MaxInitLtv: 'Default starting loan-to-value cap, tier 3',
    tier1LiquidationLtv: 'Liquidation line, tier 1',
    tierLiquidationLtvHint:
      'The loan-to-value from which a loan of each tier can be liquidated. A loan keeps the line it recorded when it opened.',
    tier2LiquidationLtv: 'Liquidation line, tier 2',
    tier3LiquidationLtv: 'Liquidation line, tier 3',
    capLineMargin: 'Least gap between a starting cap and its liquidation line',
    capLineMarginHint: 'No starting cap may stand closer to its tier’s liquidation line than this.',
    leastCap: 'Lowest starting cap',
    leastCapHint: 'The starting cap of a loan whose collateral has no depth tier.',
    lendingLimit: 'Lending limit per asset',
    lendingLimitHint:
      'The most principal open loans with prices may owe in one asset, as a multiple of the trade size that asset’s market was shown to absorb. At the limit, new loans in it are refused; open loans are not touched.',
    internalMatch: 'Internal-match liquidation',
    internalMatchHint: 'Whether a loan due for liquidation may be closed against another loan inside the platform.',
    internalMatchFee: 'Internal-match fee per leg',
    internalMatchFeeHint: 'What each leg of an internal match pays the matcher. Zero is a fee of zero.',
    internalMatchFeeSet: 'Fee set by governance',
    flagsHeading: 'Feature flags',
    partialFill: 'Order matching (partial fill)',
    partialFillHint:
      'While off, the order matchers refuse and an accepted offer fills once. While on, a ranged offer can be filled across several matches. Ranged offers themselves are always on.',
    periodicHeading: 'Periodic interest',
    periodicInterest: 'Periodic interest payments',
    finerCadenceMinPrincipal: 'Minimum principal for shorter payment periods',
    finerCadenceMinPrincipalHint:
      'At or above this principal a lender may choose interest periods shorter than the mandatory one.',
    preNotifyDays: 'Advance reminder',
    preNotifyDaysHint: 'How many days before an interest checkpoint or a maturity date reminders go out.',
    numeraireHeading: 'Reference currency and pricing anchor',
    numeraire: 'Reference currency',
    numeraireHint:
      'The currency every value is measured in. It is fixed when the price guard is built and recorded once, so it cannot be switched on this deployment.',
    numeraireDenominator: 'Reference currency registry key',
    numeraireDenominatorHint: 'The key the price-feed registry knows the reference currency by.',
    numeraireFeed: 'Reference-currency ETH price feed',
    numeraireFeedHint: 'The Chainlink feed that prices ETH in the reference currency.',
    padEthFeed: 'Pricing anchor ETH price feed',
    padEthFeedHint: 'The Chainlink feed that prices ETH in the anchor currency.',
    padRateFeed: 'Pricing anchor to reference-currency rate feed',
    padRateFeedHint:
      'Converts prices in the anchor currency to the reference currency. Not set means the rate is worked out from the two ETH price feeds instead. Neither is used while the anchor and the reference currency are the same.',
    automationHeading: 'Automation',
    lenderIntentFills: 'Standing-intent fills',
    lenderIntentFillsHint:
      'Whether registered lending intents can be filled. Off stops intent fills; lenders can still register intents.',
    minIntentFill: 'Smallest intent fill',
    minIntentFillHint:
      'The least a standing intent’s smallest fill must be worth when it is registered. Both of its assets must also be priced. An intent registered before a change keeps its terms until it is set again.',
    autoRefinance: 'Auto-refinance',
    autoRefinanceHint:
      'Off stops the order matcher from completing refinances. A lender accepting a refinance request directly still goes through.',
    autoExtend: 'Auto-extend',
    autoExtendHint: 'Off blocks every in-place loan extension, including one the borrower asks for directly.',
    keepers: 'Keepers',
    /* Codex #2683 r3 — the pause's scope, as the parameter reference
       records it, so "paused" is not read as "every keeper key is inert". */
    keepersHint:
      'Paused stops keepers from acting on other people’s positions. Owners can still act on their own, and liquidation stays open to anyone. It does not stop a keeper key from submitting reward commitments, so a compromised key must also lose its keeper role.',
    paused: 'paused',
    running: 'running',
    keeperReward: 'Keeper reward payouts',
    keeperRewardHint: 'Off stops every keeper reward payout. Nothing else changes.',
    serviceCapacity: 'Service capacity posts',
    serviceCapacityHint:
      'Whether operators may post a service capacity amount. Off refuses new posts; an amount already posted can still be withdrawn.',
    prepayListing: 'Collateral sale listings',
    prepayListingHint:
      'Whether a borrower may list an NFT held as collateral for sale to repay the loan. Off refuses new listings and changes to one.',
    prepayListingBuffer: 'Listing price margin',
    prepayListingBufferHint:
      'How far above the amount owed a listing’s price must be, so interest added before a buyer fills it is still covered.',
    prepayListingBufferUnset: 'not set, so every new listing is refused',
    claimRun: 'Collection run by another',
    claimRunHint:
      'Whether a holder may allow anyone to run their side’s collection into the holder’s own vault after repayment. Off refuses new allowances and every such run; the holder’s own collection stays open.',
    baskets: 'Basket collateral',
    basketsHint:
      'Whether an offer may name a basket: two or three collateral tokens in place of one. Off refuses new basket offers and the opening of a loan from one already posted; basket loans already open keep every step.',
    basketLowestTier: 'Lowest tier in a basket',
    basketLowestTierHint:
      'The lowest liquidity tier an asset may have to be named in a basket, from 1 (thinnest) to 3 (deepest). It is checked when a basket offer or slot is posted and at every fill; basket loans already open keep every step.',
    rewardsHeading: 'VPFI fee tariff and rewards',
    fullTariff: 'Full VPFI fee tariff',
    fullTariffHint:
      'Shown as it acts: on only while its switch is on and this network is the main VPFI network. Off refuses every opt-in to the full tariff.',
    tariffK: 'Tariff factor per year',
    tariffKHint: 'The factor K in the full tariff: base initiation fee × years of term × K.',
    rewardHaircut: 'Loan-side reward ceiling reduction',
    recycleMargin: 'Platform recycling margin',
    claimHorizon: 'Reward claim horizon',
    claimHorizonHint: 'How long a reward stays claimable once it can be claimed, before notice to remove it may begin.',
    claimHorizonOff: 'off, so no claim clock runs and no reward is removed for age; a zeroed compensation day can still lapse',
    lapseScheduleVersion: 'Lapse schedule version',
    lapseScheduleVersionHint:
      'The schedule set on this network: the version a day closed here now would keep. Each change makes a new version; a closed day keeps its own. A reward mirror network does not set one: it keeps the schedule the canonical network sends with each day, so its lapse deadlines come from there.',
    lapseScheduleNone: 'none set on this network; on a reward mirror the deadlines come from the canonical network, so a zeroed day can still lapse',
    timesValue: tmpl('{{n}} times', ['n']),
    padSize: tmpl('{{amount}} in the pricing anchor', ['amount']),
    yes: 'yes',
    no: 'no',
    crossChainHeading: 'Cross-chain reporting',
    rewardGrace: 'Day-close grace window',
    rewardGraceHint:
      'How long a day’s cross-chain accounting may wait for a chain’s report before it is closed without it.',
    // #3606 — the remaining switches and bundles.
    rewardMessenger: 'Reward messenger',
    rewardMessengerHint: 'The only address allowed to deliver cross-chain reward reports and broadcasts to this network.',
    rewardBaseChain: 'Reward base network id',
    canonicalRewardChain: 'This network keeps the reward record',
    venuesHeading: 'Swap venues',
    pancakeswapV3Factory: 'PancakeSwap V3 factory',
    sushiswapV3Factory: 'SushiSwap V3 factory',
    venueOff: 'not set, so this venue is off',
    /* #2680 — the loan-default grace schedule. */
    graceHeading: 'Loan-default grace',
    graceSchedule: 'Grace schedule',
    graceNote:
      'How long after its end date a loan opened now can be defaulted, by the loan’s length. A loan takes the first row its length is under. A loan already open keeps the schedule it was opened with.',
    graceUnsetNote:
      'Not set, so a loan opened now takes the protocol’s documented default schedule below, in the first row its length is under. A loan already open keeps the schedule it was opened with.',
    graceUnder: tmpl('Loans under {{days}} days', ['days']),
    graceLongerLoans: 'All longer loans',
    treasuryHeading: 'Treasury',
    treasuryAddress: 'Treasury address',
    notSet: 'not set',
    // #2681 — the getter returns zero when governance never set the
    // window, and the protocol then applies its documented default. The
    // page names that default (Codex #2683 r3) and marks it as the default,
    // never as a configured value.
    unsetDefault: tmpl('{{value}} (not set, so the protocol’s documented default applies)', ['value']),
    /* Codex #2683 r3 — a setting whose change emits no event (#2685). */
    eventlessSnapshotNote:
      'Changing this setting announces nothing on chain, so this snapshot picks up a change only at its next scheduled refresh and can show the previous value until then.',
    numeraireUnits: tmpl('{{amount}} (reference-currency units)', ['amount']),
    /* Codex #2683 r1 — the contracts read an empty numeraire symbol as
       their USD default, so the page names it and says it is the default
       rather than calling the reference currency "not set". */
    numeraireDefault: tmpl('{{symbol}} (never changed, so the protocol’s default)', ['symbol']),
    feeRisesHeading: 'Announced fee rises',
    feeRises: 'Waiting rises',
    feeRisesNone: 'none',
    feeRisesNote:
      'A change that can make anyone pay more is announced here first and applies by itself on its date. A change that only lowers what is paid applies at once. The fees above are the ones in force now.',
    feeRiseValue: tmpl('now {{now}}; {{next}} from {{when}}', ['now', 'next', 'when']),
    feeRiseRewardBase: 'Pay of a liquidation’s caller, base rate',
    feeRiseInKindLender: 'Settlement in collateral: lender’s extra',
    feeRiseInKindPlatform: 'Settlement in collateral: platform’s part',
    feeRiseTier1Discount: 'Fee discount, VPFI tier 1',
    feeRiseTier2Discount: 'Fee discount, VPFI tier 2',
    feeRiseTier3Discount: 'Fee discount, VPFI tier 3',
    feeRiseTier4Discount: 'Fee discount, VPFI tier 4',
    feeRiseTier1Holding: 'VPFI needed for tier 1',
    feeRiseTier2Holding: 'VPFI needed for tier 2',
    feeRiseTier3Holding: 'VPFI needed for tier 3',
    feeRiseTier4Holding: 'VPFI needed for tier 4',
    feeRiseInvitedReduction: 'Opening fee reduction for an invited wallet',
    feeRiseFlashShare: 'Platform’s share of a flash fee',
    tiersHeading: 'VPFI discount tiers',
    // Shown when this network reports no platform token: the configured
    // tiers exist as settings, but the fee path applies none of them.
    tiersNotInstalled:
      'The platform token is not installed on this network, so none of these tiers applies: every fee is charged at its full rate.',
    // The token read failed: whether any tier applies is not known.
    tiersInstallUnknown:
      'We couldn’t check whether the platform token is installed on this network, so we can’t say whether any of these tiers applies.',
    tiers: 'Tiers',
    tierThreshold: tmpl('Tier {{n}} threshold', ['n']),
    // `{{amount}}` arrives in VPFI TOKEN units — `exactAmountString`
    // converts the 18-decimal base-unit string before it gets here. The
    // placeholder was named `raw` and the template said "(raw)" back
    // when the value really was base units; after the conversion that
    // label described the number as something it is no longer, which is
    // worse than no label at all on a page read for exact figures.
    tierValue: tmpl('{{amount}} VPFI → {{discount}} discount', ['amount', 'discount']),
    enabled: 'enabled',
    disabled: 'disabled',
    days: 'days',
    provenance: 'Read from the public indexer’s configuration snapshot',
    provenanceBlock: tmpl(' at block {{block}}', ['block']),
    // The age is stated in the SAME sentence as the source, so a reader
    // cannot take in where a figure came from without also taking in how
    // old it is. An undated snapshot says so rather than saying nothing.
    //
    // `{{age}}` ARRIVES AS A COMPLETE RELATIVE PHRASE — "12s ago",
    // "vor 12 s", "12 秒前" — because it comes from the same
    // `ageSeconds`/`ageMinutes`/`ageHours` templates the analytics page
    // renders on their own. So this wrapper must NOT add a relative
    // marker of its own. The first version did, in English and in all
    // nine translations at once, producing "taken 12s ago ago" and
    // "aufgenommen vor vor 12 s" everywhere.
    provenanceAge: tmpl(', taken {{age}}', ['age']),
    provenanceAgeUnknown:
      ', with no usable timestamp on it — so how current these values are is unknown',
    provenanceTail:
      '. The same endpoint is keyless and open-CORS, so you can verify any figure here independently rather than taking this page’s word for it.',
    /* #2074 — the figures came from the contracts, not the snapshot. Says
       when and at which block, then why the snapshot was not used. */
    chainProvenance: tmpl(
      'Read directly from the contracts on this chain at block {{block}}, {{age}}. Any figure here can be checked by calling the same contract on a public block explorer.',
      ['block', 'age'],
    ),
    chainWhyMissing:
      'The public indexer had no configuration snapshot for this chain, or could not be reached, so this page read the contracts instead.',
    chainWhyKnownStale:
      'The indexer’s snapshot was known to be out of date, so this page read the contracts instead.',
    chainWhyUndated:
      'The indexer’s snapshot carried no usable timestamp, so this page read the contracts instead.',
    chainWhyOld:
      'The indexer’s snapshot was older than its regular refresh, so this page read the contracts instead.',
    chainWhyUnlabelled:
      'The indexer’s snapshot arrived without the names this page needs, so this page read the contracts instead.',
    chainWhyIncomplete:
      'The indexer’s snapshot did not cover every setting shown here, so this page read the contracts instead.',
    bpsValue: tmpl('{{pct}}% ({{bps}} bps)', ['pct', 'bps']),
    hoursValue: tmpl('{{h}} h ({{s}}s)', ['h', 's']),
    minutesValue: tmpl('{{m}} min ({{s}}s)', ['m', 's']),
    secondsValue: tmpl('{{s}}s', ['s']),
  },
  // #4103 — the activity statement: one row per payment or receipt, with the
  // value at the event where the index has a price. Words: "statement" and
  // "activity export" only; nothing here classifies a row.
  statement: {
    title: 'Statement',
    lede: 'One row for each payment or receipt of your wallet on this network, for a period of up to one year. The figures come from the events the index has read. Where a figure is not known, its cell is empty and says why.',
    activityLink: 'Statement and activity export',
    periodLabel: 'Period',
    fromLabel: 'From',
    toLabel: 'To (included)',
    utcNote: 'Days are in UTC.',
    presets: {
      last30: 'Last 30 days',
      lastQuarter: 'Last quarter',
      thisYear: 'This year so far',
      lastYear: 'Last year',
    },
    assetLabel: 'Asset (optional)',
    assetPlaceholder: 'Token address',
    loanLabel: 'Loan (optional)',
    loanPlaceholder: 'Loan number',
    show: 'Show statement',
    loading: 'Loading the statement…',
    unavailable: 'We couldn’t load the statement right now. Please try again in a moment.',
    empty: 'No payments or receipts in this period.',
    colDate: 'Date (UTC)',
    colKind: 'What',
    colAmount: 'Amount',
    colValue: 'Value at the time',
    colLoan: 'Loan',
    directionIn: 'In',
    directionOut: 'Out',
    amountNotStated: 'Not stated',
    feeLabel: 'Fee:',
    counterLabel: 'In exchange:',
    loanNumber: tmpl('Loan #{{id}}', ['id']),
    viewTx: 'View transaction',
    rowsShown: tmpl('{{shown}} rows shown', ['shown']),
    loadMore: 'Show more rows',
    totalsTitle: 'Totals for the period',
    totalsNote: 'Totals cover the whole period, per asset and direction. A total marked incomplete has a row with no stated amount or a marked row, or the period was not read in full.',
    totalIncomplete: 'Incomplete',
    valueIncomplete: 'The value may be missing something',
    // #4145 part 2b — the wallet's own share of money lent over the period.
    // Past facts about its own money: never a rate, a forecast or a ranking.
    ownShare: {
      title: 'Your money lent',
      lede: 'Of the money you had out to lend in each asset, the share that was lent. It is sampled once a day at 00:00 UTC. Lent is the principal outstanding on your open loans as lender. Waiting is what your open lender offers still had to lend, plus your lending balance while an Auto-lend slot on that asset was active. Past facts only, not a forecast.',
      scope: 'This covers every asset you lend on this network, whatever filter you chose above.',
      share: tmpl('Share lent: {{share}}', ['share']),
      daysCounted: tmpl('Days counted: {{days}} (a day with nothing lent or waiting is not counted).', ['days']),
      lentSum: 'Daily lent amounts, added up:',
      waitingSum: 'Daily waiting amounts, added up:',
      noneCounted: 'No day of this period could be counted for this asset.',
      empty: 'You had no money lent or waiting to lend in this period.',
      wholeDaysTitle: 'Days left out for every asset',
      leftOut: {
        indexNotPast: tmpl('{{days}} days: the index had not read the network that far.', ['days']),
        loanAssetUnknown: tmpl('{{days}} days: a loan you held has no readable opening, so its asset is not known.', ['days']),
        principalAfterMatchNotRead: tmpl('{{days}} days: a loan’s principal after an internal match was not read.', ['days']),
        holderNotPlaced: tmpl('{{days}} days: who held a loan’s lender side or an open offer at that moment is not known exactly.', ['days']),
        loanPrincipalUnknown: tmpl('{{days}} days: a loan’s principal is not stated by the events the index holds.', ['days']),
        offerAmountUnknown: tmpl('{{days}} days: an open offer’s amount, or when it ended, could not be read.', ['days']),
      },
      leftOutNote: 'A day left out is never estimated.',
      unavailable: 'We couldn’t load this figure right now.',
      malformed: 'This figure came back in a form the app cannot check, so it is not shown.',
      incomplete: 'The index is still recording older events on this network, so this figure is not available yet.',
      tooBusy: 'Your lending history on this network holds more events than one read takes, so this figure is not available.',
    },
    marksTitle: 'What this statement does not know',
    downloadCsv: 'Download CSV',
    downloadJson: 'Download JSON',
    preparing: 'Preparing the file…',
    downloadFailed: 'The file could not be prepared. Please try again.',
    jsonPartial: 'The file holds only the first part of this period. Choose a shorter period to have all of it.',
    downloadNote: 'The downloads hold the same rows and figures as the table, with the reason for every empty cell.',
    baseUnitsOf: tmpl('{{units}} base units of {{token}} (token details not read)', ['units', 'token']),
    baseUnits: tmpl('{{units}} base units (asset unknown)', ['units']),
    kinds: {
      advanceLent: 'Advance lent',
      advanceReceived: 'Advance received',
      advanceRepaid: 'Advance repaid',
      advanceRepaidFromPayment: 'Advance repaid from a loan payment',
      advanceRepaidInCollateral: 'Advance repaid in collateral',
      advanceRepaymentReceived: 'Advance repayment received',
      collateralBought: 'Collateral bought',
      collateralHandedOver: 'Collateral handed over',
      collateralHandedOverMatch: 'Collateral handed over (match)',
      collateralLostInTransfer: 'Collateral lost in transfer',
      collateralMovedToNewHolder: 'Collateral moved to the new holder of the borrowing',
      collateralReceived: 'Collateral received',
      collateralReceivedInstead: 'Collateral received instead',
      collateralReceivedLiquidation: 'Collateral received (liquidation)',
      collateralReceivedWithBorrowing: 'Collateral received with the borrowing',
      collateralSaleProceedsReceived: 'Collateral sale proceeds received',
      collateralSold: 'Collateral sold',
      debtPaidAsLiquidator: 'Debt paid as liquidator',
      debtSettledByInternalMatch: 'Debt settled by internal match',
      debtSettledByLiquidation: 'Debt settled by liquidation',
      debtSettledFromSaleProceeds: 'Debt settled from sale proceeds',
      extensionFeePaid: 'Extension fee paid',
      extraReturned: 'Extra returned',
      feeTariffPaidInVpfi: 'Fee tariff paid in VPFI',
      handoverShortfallPaid: 'Handover shortfall paid',
      handoverShortfallReceived: 'Handover shortfall received',
      heldFundsMovedToNewHolder: 'Held funds moved to the lender position’s new holder',
      heldFundsReceivedWithPosition: 'Held funds received with the lender position',
      integratorShareReceived: 'Integrator share received',
      interestPaid: 'Interest paid',
      interestReceived: 'Interest received',
      interestReversed: 'Interest reversed (arrived short)',
      internalMatchProceedsReceived: 'Internal match proceeds received',
      keeperBonusReceived: 'Keeper bonus received',
      keeperRewardReceived: 'Keeper reward received',
      lateFeePaid: 'Late fee paid',
      lateFeeReceived: 'Late fee received',
      lenderPositionBought: 'Lender position bought',
      lenderPositionSold: 'Lender position sold',
      liquidationOrDefaultProceedsReceived: 'Liquidation or default proceeds received',
      loanPaidOffByRefinance: 'Loan paid off by refinance',
      loanRepaidByCollateralSwap: 'Loan repaid by collateral swap',
      matchIncentiveReceived: 'Match incentive received',
      matcherFeeReceived: 'Matcher fee received',
      notificationFeePaid: 'Notification fee paid',
      pricePaidForCollateral: 'Price paid for collateral',
      offerSetAsideReceived: 'Offer’s set-aside amount received as its token’s holder',
      offerSetAsideSent: 'Offer’s set-aside amount sent to its token’s holder',
      openingFeePaid: 'Opening fee paid',
      perkPaidInVpfi: 'Perk paid in VPFI',
      principalLent: 'Principal lent',
      principalReceived: 'Principal received',
      principalRepaid: 'Principal repaid',
      principalRepaidByCollateralSwap: 'Principal repaid by collateral swap',
      principalReturned: 'Principal returned',
      receivedFromAnotherVault: 'Received from another wallet’s vault',
      referralShareReceived: 'Referral share received',
      rentalFeePaid: 'Rental fee paid',
      rentalFeeReceived: 'Rental fee received',
      rewardReceived: 'Reward received',
      saleHandlingFeePaid: 'Sale handling fee and keeper bonus paid',
      saleShortfallPaid: 'Sale shortfall paid',
      saleShortfallReceived: 'Sale shortfall received',
      sellerInterestReceived: 'Seller interest received',
      sentToAnotherWallet: 'Sent from the vault to another wallet',
    },
    reasons: {
      notRecorded: 'Not recorded: this event was read before prices were kept',
      priceNotReadYet: 'Price not read yet',
      noPrice: 'No price for this asset',
      priceNotTrusted: 'Price not trusted at that block',
      unreadable: 'Price could not be read at that block',
      amountUnknown: 'Amount unknown',
      amountNotStated: 'No event states this amount',
      assetUnknown: 'Asset unknown',
    },
    feeUnstated: 'The events of this route do not state the treasury’s share.',
    marks: {
      holderDerived: 'Derived: the event names only the loan, so this wallet is placed as payer or recipient because it held that side of the loan at the event.',
      holderUncertain: 'Tie: the loan side changed hands in the same second as this event, and the index cannot tell which holder it was. This wallet may not have held it.',
      unreadEvent: 'An event in this transaction could not be read by the index, so this row may be incomplete.',
      sellerShareOpen:
        'An earlier holder’s seller claim on this loan was still open after this payment: part of this amount goes to that holder when the claim is paid later, stated in their own rows.',
      indexReach: tmpl('The index has read this network to block {{block}}. Events after it are not in this statement yet.', ['block']),
      participantsIncomplete: 'The index is still recording which wallets older events name. Events that name this wallet but no loan it held may be missing.',
      unreadCoverage: tmpl('Unread events are recorded from block {{block}}. An unread event before it would not be marked here.', ['block']),
      accountReplaced:
        'Replaced account: this account had been replaced by then, and its replacement wallet acts for it and pays from its own wallet where a step takes the caller’s payment. The index does not record which wallet that is, so this row may be that wallet’s. The replacement may also have been made before the platform recorded it.',
    },
    refusals: {
      badAddress: 'This wallet address is not valid.',
      chainRequired: 'Choose a network.',
      periodRequired: 'Choose both days of the period.',
      periodEmpty: 'The end day must be on or after the start day.',
      periodOverOneYear: 'A statement covers at most one year. Choose a shorter period.',
      badAsset: 'The asset must be a token address.',
      badLoan: 'The loan must be a loan number.',
      badFormat: 'That file type is not offered.',
      badAfter: 'The statement could not be continued. Please show it again.',
      periodTooBusy: 'This period holds too many events for one statement. Choose a shorter period.',
    },
    loanView: {
      title: tmpl('Loan #{{id}} in this period', ['id']),
      sides: 'Your sides of this loan',
      lender: 'Lender',
      borrower: 'Borrower',
      noSide: 'This wallet held no side of this loan in the period.',
      rate: tmpl('Interest rate: {{rate}}% a year', ['rate']),
      term: tmpl('Term: {{days}} days', ['days']),
      opened: tmpl('Opened on {{date}}', ['date']),
      openedUnknown: 'Opening date: not in the index',
      // The due date the opening stated; a pause of the platform can move it later.
      due: tmpl('Due date stated at opening: {{date}}', ['date']),
      dueUnknown: 'Due date: not stated at opening',
      open: 'Still open at the end of the period',
      ended: tmpl('Ended on {{date}}: {{how}}', ['date', 'how']),
      endedHow: {
        repaid: 'repaid',
        defaulted: 'defaulted or liquidated',
        settled: 'settled',
        matched: 'closed by an internal match',
        other: tmpl('status {{status}}', ['status']),
      },
      sellerClaimPaid: 'Your seller claim, paid while the loan was open:',
      sellerClaimClosePaid: 'Paid when the claim closed:',
      sellerClaimCloseGross: 'still owed then, before the fee:',
      sellerClaimCloseNet: 'after the fee:',
      sellerClaimCloseShort: 'Not paid in full',
      sellerClaimOwed: 'owed in all:',
      sellerClaimOpen: 'Still open',
      sellerClaimIncomplete: 'The period was not read in full, so the seller claim amounts may be missing something.',
    },
  },
  copyAddress: {
    copyAria: tmpl('Copy address {{address}}', ['address']),
    viewAria: tmpl('View {{address}} on the block explorer', ['address']),
    copied: 'Address copied',
  },
} as const;

export type CopySource = typeof copySource;

/** The raw English catalog — consumed by the i18n template exporter
 *  (`scripts/export-i18n-template.ts`) and its vitest drift check.
 *  App code should import `copy` below, never this. */
export { copySource };

/** i18n-aware view over the catalog. Same shape and types as the
 *  source; string leaves resolve through i18next at access time with
 *  the English text as fallback. See src/i18n/reactiveCopy.ts. */
export const copy: CopySource = createTranslatedCopy(copySource);
