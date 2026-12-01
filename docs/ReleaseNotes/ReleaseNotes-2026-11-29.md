# Release Notes — 2026-11-29

Three changes landed. The canonical specification now generates the list of tests each statement owes, tests name the obligation they meet, and every CI run reports the gaps and a trace page per statement. The app and the alpha05 site now offer vault protection on the deposit that creates a wallet's vault. And a token's trust line is now read from the platform's own on-chain liquidity tier, with no market-data call from the browser.

## Thread — The test catalogue, the specification tags and the trace pages

Every statement of the canonical specification now has a generated list of the tests it owes. The catalogue, one page per domain under the specification folder, is made from the statements and the lifecycle models alone. Each owed test is an obligation with an id built from the specification's content: the statement, the kind of test and a key naming the model step, bound or threat it covers. A model also owes the path runner every step from every state, every refused step, every pair of steps, every route to an end state and its dimension values. Today the platform, vault and price domains owe 9,885 obligations between them. A refusal owes one test from each state its step runs from and, where the statement lists the parties it is refused for, one for each of them; a refusal that lists none is shown as not split by party and never counted as covered. A check refuses a catalogue that no longer matches the specification.

Tests now name the obligation they satisfy. A contract test carries a documentation tag, read from the compiler's syntax tree by a parse-only run; any other test puts the obligation first in its title. Contract code may carry the statement id it implements. A tag naming a statement that does not exist, is retired or is held, or a kind and key the catalogue does not list, is refused, and so is a tag the readers cannot attach to a test, a function or an error. A tag with no key counts only where that kind owes a single test, so several tests of one case never stand in for a case nobody wrote.

CI writes two reports on every run and keeps them with the run, never committed. The gap report lists, for each obligation, the tests that carry it and every obligation with none. The trace pages give one page per statement, with its obligations, the tests carrying each and their last result, the code citing it and its review verdict, plus a reverse page from each function or error to the statements it cites. A result or verdict the run does not have is stated as not in this report.

A pull request that changes a function or error tagged with a statement id, or removes one, must now name that id in its "Statements" section, and CI then runs the contract tests that carry that statement. The tests outside the contracts are listed for that statement rather than run again.

Every refusal must now say whom it is refused for. Once the glossary lists the parties, the folder check refuses a refusal with no "Refused for" line, which names the parties, "anyone but" a few of them, or "anyone" for a refusal that does not depend on who asks. All 52 refusals in the folder already carry one.

Advances #3948. Mapping the existing tests to the statements follows.

_Committed 2026-11-29 00:44 UTC (97909fc87)._
<!-- assembled-fragment: 3948-catalogue-and-tags.md sha256=3b3aef809c5382e8bfd433691b1db4121939268de703b023271bdf9aff49fdf3 -->

## alpha05 — protection offered at the first deposit, and the instant borrow's fill bound stated

The deposit that creates a wallet's vault now offers account protection, with "Set up now" (which goes to the Vault page's safety card) and "Remind me later". It states, for the amount being deposited, what protection would mean: the amount would be the Protected balance, a withdrawal to a wallet would wait the protection delay, and the Ready balance would start at none. It says what the Ready balance is and that protection needs a recovery address which signs for itself. Protection stays a choice. Later deposits do not repeat the offer.

An owner who did not switch protection on sees one later reminder on the Vault page, once the vault's value is known to be at least 1,000 numeraire units. After it has shown, it does not show again for that wallet on that network. The value is the protocol's own numeraire value of each counted token. If a part could not be read, the sum is a lower bound: it fires the reminder only if it already reaches the threshold, and otherwise it counts as unknown. When and whether each of these shows is one shared rule in the shared library, which the connected app uses too.

The instant borrow review now states the most lenders one borrow fills from in one transaction. That bound is read from the network's own setting, not written into the app. Where the lenders within the bound cover less than the amount asked, the review says how much they cover and that the rest can be requested after the borrow. The estimate of lenders and rates now stops at the bound, so it never shows more covered than one transaction can fill.

Advances #4064 and #4067; the connected app's halves are built separately.

> Caveat: the offer does not mention the signers' fast route into the Ready balance, because that route is not on chain yet; the offer gains it when the route is built.

_Committed 2026-11-29 14:17 UTC (297439a01)._
<!-- assembled-fragment: 4064-alpha05-protection-offer-fill-bound.md sha256=e1b12ad07a6d6a4748833a2f12fae3e4ad9969ce4ddc5700152483f0bbcb28fc -->

## Indexer, agent and app — protection offered at the first deposit (PR #4081)

The connected app now offers vault protection on the deposit that creates a wallet's vault. The offer says what protection would mean (what you deposit would be your Protected balance, and a withdrawal to a wallet would wait the delay), what the Ready balance is, and that protection needs a recovery address set with that address's own signature. It offers "Set up now", which opens Vault protection, and "Remind me later". Nothing changes on chain unless the owner sets it up.

For an owner who did not set it up, the Vault page shows one later reminder, once the vault is known to be worth at least 1,000 in the protocol's reference currency. It shows once per wallet and network, never on a value the app cannot back, and protection stays the owner's choice.

When each shows is the shared rule in the app library, the same one alpha05 uses. The fast route to Ready with three signers is not on chain yet, so the copy does not name it.

Closes #4064

_Committed 2026-11-29 14:31 UTC (f3d077840)._
<!-- assembled-fragment: 4064-app-protection-offer.md sha256=2d6ce0a4b563a5322bdd58373ae7f16e5abf762a0199707da7c5c3a319402896 -->

## Asset trust badge from the protocol's own liquidity tier (alpha05) (PR #4082)

Advances #4077.

When a borrower or lender picks a token in alpha05, the trust badge now shows the tier the protocol itself measures on chain, not a label taken from an outside list. The badge names the liquidity tier (0 to 3) and the measurement behind it: the largest configured sale size a simulated sell absorbs within the configured slippage. Where the keeper's confidence check has confirmed less so far, the badge says that a new loan uses the lower tier. A token at tier 0 is stated plainly as having no depth tier, and the badge says separately whether the platform still prices it (it is then counted at its value under the terms set for tier 0) does not count it as liquid (it is then worth nothing for a loan), or finds its price sources disagreeing (it then states no value until they agree). A tier the app could not read is said to be unread rather than guessed.

Outside market-size rankings are now an optional extra line. A rank shows only where the index holds a source's list that is at most two days old, and it names that source. With no fresh list nothing is said about rank at all, so a token is never marked "unranked" as a warning. The possible-copy and lists-disagree warnings now rest only on fresh lists.

_Committed 2026-11-29 14:17 UTC (297439a01)._
<!-- assembled-fragment: 4077-alpha05-liquidity-tier-badge.md sha256=d8496ae9c4becc15c785bc29457c83037d189193fd8ac84eb00426d2d9d9e08f -->

## Indexer, agent and app — a pasted token's line comes from the platform's own liquidity tier (PR #4079)

When a user pastes a token address that isn't on the suggested list, the connected app now states the platform's own liquidity tier for it. The tier is read live on chain: the tier the token's pools measure, the platform's confidence cap for the token (tier 1 until its off-chain liquidity check raises it, so it is never presented as a check that ran), and the lower of the two, which is the one that applies. Tier 0 is stated as a depth reading only: whether a token counts as liquid and how a default settles are separate rules, so the line promises neither. A tier that can't be read says so and is never shown as 0.

An outside market-size rank is now only an extra line. It comes from the lists the keeper stores and the indexer serves, shows only while a source's list is fresh, and names its source. With no list, nothing is said about rank, and a missing rank is never a warning.

The browser no longer calls CoinGecko itself. That call used free access without a key, which doesn't cover a commercial app showing the result, and no switch covered it. The CoinGecko host also leaves the app's connection list.

Advances #4077 (the per-source switches and the launch check are the keeper's and governance's parts).

_Committed 2026-11-29 13:29 UTC (4d791a988)._
<!-- assembled-fragment: 4077-app-asset-liquidity-tier.md sha256=0aa540e51fe9587974e9a3f45a4e43e52d1eef25976d83263d68ba3a989f83db -->
