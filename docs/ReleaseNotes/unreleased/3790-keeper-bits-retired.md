## Contracts — the four keeper permissions with nothing left to do are retired

A wallet can approve a keeper for named actions. Four of those actions no
longer had any contract step that reads them. The early-close change (K1)
made the direct close, the obligation handover and the offset close the
borrower position holder's own steps. The lender-exit change (K2, #3790)
did the same for listing a position for sale, and removed the separate step
that finished a sale. The permissions to finish a sale, finish an offset,
list a position and start an early close were still accepted as grants,
though they let a keeper do nothing.

They are now retired, the same way the refinance permission was before
them. A grant or a change that names any of them is refused with the
ordinary invalid-actions error, alone or beside a permission that is still
live. The set of permissions a keeper can hold is now four: extending a
loan in place, filling a lender's standing offer, rolling a lender's repaid
loan back into their offer, and locking a protected account. The platform
is not live yet and every chain gets a fresh deploy, so no existing grant
needs to change.

Advances #3790.
