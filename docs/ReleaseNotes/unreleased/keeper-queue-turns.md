## The keeper gives every item on its lists a turn

Keeper steps that work a list a part at a time now share one rule for whose turn is next. The step's own order stands for items it has not tried lately. An item it tried and could not finish goes after those, the least recently tried first. Nothing is dropped.

It applies to liquidations and exits before liquidation (still closest to liquidation first, with every second attempt going to the loan that has waited longest), LOCK requests from Telegram, owner alerts of protected accounts, notices that a fallback is ending, and the signed safety steps the relayer will send once it is installed. An owner's own alerts still arrive in order, and each owner's alerts wait only for their own. That holds for an event that names only a borrowing too: its owner is looked up first. A notice that went out but could not be recorded also gives up its place to the others. Safety steps whose deadline has passed are now marked expired wherever they stand in the queue.

No setting changes and nothing new to arm.
