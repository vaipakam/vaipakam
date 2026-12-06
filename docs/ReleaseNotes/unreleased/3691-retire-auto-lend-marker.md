## Auto-lend — retire the old opt-in marker

The contracts carried two things called auto-lend: the product, a lender's funded standing intent (slots, lend-until, the instant-market setting), and an older per-user opt-in flag with a platform switch beside it. Nothing in the contracts read the flag; it was a marker an app could have used to post offers when a deposit landed, and no app did.

The flag, its setter and getter, the platform switch with its setter, getter and event, and the error the setter raised while the switch was off are removed. Auto-lend now means one thing: the standing intent. A user consents by setting and funding a slot, as before.

The two storage places keep their positions under retired names and are no longer written or read. The next deploy is fresh, so nothing is migrated.

Advances #3691 (the contract side). The protocol console row, the indexer's config field and the app and guide copy that name the old switch are removed with their own surfaces.
