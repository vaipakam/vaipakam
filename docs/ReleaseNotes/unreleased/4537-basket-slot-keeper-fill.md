## Keeper — the matcher's basket slot fill step (basket loans A3d-2)

The keeper's matcher can now fill a borrower's basket offer from a lender's basket Auto-lend slot through the permissionless basket slot fill. It ships disarmed: the step runs only once an owner sets `BASKET_SLOT_FILL_ENABLED`, on top of `KEEPER_ENABLED`.

A basket slot names two or three accepted assets, each with the lender's own cap, in place of one collateral asset. The slot feed lists it with a zero collateral key, so the Auto-lend fill pass now sets these slots aside from the ordinary pair walk and reads each one's accepted assets. A slot whose read fails is left out for the run and read again next run.

The step runs inside the fill pass, after the ordinary slot fills, and shares their limits: the run's previews and sends, each owner's lending balance as the run has drawn it, the record of wallets not current on the Terms and the borrowers left in flight. It takes the borrower basket offers the basket match step left open. For a slot and a borrower it first checks for free what it can read: the same lending asset, the term and rate within the slot's, the borrower's whole amount at least the slot's smallest fill and within its room, and every asset the borrower pledges named by the slot. The fill is all or nothing: the borrower's whole amount comes from one slot.

It then asks the contract's basket slot preview. That preview does not run the slot's own admission, the owner's keeper consent, the per-asset calm check or loan creation's own checks, so before sending the step reads the keeper pause again and simulates the fill from the keeper's account. A refusal there costs no gas and is logged by its error name; a refusal that holds for every borrower of the slot (keeper consent, an inactive slot, paused swap routes) sets the slot aside for the run. A refusal that names an account (a retired or locked account, a freshly changed slot) sets the slot aside only when that account is the slot's owner; when it names the borrower's side, that borrower is passed over for the run and the slot stays in the walk. At most 100 previews and 5 sends a run.

The step moves no funds of its own. The loan opens from the slot owner's and the borrower's own vaults, under the protocol's ordinary fill. The permissionless-steps ledger now records the basket slot fill as backed by this step, which closes the gap row left open with part D.

Advances #4537.
