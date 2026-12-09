## Whitepaper and overview brought in line with current decisions (#4397)

The website whitepaper now opens with a note saying it describes the design as of December 2026 and that an updated paper will be published before launch. It no longer says the loan amount goes to the borrower's wallet: it goes to the borrower's own vault. The planned mainnet set now includes BNB Chain, the retired treasury backstop is no longer listed, and the borrower's opening fee is described without the old term-based schedule, which is being replaced before launch. A few loose uses of "pool" for token allocations and reward budgets were renamed.

The overview page, in all ten languages, makes the same corrections: claims and the loan amount land in the user's own vault, collateral unlocks in the vault, BNB Chain is listed among the networks, and the opening fee is described as a one-time fee whose schedule is being updated, with today's figure for the worked example.

The same change fixes what Google's Search Console reported about the website. Pages in other languages now carry their own title, description and sharing preview in that language instead of the English ones, so search engines stop treating them as copies of the English page. The help search results page tells search engines not to list it and is left out of the sitemap, and the Discord page is listed in English only, with its language copies pointing to the English page. An address that matches no page now shows a "Page not found" page with a real not-found status instead of the home page, and the short addresses /overview and /whitepaper forward to the overview and the whitepaper. The site build now checks that every sitemap address names itself as the main copy, is open to search engines and carries a title in its own language.

The home page heading no longer leaves one word alone on a line on phones. "Fixed Rate." and "Fixed Term." each stay whole, so a phone shows the heading on three lines and a wider screen keeps the phrases together where they fit, in every language, and both heading lines share one font scale that keeps "Vault-to-Vault" on one line from the smallest phone width up.

New features are not added to either document here; the overview is rewritten from the final feature set at the tag, and a new whitepaper follows the refactor.

Closes #4397
