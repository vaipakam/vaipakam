## Thread — Alpha06 prepares for Wave 9 vault signatures (PR #4941)

Alpha06 now asks for the vault owner’s signature when posting an offer, adding to the lending balance or funding a reserve. Borrowers see the minimum liquidation threshold and maximum discount before signing. Each loan opened in a combined transaction retains its own source and terms.

Each Auto-lend rule’s Reinvest setting controls whether returned funds can be lent again. Adding funds leaves that setting unchanged. The app sends the protocol’s neutral values for the three renewal fields that Wave 9 records without applying.

Market and execution screens exclude due-by orders and loans with multiple collateral assets. Portfolio reports omitted records. A holder can still review cancellation of a supported pair’s dated request without copying its stored term into a new request.

Closes #4933.
