# Chain-only copy: reads through your wallet, token check not run (#4431)

The chain-only copy of the app now sends its reads to the connected wallet
first, when the wallet is on the network being read, and only what the
wallet cannot answer goes to a public network endpoint. A line on every
screen says which: reads go to your wallet first, or to a named public
endpoint, which sees what you look up. A page that reads another network
(a position looked up on another chain, say) names that network's public
endpoint on its own line once it has answered. A wallet that does not
answer a read within 15 seconds is passed over for that read, which then
goes to the public endpoint and is shown as such.

The copy does not run the independent token security check (its page
policy does not reach that service). A token outside the curated list is
therefore unverified in the copy on every network, including networks the
hosted check does not cover, and opening a position with it (posting
or accepting an offer, a match, a fill, a rental) is held back, with a
message that says the copy does not run the check and that curated tokens
can still be used. Steps that end or protect a position, such as repaying,
adding collateral, claiming or withdrawing, never ask the check and go
through as usual. The hosted app is unchanged.

When the wallet connects, leaves or switches network, the copy drops every
figure it had read and reads it again, so what the screens show came through
the source the line names. Before any transaction or signature, the copy
checks that the wallet is reading on that network and that no figure on it
was answered by a public endpoint since; if one was, it refuses by name and
offers to read everything again through the wallet.

The screens themselves start over at that moment too: every page under the
menu is rebuilt, so a form filled from an earlier read is filled again from
the new one rather than keeping the old figure. If you had typed into the
form, a one-line notice says the figures were read again and the form was
reset, so you can check them and fill it in again.

A step that was already under way when the figures were read again cannot
carry on with them. Each step remembers, from the moment you click, which
read it started in, and every transaction or signature it would ask for is
refused if the figures were read again since, with the message "The figures
were read again; start this step again." A transaction you had already sent
still finishes, and what it did shows on the new screen only once that
screen reads it from the network. A figure that arrives late from the
dropped read is thrown away rather than shown on the new screen.

The connected account is part of what the copy reads through: switching
to another account in the same wallet on the same network reads every
figure again, and a step started under the old account is refused. If a
step was stopped before it could put back a token approval it had given
the platform, the new screen says so: it reads that approval from the
network, shows what it stands at, and offers to remove it as a step of its
own, or to keep it.

A read that was already on its way when the copy started reading again is never handed to a screen after it. The library under the app shares one request among everyone asking the same thing, so a new screen could otherwise take a late answer from the source it had just dropped; the copy now asks such a read again through the current source, and keeps no block-number answer between calls. An approval the copy could not put back is now shown on every screen whenever its cleanup failed, not only when the read-again stopped it, so an outage or a network switch during the cleanup no longer hides it.

An error a public endpoint answered with, such as a contract call that reverted, now counts as a public answer like any other: some screens turn such an error into a figure, so it is disclosed and refuses the send in the same way. A request that got no reply at all is not counted. Each recorded approval is now read under its own record, so an earlier record's answer never shows for a later one. A zero reading no longer clears the notice at all: the approval's own transaction may not have settled, or the node may lag, so the notice says it reads zero just now and asks the user to check their wallet before dismissing it.

Three more paths now follow the same rules. The Rate Desk's match opens a loan without going through an offer review, so the copy now checks both matched offers' tokens before offering the match: a token outside the curated list holds the match back with the same message. Name lookups for addresses, which resolve on Ethereum, now go through the wallet first like other reads and are named on the screen when a public endpoint answered them. The VPFI token address and the claim checks the app keeps between refreshes are now dropped when the copy reads again, so a figure read from an earlier source is never reused for a withdrawal limit or a claim.
