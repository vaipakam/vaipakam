## Chain-only copy: carries the Terms and checks them against the chain (#4431, PR #4639)

The chain-only copy of the app now carries the text of every Terms version
it was built with, and shows it on its own Terms page with the version, the
date it took effect and its full fingerprint. Every Terms link in the copy
opens that page, so a reader sees the exact text the chain's fingerprint
covers without leaving the copy. The build refuses to produce a copy if any
carried text does not match the fingerprint registered for its version.

When the Terms gate or a Terms notice asks a wallet to accept, the copy
first checks the version and fingerprint the chain names against the text
it carries, computing the fingerprint again from those bytes. Accepting is
offered only when they match. If the chain names a newer version than the
copy carries, the copy says it predates the current Terms; if the text does
not match, it says so. In both cases no accept is offered and opening a new
position is not available in that copy, while steps that end or protect a
position (repaying, adding collateral, claiming, withdrawing) do not wait on
the Terms, as in the hosted app. The send path refuses the same case, so no
other control can record acceptance of a text the copy did not show.

The check reads only the chain. The hosted app is unchanged: it still links
the marketing site's pinned Terms pages.

Beside the carried fingerprint, the Terms page shows the version and
fingerprint the chain records now, read like every other figure in the copy,
and says whether they match the text on the page (computed again from it),
differ, or belong to another version. If the chain's record cannot be read,
it says so.
