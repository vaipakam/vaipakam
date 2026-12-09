## Security — one switch to stop a keeper address everywhere

Governance can now stop a single keeper address for every account at once. The pause role may stop an address straight away; only the admin may lift the stop. Each stop and each lift is recorded as an event naming the address, which way it went and who made the change, and anyone can read whether an address is stopped.

A stopped address cannot do anything a keeper does. It cannot act on a loan someone enabled it for, cannot act for an account that approved it, and cannot lock a vault, even with the lock permission. Steps that need the keeper role refuse it by name while the stop holds. A borrower's or lender's own actions are unaffected.

No one can newly approve a stopped address. An address already on an account's list stays there, but it no longer counts toward the five keepers an account may approve, so the account can approve a replacement without removing it first. The list as a whole stays bounded. A keeper that was enabled on an offer before it was stopped is not carried onto the loan the offer opens.

A lending adapter keeps its keeper in its own record. It now asks the platform whether that keeper is stopped before each keeper step, and the adapter's principal can name a new keeper, which may not be a stopped address.

This implements statement VLT-420 (a stopped keeper cannot lock a vault). Closes #4325.

> Caveat: the stop takes effect from the block it lands in. On a network with a public mempool it should be sent privately, so the stopped key does not see it coming and act first.
