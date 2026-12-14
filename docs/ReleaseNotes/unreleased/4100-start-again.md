## alpha05 — "Start again" on an Auto-lend balance card (PR #4506)

A stopped Auto-lend is no longer listed (the protocol drops it from the
wallet's list), so its money shows on its own balance card, "Set aside, not
lending". When nothing lends that asset, the card now carries a "Start
again" link. It opens the Lend page on Auto-lend for the asset: on the pair
the lender last used for that asset on this device, or, when there is none,
with the lending asset chosen and the collateral asked for, since the
protocol's list no longer names the pair.

On a pair whose Auto-lend is stopped, the Auto-lend form now opens on the
limits the protocol still records for it (the lowest rate, the loan-to-value
ceiling, the longest term, the end date, interest by time, and in Advanced
the most lent at once and the smallest loan) and says so. The money to add
is never prefilled. A recorded end date that has passed is kept, so the form
asks for a new one rather than dropping it. This holds for any new setup on
such a pair, not only one reached from the link.

The "start a stopped Auto-lend again" branch of the change form is removed,
with its wording: no listed Auto-lend is stopped any more, so nothing could
reach it. The review still names a record found stopped at review time.

Closes #4100

Starting again over a stopped Auto-lend replaces that record in place, as a change does: the fill restriction and market link it recorded are kept, the money already waiting counts, and adding more is optional. Following the link also closes any form on the Lend page that was opened and not sent, so the page opens on the Auto-lend setup; a step already with the wallet or sent is kept. An action held behind the Terms prompt is dropped with the prompt. While any transaction the Lend page started (a form's own, or a step inside one such as the Terms acceptance or a risk-access step) is with the wallet or the chain, or was sent and its receipt could not be read, the link waits and says so, so nothing that step belongs to changes under it. While the stopped record is still being read, the page says so instead of opening the form, so nothing typed is lost when the recorded limits arrive; if the token's decimals cannot be read, the form opens on the defaults and says why. A stopped record kept to the matching services the lender allowed keeps that restriction, so the instant-market switches are off with the reason, and none is sent.
