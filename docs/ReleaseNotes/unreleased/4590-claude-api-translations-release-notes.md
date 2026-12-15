## Tooling — translations and the daily release-notes fold run as workflows

Two chores that were done by hand now run as GitHub workflows that call the Claude API. Both open a pull request for a person to review; neither merges anything by itself.

The Translations workflow runs when the English app strings, the English site strings or the English user guides change on main, and on demand. It translates only what changed since the last complete run, plus anything still missing, into each of the other languages, using a cheaper model through the Message Batches API at half price. A committed record names the English version each translation was made from, so a reworded English sentence is retranslated even when its key stays the same. Guides are translated section by section, cut at their anchors. Every reply is checked before it is written: placeholders, anchors, link targets, heading levels and the repository's own wording rules must all hold. A language whose reply fails is left as it was and the record is not advanced, so the next run tries again.

The Release notes fold workflow runs once a day. It folds each completed UTC day's fragments into that day's dated file with the existing assembler, then writes the day's opening summary with the API from the day's own sections, held to the same wording check. A day whose summary fails is still folded, and the pull request says that its summary is missing.

Every request is priced before it is sent, and one whose worst case would take the run past its spend cap is refused. Each run's summary shows what was actually spent, request by request. The cap defaults to 5 US dollars per run and can be changed with the repository variable CLAUDE_JOBS_BUDGET_USD. The key is read from the secret ANTHROPIC_API_KEY in the main-only environment, and is never printed.

CI can now be dispatched with a "compare with main" switch, so the bot's pull requests get the same change-scoped checks as any other pull request.

Closes #4590

> Caveat: neither workflow sends a request until the owner adds the secret ANTHROPIC_API_KEY to the main-only environment and allows GitHub Actions to open pull requests.
