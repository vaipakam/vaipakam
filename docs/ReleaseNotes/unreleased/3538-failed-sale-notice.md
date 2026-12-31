## Thread — The loan page states a failed collateral sale (PR #5343)

When a loan is liquidated or defaulted and every exchange route for its collateral fails, the first failure does not move the loan into settlement in kind. The contracts undo the sale, move nothing, and record that it failed. Settlement in kind opens only if a sale fails again once that record is old enough.

The loan page now tells anyone viewing an active loan that a sale of its collateral failed, that nothing moved, and from when the loan may move to settlement in kind. The time comes from the contract, read at the same block as the loan's status. If the page cannot check, it says so. On a network whose contracts do not have this record, the page shows nothing.

Closes #3538.
