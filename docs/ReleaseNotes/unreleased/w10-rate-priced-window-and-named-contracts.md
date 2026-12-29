## Thread — A rate-priced token's feeds have a margin that follows their window, and pointers must be contracts

The feeds behind a token priced through an exchange rate are now read for their stated window plus a tenth of it, at least two minutes and at most an hour, instead of the window plus a flat hour. The feed register refuses a window longer than 24 hours. The setting is also refused when the underlying token has no price source of its own. If that source is removed later, the token reads as one whose price cannot be trusted, never as one that has no price.

The protocol registry refuses to propose or apply a pointer to an address that holds no contract. A rate reference that points at such an address reads as broken, never as absent. The forced-sale preview says that an asset has no price before it looks at the loan's health.

The ownership handover refuses to run on a main network while a delayed change waits on one of the contracts it hands over, because the handover would void that change. On a test network it prints a warning and goes on.
