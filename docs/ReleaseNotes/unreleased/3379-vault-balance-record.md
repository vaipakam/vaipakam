## Secured vault — each vault keeps its own balance record (Stage B3 part 1)

A user's vault now keeps the record of its own balances. For each holding it keeps three figures: what the platform put in, what is held under liens, and what is held back for the owner's queued payouts under protected account mode. Before, the platform kept these figures in its own storage and the vault trusted them. Now the platform books every change through one entry on the vault, and reads the figures back from the vault. The Diamond's three old figures are retired. They keep their storage places under declared retired names and nothing reads or writes them.

The record's code is a separate contract that the vault calls with delegatecall. It has its own storage namespace, a layout-guard root and a size test, because the vault code itself is close to the size limit. The vault's own withdrawal check reads the same record. So the owner's free balance and the figures the platform checks come from one source, and they cannot drift apart.

Booking a lien now means a call into the vault, which made two facets grow. The early-withdrawal facet's lien bookings go through one shared call site, and its split is tracked separately. The refinance facet's carry of the collateral lien, and its reservation of the old lender's proceeds, now run as self-calls to the collateral-lien host instead of being inlined. So the refinance facet and the collateral-lien host must be refreshed together.

This is a fresh-deploy change. A Diamond with open liens cannot be moved onto it in place, because those liens are in the retired figures and the new vault record would start empty.

Advances #3379. Later parts add signed terms at openings, vault-to-vault payments with receipts, and the order check, as the outflow policy design describes.

> Caveat: the depository holding and the Diamond pass-throughs that read it stay on the Diamond until part 3 (receipts).
