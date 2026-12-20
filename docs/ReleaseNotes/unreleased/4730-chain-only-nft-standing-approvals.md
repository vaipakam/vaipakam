## Chain-only copy — NFT approvals left by a stopped step (PR #4772)

In the chain-only copy, a step stopped when the figures are read again could
leave an ERC-20 approval behind, and the copy already recorded it and showed a
notice to remove it. NFT approvals had no such record: a vault deposit or a
rental offer stopped after its approval left the platform approved to move the
token (or the whole collection) with nothing on screen saying so.

Every NFT approval send now goes through one module, which records the
approval against its step the same way the ERC-20 path does. The depository
deposit no longer carries its own approval code: an ERC-721 deposit still asks
for a single-token approval, and an ERC-1155 deposit the operator approval the
standard needs, now through the shared module.

The notice reads an NFT approval from the chain (the token's approved address,
or the operator flag) and says whether it is in force, not in force, or could
not be read. Removing it is its own step, started by its own click: it sends
`approve` to the zero address for one token, or turns the operator flag off,
then reads the chain again at the block the removal mined in and keeps the
record if the approval still stands. A record is never dropped by a reading
alone; only the removal or the user's dismissal drops it.

Records are kept per kind, so an ERC-20 and an NFT approval on the same
contract and spender never stand in for each other.

Closes #4730.
