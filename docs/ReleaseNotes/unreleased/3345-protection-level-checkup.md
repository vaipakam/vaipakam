## alpha05 — protection levels and a security checkup (PR #4289)

The Protection page now opens with a protection level: Basic, Strong or Maximum. The level shown is worked out from the account's settings in force on the chain each time the page reads them. It is never stored, and a change that is still waiting counts only once it applies. If any setting could not be read, the level reads as unknown rather than guessing.

Picking a level lists the steps still missing, in the order they can be taken, and points to where each is done:
- a recovery address comes first, because a signer counts only once one is in force;
- Strong needs one signer and a Ready idle period of 1 to 30 days;
- Maximum needs two signers, co-sign on every payout, and the Ready balance moved back.

There is no one-button apply. A signer has to accept from its own wallet, and a weaker setting waits the account's delay, so a single button would claim an outcome it cannot deliver. Each level also says what no level covers: it never stops a payment a loan owes another party, and the escape route in a long pause still applies.

A new Security checkup page rates the account the same way and names the next step. It lists the recovery address, the signers, the alert channel, the anti-phishing phrase, token approvals and waiting changes. The alert channel row reports only what this browser has seen, and the anti-phishing phrase row says it is not available yet (#3346).

Advances #3345. The controls for the Ready balance itself (setting the idle period, moving Ready back) follow in the next change. Until then, those steps say so.

> Caveat: a Ready balance in an asset the vault page cannot find is not looked for; the level says when the asset list is incomplete.
