### Ready balance controls on the Protection page (#3345 part 2)

The Protection page now has a Ready balance section. It shows the idle period in force (after which an unused Ready balance stops counting) and any change still waiting, and lets the owner change it. A shorter period, or turning one on, applies at once; a longer one, or none, waits the account's delay, and the review says which.

Each asset holding a Ready balance is listed with what is recorded, whether it still counts, and any top-up still waiting. The owner can move the whole balance back to Protected at once, or cancel a waiting top-up. Each step is reviewed, checked against the protocol before the wallet opens, and its result is read from the protocol's own records. Nothing leaves the vault.

The protection level's Ready steps now point to this section instead of saying the control was coming. Adding to a Ready balance is not offered in the app yet, and the section says so.

Closes #3345
