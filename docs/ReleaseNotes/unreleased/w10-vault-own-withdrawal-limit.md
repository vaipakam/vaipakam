## Each vault checks the withdrawal limit itself (PR pending)

A withdrawal to a wallet is measured against the withdrawal limit twice: by the platform, and by the owner's vault on its own records. The vault keeps its own 24-hour total, its own room for each asset and its own list of waiting withdrawals. It reads the price and the limit's settings itself, and decides at the moment it pays.

A withdrawal that waits is recorded in both places. It is paid when both allow it, and only for the asset, amount and recipient it was asked for. Where only a part fits, the smaller part is paid and the rest keeps waiting.

The owner, or one of the account's signers, can end a waiting withdrawal at the vault directly, also while the platform is paused. The platform then ends it too, and the money stays in the vault. Locking an account ends everything that waits.

During a long platform pause owners can still take their money out without waiting for the limit. A small public record with no owner notes when each pause began, by its own clock, and the vaults read that. A protected account's own delay always applies.
