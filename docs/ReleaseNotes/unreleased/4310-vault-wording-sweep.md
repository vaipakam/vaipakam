## Thread — Vault wording sweep on the website and the app (PR #4312)

The website and the app now use one vocabulary for the vault. Assets are
"added to your vault", never "deposited": the Vault page's controls, the
VPFI page, the activity labels, the error meaning for a wallet with no
vault and every edition of the website's navigation say so. Function and
event names keep their own spelling. The vault is "your own vault" and is
never described as custody; the only custody words left are
"non-custodial" and "self-custody".

The website no longer promises safety. The hero reads "Fixed Rate. Fixed
Term.", the security section describes how each layer is built and says
it does not remove smart-contract, price or market risk, and the KYC lines
are gone from the hero, the footer and the security cards. The English
overview, both user guides, the whitepaper and the admin runbook follow
the same rules. The overview's minimum-holding note for a fee-discount
tier is corrected (the tier starts to count after a short holding period,
not at once). The whitepaper no longer says the treasury may place assets
in outside venues, which was retired before launch, and the guides no
longer quote the retired "$1M pool depth" liquidity test.

The logo lockups and the share banner read "Vault-to-Vault" with hyphens,
and the banner's "Secure Vaults" line now reads "Your Own Vault".

The lender-side fee is now called the "interest fee" in every locale, and
each page defines it at first use as the platform's share of the interest a
lender receives. A lender's interest is called interest, not earnings. The
website's alerts card names only the channels that can send today, Telegram
(free) and Push (paid only with the wallet's consent), and only the alerts
sent today; the "platform-funded SMS and email" line is gone, because no SMS
or email sender exists. The public admin settings page drops its KYC
section, and its sanctions entry is now the setting alone; the list's
operational setup moved to an operations file the website does not mirror.

The positioning-words check, already run by every app's typecheck, now
also reads the English copy (the locale files and the English pages) for
"deposit" used for the vault, custody words and "secure", "trustless",
"risk-free" or "guaranteed" in a heading, so the wording cannot drift back.

Closes #4310

> Caveat: the translated user guides, overview and some long translated strings still carry the older words; they are listed on the PR for a translation top-up.
> Caveat: contract names and code comments still say "yield fee" until the refactor.
