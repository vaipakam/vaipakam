# Chain-only copy: reads through your wallet, token check not run (#4431)

The chain-only copy of the app now sends its reads to the connected wallet
first, when the wallet is on the network being read, and only what the
wallet cannot answer goes to a public network endpoint. A line on every
screen says which: reads go to your wallet first, or to a named public
endpoint, which sees what you look up.

The copy does not run the independent token security check (its page
policy does not reach that service). A token outside the curated list is
therefore unverified in the copy, and opening a position with it (posting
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
