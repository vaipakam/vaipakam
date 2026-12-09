## alpha05 — a position token's network shown beside its id (PR #4367)

From the fresh deploy, a position token id starts with its network's chain id
times ten billion, so Base token 57 is 84530000000057. alpha05 now writes such
an id in full with a short form beside it, "84530000000057 (#57 · Base)", on
the repayment and give-away receipts, the position-token approval card and
the alerts page.

The short form comes from the one shared rule in the platform library and is
shown only when the id carries the network it was read on. An id from another
network, or one from before the network prefix, is shown in full alone and
never relabelled. Ids stay big integers or decimal strings throughout, so no
id is rounded.
