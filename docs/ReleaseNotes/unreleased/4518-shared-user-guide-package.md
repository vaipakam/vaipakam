## Indexer, agent and app — the user guides move into one shared package (PR #4532)

The Basic and Advanced user guides, in all ten languages, now live in their own
package instead of inside the website. The site reads them from there exactly as
before, so `/help/basic` and `/help/advanced` show the same text at the same
addresses. The app's info icons (built by the app side of #4518) and the help
desk (#4466) will read the same files, so the three can never show different
guide text.

Each guide section can now carry two optional markers. One marks a short
summary, at most 280 characters, that opens the section: the site shows it set
apart as the section's first paragraph, and the app's info icon will show it
alone. The other names the canonical statements the section describes. No
section carries either yet; the full guide revisit (#4516) writes them.

The package's check replaces the site's anchor-parity script and adds to it.
It still requires every anchor and chapter in every language. It now also
refuses a summary over 280 characters, a misplaced marker, a translation whose
markers differ from English, a held statement, a statement the canonical record
does not list or has not approved, and a statement whose approval hash no
longer matches the one recorded when its section was last checked. A recheck
in progress may be recorded against an issue, and a pre-mainnet mode refuses
any recheck still open.

Advances #4518 (the site side; the app's headings, icons and sheet are the
app's part).

> Caveat: the Workers Builds watch paths for the site may need
> `packages/user-guide/**` added, so a guide-only change rebuilds the site.
