## Thread — A price the platform refuses is never read as a healthy loan

The keeper decides which of its steps may close a loan by reading the loan's health factor. When the platform refuses the price behind it, because it is old, disputed or waiting for a second source, the keeper now treats the health factor as unknown and leaves the loan for its next run. The due-date step, the interest sale and the close without a sale all follow this one rule.

A loan that has no health factor at all is still handled by the due-date steps, as before: one whose assets were not priced when it opened, one with no collateral of its own, or one whose asset has no price feed.
