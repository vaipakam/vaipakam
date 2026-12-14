## Governance — daily certificate watch for look-alike domains

A new scheduled job, `ops/cert-watch` run by `.github/workflows/cert-watch.yml`,
asks a public certificate search once a day for certificates naming our name
or any spelling one edit away from it, and tells the operators' chat when one
is for a look-alike domain. A copy of the app on a look-alike domain needs a
certificate before a browser shows it without a warning, so this is an early
sign of one. It needs no machine of its own; its only credential is the ops
bot token.

The rule is the card's: names are lower-cased and decoded, characters from
other alphabets are mapped to their Latin look-alikes along with the common
look-alike sequences, and a name matches when any label contains our name or
its registrable label is one edit away from it. Our own domains and the
look-alikes registered in advance never match. Each look-alike domain is told
once. The searches use the search's wildcards, so 23 of them cover every
one-edit spelling.

It fails loudly rather than staying quiet. A search that fails after three
tries, lists that cannot be fetched, a search that answers nothing, or our own
site's live certificate missing from the search two days after it was issued
each open an alert issue and post to the ops chat. So does every day with no
complete run, named once by date, and a run after such a gap searches back to
the last complete one. An alert the chat does not accept is sent again on the
next run.

The repository and its logs are public, so look-alike domains go to the ops
chat only, never to the run's log or an issue. The state carried between runs
holds domains, so it is stored only encrypted.

It ships off. The owner sets the search address and our domains, runs a
90-day backtest by hand, runs it silent once, sends the test alert (a reserved
`.invalid` name), and then arms it.

Advances #4460 (part 3).
