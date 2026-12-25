## Thread — A wallet's goals are kept by the agent (PR #5209)

The agent now keeps a wallet's goals. A goal is a name, a target amount of one asset and a date, attached to one of the wallet's Auto-lend slots or to loans the wallet made. It is the user's own note: it locks nothing, moves nothing and changes nothing on chain.

Saving, deleting and listing goals are three new agent routes. Each is signed by the wallet and accepted once, and a save is signed over every value it stores, so the wallet shows exactly what will be kept. A change signed before one already applied to the same goal is refused, so an old request cannot undo a newer one. The testnet app's goal section signs the new text.

Goals are private to the wallet and are never served publicly. A contract wallet's approval counts on the network it was signed for, so it reads and changes that network's goals only, and the list says so. Goals are kept per deployment, because the slot and the loans a goal names exist only there, and a fresh deployment removes the ones it replaces.

The limits are configuration: 20 goals and 50 changes a day for each wallet by default.

Design: `docs/DesignsAndPlans/FeaturesOverExistingPartsDesign.md` section 4.

Closes #3771
