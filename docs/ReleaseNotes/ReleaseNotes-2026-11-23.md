# Release Notes — 2026-11-23

The deploy rehearsal now runs the cross-chain relay itself and has a gate checked against a real fresh deploy. Troubleshooting moved forward on two fronts: every derived indexer row now names the event that last changed it, and the services, the app and the new app now give a request reference when something fails, so a failed read says which source failed and how to quote it. The standing rules now point at the canonical specification, the baseline record and its check define what "tagged" means, and the website uses plainer wording for offer assets held in the vault.

## Deploy rehearsal — the driver runs the cross-chain relay itself

A rehearsal plan's relay steps used to stop the run as "not covered",
because the relay between forks existed but the driver did not call it. The
driver now does. When a plan relays, the driver installs the relay once,
before the first step, across every fork of the run: it finds each lane
between them, refuses any ramp version the stand-in was not built for, and
puts the stand-in off-ramp in place on each receiving fork. If that install
fails, the run stops there and the verdict says so.

Each fork's facts come from the same places the deploy itself uses. Its
chain id is read from the fork and must match the chain the plan names; its
cross-chain selector comes from the deploy scripts' chain list; its router is
the address the deploy's env file wires. The relay's signing key is made for
that run only and kept in the run's own scratch folder.

Each relay step then delivers every message the sending fork has sent toward
the receiving fork since the fork began and not yet delivered, in the order
sent. A delivery that fails fails the step. Every delivered message is
recorded, and the rehearsal report now carries a cross-chain section listing
the lanes, each message with its fee, gas limit and gas used, and what the
relay does not rehearse. A plan with no relay step installs nothing, and the
report says no cross-chain message was delivered.

_Committed 2026-11-23 02:17 UTC (1e7bdf724)._
<!-- assembled-fragment: 3892-rehearsal-relay-wired.md sha256=3994b8286402dfcb1709e61c8e9eb84b442e8f6a0f7d8b01a0c74a5efe3bdd97 -->

## Local testing — the rehearsal gate on a real fresh deploy

A real fresh deploy now refuses its first broadcasting step unless a green rehearsal covers it. The testnet and mainnet deploy scripts check this at the start of the contracts phase, whenever the run is a fresh deploy or the chain has no Diamond recorded yet. A rehearsal verdict covers the deploy only when it passed and records the same commit, the same tree digest, the same inputs, the same plan and network, and the same chain set, with this chain in that set, and when its forks were taken less than 24 hours ago. The 24 hours come from the deploy rehearsal design; the figure a verdict carries about itself is not read.

The operator names the rehearsed plan with a new plan option. The gate works out the commit, the tree digest, the plan's digest and its chain set the same way the rehearsal records them, and checks that the desired-state file the plan was made from has not changed since. The input digest is taken right after the deploy loads its environment file and before it works anything out from it, which is the point at which the rehearsal takes its own, so the same environment file gives the same digest in both.

When no verdict covers the deploy, the refusal names every value in which the newest verdict differs, so the operator can see whether the commit moved, the inputs changed, the plan is another one or the rehearsal is too old. The refusal also says plainly that the verdict is a local file: the gate guards against deploying something other than what was rehearsed, not against someone who means to skip it.

In an emergency the operator can pass a reason with a new without-rehearsal option. A reason must be written in words. The deploy still prints what was not covered, and writes the reason into the chain's markers, the contracts phase marker, the history record and the deployment source record. A passed gate leaves the same records, naming the verdict and its fingerprint.

The development deploy script follows no plan, so it can never be covered by a rehearsal: it now needs the without-rehearsal reason to deploy a new Diamond, while a resumed run past that step goes ahead as before. A rehearsal run never meets the gate, since it is what produces the verdict. The operator guide and the deployment runbook show the new options, and CI runs the gate's tests.

_Committed 2026-11-23 03:25 UTC (4c6f88dac)._
<!-- assembled-fragment: 3896-rehearsal-gate.md sha256=9efd46d0fb520deb29f15c7373d2ed499cf7422c001ec1194d17e0a0d065be01 -->

## Troubleshooting — every derived row now names the event that last changed it

The reward and recycling ledgers now record the chain event that last changed
each row: the block, the transaction's position in it and the log's position.
That covers the recycling day series, the pre-launch and per-chain recycling
totals, the reward loop's day, user and running totals, each user's retained
rewards, and the record of reconciled commitment days. Each of these rows adds
up many events, so it names the latest one added in.

This was the last handler group. Every table the indexer derives from chain
events now carries the three columns, and a check refuses any write to such a
table that does not set them, or does not say why it changes no figure an event
produced. The interim list of tables still to convert is gone. A wrong figure
anywhere in the indexer's derived data can now be followed back to the
transaction that produced it, and the transaction explainer then shows what
that transaction did.

Rows rebuilt from the stored activity feed name the event's block and log
position, with no transaction position, because the feed does not keep one.

Advances #3921. Part B2 is complete; the issue stays open for its remaining
parts.

_Committed 2026-11-23 00:00 UTC (a3b8623ac)._
<!-- assembled-fragment: 3921-row-last-event-ledgers.md sha256=b10933c157c34dfc492bba05ed37d184db3389f2fd30a662991fa44cd5323dd4 -->

## Troubleshooting — the new app shows the request reference on a service failure

The new app (alpha05) now sends a fresh request reference with every write to its own services: the alert service (alert settings, the Telegram link, test alerts, loan watches, goals) and the offer book (listing a signed order). It reads the reference each answer returns. When one of those writes is refused or gets no answer, the line the person sees ends with "Reference 7KQ2M9XD4B: quote it if you contact support." The service keeps the same reference in its log line and its service error record, so support can find exactly what happened.

The reference appears only beside such a failure, never beside a success, a wallet refusal (nothing was sent) or a chain read. It is kept in memory only. A write that got no answer shows the reference it sent, since the service may still have received it. Failed reads follow in a later change.

Advances #3922.

_Committed 2026-11-23 05:05 UTC (142401bf7)._
<!-- assembled-fragment: 3922-request-reference-alpha05.md sha256=b7b8b62d00e517c6a832bb21267a32828ad5c5c6f2342378aaf72f8ca7596156 -->

## Troubleshooting — a failed read says what failed and how to quote it

When the connected app cannot load something and shows an "unavailable" state, it now says which source failed and how to quote it to support. The offers list, the positions lists, the offer and loan pages, the desk's positions and open-orders panels, and the offer pickers in the rent, offer and obligation-transfer flows all do this.

Most of these reads ask the indexer first. When the indexer answered with an error, the message shows the reference its answer carried, for example "Reference 7KQ2M9XD4B. Quote it if you contact support." The indexer keeps the same reference in its log line and service error record. When the indexer answered with an error but gave no reference, the message says exactly that. When the indexer did not answer at all, the message says so and says there is no reference. Neither case is left blank, and the two are never confused.

Several of these reads fall back to the network when the indexer fails. If the fallback works, the page shows the data and no failure. If it fails too, the message gives the indexer's reference and says the network read failed as well, which has no reference. A network answer of "no such loan" is an answer, not a failed read.

The reference is kept in memory only. It is never written to browser storage, never sent to the live-review probe, and kept apart from the app's own error record. The protection, vault and approvals cards and the desk's chart, tape, ladder and history panels are not wired yet, and the read-only network proxy does not return a reference; both are noted on #3922.

The four new strings are translated into the nine translated languages.

Advances #3922.

_Committed 2026-11-23 06:10 UTC (3b0961107)._
<!-- assembled-fragment: 3922-request-reference-app-reads.md sha256=23a3f801416c76fa9bf6c7be0c24f83e560b8c9d846d045081b8f66fdd453bdb -->

## Troubleshooting — the app shows the request reference on a service failure (PR #4039)

The connected app now sends a fresh request reference with every write to its own services: the agent (alert settings, the Telegram link, the alert phrase, support tickets, diagnostics erasure) and the indexer's gasless offer post. It reads the reference each response returns. When one of those writes fails or is refused, the message the user sees ends with the reference, for example "Reference 7KQ2M9XD4B. Quote it if you contact support." The service keeps the same reference in its log line and its service error record, so support can find exactly what happened from what the user reads out.

The reference is shown beside such a failure and nowhere else. It is kept in memory only and never written to browser storage. It is also kept apart from the message the app's own error record captures, so that record is unchanged; whether it should carry the reference is the owner's decision, after the first drill.

A write that gets no response at all still shows the reference it sent, since the service may have received it. Showing the reference on a failed read follows in a later change.

The one new string is translated into the nine translated languages.

Advances #3922.

_Committed 2026-11-23 02:39 UTC (f5d30b8d6)._
<!-- assembled-fragment: 3922-request-reference-app.md sha256=810b65524a2686bc66570fa76e9d9daedf1ce921b5ec7348eed18d3673424abb -->

## Troubleshooting — a request reference and a kept record of service errors (PR #4037)

The indexer and the agent now give every response a short reference, ten characters that can be read out without ambiguity, in a response header the browser is allowed to read. When the app's request is a write, the reference is the one the app sent; on a plain read the service makes it, because a custom header on a read would turn every indexer read into two requests. The reference is random each time and is derived from nothing about the user.

When a request fails or is refused, the service writes one log line naming the reference, and one row in a new service error record in the shared database: the service, the method, the route, the status, the reference, where the reference came from, the build and the time. A successful request writes nothing. The route is kept only as a pattern, with every id, hex value or other free segment replaced by a placeholder and the query string never read, so no wallet or address that appeared in a path reaches the record; the caller's network address is never read either.

Every server error is recorded. A refusal (a 4xx) is recorded only when it came from one of the app's own origins, so scanners probing for paths do not crowd out the failures users saw. The record keeps at most 25 rows per service per hour and 300 per day, and the hour's counter keeps counting past that, so it says how many it did not keep. Those caps hold the table to about 54,000 rows over the 90 days it is kept, whatever callers send. A request that throws now becomes a 500 that carries the CORS header and the reference, instead of the platform's bare error page.

The record is not served by any public route. It is kept 90 days by default (the indexer's SERVICE_ERROR_RETENTION_DAYS setting, held to 7 to 400 days) and pruned by the indexer's scheduled run. It is archived nightly and restored like the other records that no replay can recreate. Migration 0131 adds the two tables; it is additive, and the write is made after the response is sent, so a database without the tables changes nothing a caller sees.

The app's own error record is unchanged. Showing the reference in the apps follows in the next changes.

Advances #3922.

> Caveat: a read that gets no response at all has no reference to show, because on a read the service makes the reference.

_Committed 2026-11-23 01:29 UTC (9bda82293)._
<!-- assembled-fragment: 3922-request-reference-services.md sha256=d4aa6d98e133819bc5c44b3db42418e9769ee0e858ade55b07ba046939808b20 -->

## The standing rules now point at the canonical specification

With the first canonical section merged, the documents that state how
intended behaviour is recorded now say what the canonical specification
design asks of them (its section 15).

Intended behaviour is stated in the canonical folder, one numbered
statement at a time, wherever a section there is canonical, and in the
functional specs for everything else. No pull request edits either. A design
that changes a canonical statement brings the change to the owner with the
design, and the thread that keeps the folder writes it once approved.

A pull request that changes behaviour now names the statements it implements
in a new "Statements" section of its description. It may instead say it
changes no behaviour, or that no canonical section covers what it changes,
naming the domain the author looked in so a reviewer can check it. Ids 900
to 999 are reserved and never appear in public text. The merge check on main
reads the merged description and warns when none of the three is there, when
the not-covered answer names no domain, when it carries a reserved id, or
when an id names no statement in the folder. It used
to look for an edit under the functional specs.

The functional specs' README now lists the sections the canonical folder has
replaced, paragraph by paragraph. Every row is replaced in part: the
canonical folder wins for what the named statements state, and the rest of
the section stays in force until its domain's closing check maps all of it. The agent instructions, the procedures document and the pull
request template say the same.

_Committed 2026-11-23 02:15 UTC (1f44b91c5)._
<!-- assembled-fragment: 3953-canonical-spec-standing-rules.md sha256=d5b1794513daa69f8cb2311b71dcbbd9cd004afa25ed77a3c98d0f1cd7bdcdbe -->

## The baseline record and its check: what "tagged" means (PR #4034)

Closes #3964.

A tag names source, but the refactor pass compares builds, and a later toolchain can build different code from the same source. So a tag of the reference series now comes with a record made at the tag: for every contract compiled from the source folder with runtime code (read from the build, so a contract a deploy script creates is included whether or not an app ships its interface), the hash of its runtime code with every value fixed at construction blanked, its size, the hash of its interface, and each such value by name; the storage layout's recorded file; the gas suite's figure for every measured action; the full regression's manifests with the tests each chunk ran and passed; the compiler, its settings, the build tool and every vendored library; and the commit it was built from with the digest of its source, every tracked file but the baseline records.

A file cannot name the commit that contains it, so the record names its source digest, the tag's message carries the record's hash, and the tag names the commit that adds the record. The baseline check proves the three agree and rebuilds the tagged commit with the recorded versions. It refuses, naming each difference, a lightweight tag or one whose signature git cannot verify, a message without the record's hash, a commit that changes more than the record, another source digest, another library pin or layout, a gas figure missing for an action the suite lists, a regression that is missing, not green, does not add up to its own manifests or does not cover the tagged tree's plan, another build tool or compiler, and any contract whose code, size, interface or named immutables differ. It can also judge a build someone already made, by content, which is how the differential run (#3926) will check its reference before it starts.

The full regression's manifest now records each chunk's tests run and passed, which the record carries. The tagging steps, including the keeper bot's matching tag, the private review copy and the testnet deploy from the same commit, are in `docs/procedures/BaselineTagging.md`. The repository rule that protects the series' tags is an owner step, and the launch check's reads of it go with #3937.

_Committed 2026-11-23 00:49 UTC (0ce058459)._
<!-- assembled-fragment: 3964-baseline-record.md sha256=466b3312a18a067a393bdef9bf5b16eccc67e88eb72403524d26fb1b3b067cca -->

## Website — plainer wording for offer assets held in the vault (#4042)

The website's whitepaper, the advanced user guide in every locale, and several landing-page and FAQ strings in German, French and Arabic now use plain wording for assets an offer sets aside in its creator's vault: "set aside in your vault" or "locked in your vault", matching what the app already says. When an NFT collateral listing sells, the guide now says the net proceeds are put in your vault.

The same plainer wording now covers the vault itself. Spanish and Chinese landing-page and FAQ strings that called the vault a "custody" now call it a vault, and the other locales, the English FAQ and the whitepaper's NFT-rental section say where an asset is held rather than calling the vault a custodian. Lines that state the Diamond itself holds funds for a step are kept as they are, because they say where the money actually is.

Nothing about how the platform behaves has changed.

Closes #4042.

_Committed 2026-11-23 02:22 UTC (f385f6a67)._
<!-- assembled-fragment: 4042-www-plainer-vault-wording.md sha256=0cadb4259f7b75eb2fdc4b432805fb978a64cb18e5afa00a51bf4ed14e49ed33 -->
