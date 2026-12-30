## The platform's share of a settlement waits in the first vault that takes it

When a token refuses the platform's share of a repayment, a sale or a liquidation, the step completes and the share waits in a vault, reserved for the platform. It waits in the vault it came from; when the token refuses that vault too, it waits in the lender's vault of the same loan. Only when both are refused does the step refuse, naming both vaults. Anyone can move the share on once the token allows it, as before.

The event that records a waiting share names whose vault holds it.

At a sale of a lender position, interest already paid and held for the seller moves to the seller's vault. When the token refuses that vault, the sale goes on: the interest stays where it is, set aside for the seller at the same figure, until it can be moved.
