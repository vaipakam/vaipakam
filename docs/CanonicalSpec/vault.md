# Vaults (VLT)

A vault holds one owner's assets, and nothing leaves it except as these statements allow.
Figures are named by parameter id and are in the parameters table (`parameters.md`).
Sections 1 to 8 are entered.

## Section 1: what may leave a vault

The platform's rules (PLT) apply throughout and are cited by id.

## 1.1 One way out, checked twice

### VLT-001 · rule

**Who:** the platform.
**When:** an asset is to leave a vault.

Every asset that leaves a vault leaves by one step of the platform.
That step states the movement's class, its reason and the position it belongs to.
The one exception is the loan for one transaction (VLT-043), which has its own check and record.

- **Tests owed:** the defaults for a rule, and a build check that no other step can move an asset.

### VLT-002 · never

**Who:** anyone.
**When:** at any time.

Nothing leaves a vault by any way other than the one of VLT-001 and the loan of VLT-043.
A vault has no other way out, and no caller but the platform can move an asset out of it.
That holds for the vault code in force
(VLT-220, VLT-222, VLT-223).

- **Against:** VLT-T01, VLT-T02, VLT-T03.
- **Watch:** every fall in a vault's balance of an asset has a record of VLT-003 or of VLT-043.
- **Tests owed:** the defaults for a never.

### VLT-003 · rule

**Who:** the platform.
**When:** a movement out of a vault is made, or an amount is released inside a vault.

One public record is made for each movement.
It states the owner, the vault, the asset and its token id, the amount, the payee, the class,
the reason and the position.
A release that moves nothing is recorded the same way, with nothing delivered outside the vault.
The loan for one transaction is recorded by its own record (VLT-043).

- **Tests owed:** the defaults for a rule, and one record counted on every path step that pays.

### VLT-004 · rule

**Who:** the platform, then the vault.
**When:** a movement out of a vault is made.

Two checks are made, and both must pass.
The platform checks what is intended against the state of the position.
The vault then checks the outcome against its own records.
Nothing the platform can change in the same transaction can alter what the vault checks against.

- **Tests owed:** the defaults for a rule, and for each class one test where only the first
  check is made to pass.

### VLT-005 · never

**Who:** the vault.
**When:** a repayment, a collection or a close-out that the platform's own rules allow is made.

A vault's own bound never refuses a step the platform's rules allow.
Each bound a vault holds is at or outside the platform's rule at every step of a loan's life.

- **Against:** VLT-T04.
- **Watch:** not watchable from chain data alone. A wrongly refused step leaves no record.
- **Tests owed:** the defaults for a never, on every step of the loan model.

### VLT-006 · refusal

**Who:** any caller.
**When:** a movement out of a vault is attempted while another action of the platform is running.

The movement is refused, and nothing moves.
A payee or a spender that is handed control during a movement cannot start a second one.
This is PLT-111 as a vault applies it.

- **Refused as:** an action is already running.
- **Refused for:** anyone.
- **Tests owed:** the defaults for a refusal, with a payee that calls back.

## 1.2 How much may leave

### VLT-010 · rule

**Who:** the vault.
**When:** any movement is made.

A movement never exceeds the vault's tracked holding of that exact asset:
its kind, its contract and its token id.

- **Tests owed:** the defaults for a rule.

### VLT-011 · rule

**Who:** a vault's owner.
**When:** the free balance of an asset is read.

The free balance is what the owner deposited or adopted and what was credited to them,
less what they withdrew or spent,
and less everything that holds a balance, by the one list in the domain's outline.
It is never more than the vault's balance of the asset less everything held.

- **Tests owed:** the defaults for a rule, and the balance check on every path.

### VLT-012 · refusal

**Who:** a vault's owner.
**When:** a withdrawal asks for more than the free balance.

The withdrawal is refused, and nothing moves.

- **Refused as:** more than the free balance, with the amount asked and the amount free.
  What holds the rest is given by the read of VLT-013.
- **Refused for:** owner.
- **For the mistake:** VLT-M15, VLT-M18, VLT-M21 and VLT-M42, refuse.
- **Tests owed:** the defaults for a refusal.

### VLT-013 · rule

**Who:** anyone.
**When:** the balance of one asset in one vault is read.

A read states, for that asset, the free balance and each thing that holds the rest,
by the one list in the domain's outline.

- **Tests owed:** the defaults for a rule, and the read compared with the balance helper.

### VLT-014 · never

**Who:** a vault's owner.
**When:** at any time.

A balance that anything in the outline's list holds never leaves the vault by the owner's
withdrawal: a lien of any kind, an amount held for a position, a queued payout, the Ready
balance, or an open allowance's reservation.

- **Against:** VLT-T05.
- **Watch:** after every withdrawal, the vault's balance is at least the sum of everything held.
  A multi-unit NFT's balance is read as VLT-354 states.
- **Tests owed:** the defaults for a never.

### VLT-015 · rule

**Who:** the vault.
**When:** a payment is made for the other side of a position.

The payment is drawn against the lien for that position and never exceeds it.
The lien falls by what was paid.

- **Tests owed:** the defaults for a rule.

### VLT-016 · rule

**Who:** the vault.
**When:** the most a loan can owe at a moment is worked out.

The most a loan can owe is the principal still owed,
plus the interest bound carried from before the principal last changed,
plus interest at the loan's highest rate over the real time since that change,
plus the largest late fee and the fees the signed terms allow.
Interest the lien has itself paid is subtracted once.
For a loan whose terms carry a full-term interest minimum, the interest since that change is
counted over the longer of the time elapsed and the whole signed term.

- **Tests owed:** the defaults for a rule, with worked examples at each edge and one after a
  part repayment.

### VLT-017 · never

**Who:** the platform.
**When:** collateral or its proceeds leave a collateral lien for the lender's side without the
owner's own authorization.

What leaves never exceeds the most the loan can owe at that moment (VLT-016).
Proceeds of a sale are counted as measured.
Collateral handed over in kind is valued once, by the vault's own reading of the price, at
the moment the split between the two sides is recorded (VLT-143).
A slice fixed then is not valued again when it is claimed or bought out, so a later rise in
the collateral's price never refuses it.

- **Against:** VLT-T06.
- **Watch:** for each close-out, what the lender's side received against the figure of VLT-016.
- **Tests owed:** the defaults for a never.

### VLT-018 · rule

**Who:** the vault.
**When:** collateral with no price is to be handed to the lender's side.

It is handed over only whole, and only at or after the lien's own date.

- **Tests owed:** the defaults for a rule.

### VLT-019 · rule

**Who:** the vault.
**When:** a lien is recorded, and when a payment is made from it to anyone but the other side.

Each lien carries a budget for each class of such payment:
the treasury and the reserve, the backstop, a non-party paid for running a step,
and the parts of that one loan's opening fee that go to an inviter, an integrator or an
invited user. Those parts are set once, when the lien is recorded.
Payments of a class are debited from its budget, and their sum never exceeds it.

- **Tests owed:** the defaults for a rule, with repeated payments against one lien.

### VLT-020 · rule

**Who:** a caller who pays a loan's debt at a liquidation.
**When:** that caller is paid collateral.

The caller is paid collateral only against the record of that repayment.
The collateral paid is worth no more than the repayment, by the vault's own reading of the
price, at the widest discount the settings allow [PRM-004].

- **Tests owed:** the defaults for a rule.

## 1.3 Who may be paid

### VLT-030 · rule

**Who:** a vault's owner.
**When:** the owner withdraws.

A withdrawal pays the owner's own wallet.
With protection on, it may instead pay a destination in force for that account (section 5).
A scheduled payment of a protected account pays the same addresses (VLT-540).

- **Tests owed:** the defaults for a rule.

### VLT-031 · refusal

**Who:** a vault's owner.
**When:** a withdrawal names any address other than those of VLT-030.

The withdrawal is refused, and nothing moves.

- **Refused as:** not the owner's wallet, with both addresses.
- **Refused for:** owner.
- **For the mistake:** VLT-M16, refuse.
- **Tests owed:** the defaults for a refusal.

### VLT-032 · refusal

**Who:** anyone but the account's manager.
**When:** a withdrawal names that account.

The withdrawal is refused, and nothing moves.
The manager is the owner wallet, or the wallet that replaced it.

- **Refused as:** not the account's manager.
- **Refused for:** anyone but owner.
- **For the mistake:** VLT-M17, refuse.
- **Tests owed:** the defaults for a refusal, for each other kind of caller.

### VLT-033 · rule

**Who:** the vault.
**When:** a payment is made for a position.

The amount can reach only whoever holds that position's token when it is released.
The holder is read from the position token itself, which no lending step of the platform can
write.
Until it is released the amount rests in the vault recorded for that side of the position,
held for the position, or in the paying vault when it cannot be delivered there (VLT-072).
It is released to the holder's own vault (VLT-200), which must be a genuine vault (section 3)
whose own owner record names that holder, or, once that holder has been replaced there as
owner (VLT-452), the owner wallet on record. It is never paid to a wallet.

- **Tests owed:** the defaults for a rule, with the first holder, with a later one, with a
  holder whose wallet was replaced as its own vault's owner, once and twice, a holder that
  manages a second vault by a replacement (never paid into it), and a holder with no vault of
  its own (the amount stays held, VLT-034).

### VLT-034 · rule

**Who:** anyone whose step pays a position on a live loan that they do not hold.
**When:** a repayment, a liquidation, a default or a periodic sale pays the other side.

The amount is held for the position, and its holder collects it.
No step creates a vault for a holder who did not ask for one.

- **Tests owed:** the defaults for a rule.

### VLT-035 · rule

**Who:** the holder of a position's token.
**When:** the holder's own step releases an amount: a cancel, a size-down, taking out surplus
collateral, taking back a reserve, or a collection.

The amount is released at once into the holder's vault as free balance.

- **Tests owed:** the defaults for a rule.

### VLT-036 · rule

**Who:** the holder of a position's token, and anyone it allows to run a collection.
**When:** the holder allowed others to run one side's collection, and the loan was repaid.

The holder, or the manager of its account, may allow anyone to run the collection of one side
of one loan, only while the platform is not paused. It may withdraw that at any time.
The allowance names the holder: it lapses when the token moves, and does not return with it.
A collection run by another pays exactly what the holder's own would, into the holder's vault
(VLT-033), and uses the allowance up. The caller names no recipient, sale or route, and is
paid nothing. The record names the loan, the side, the holder paid and who ran it.
(DPL owed: the switch that offers this, and its state at launch.)

- **Tests owed:** the defaults for a rule, for each side, with the token moved away and back,
  an allowance withdrawn in a pause and with the switch off, and a flagged caller and holder.

### VLT-048 · rule

**Who:** anyone.
**When:** a loan has ended, and a recovered account (VLT-630) holds one of its position tokens.

Anyone may run that side's collection, with no allowance and no switch (VLT-036).
It pays exactly what the holder's own would, into the account's own vault (VLT-033), and the
sweep moves it on to the recovery address (VLT-632).
The caller names no recipient, sale or route, and is paid nothing.
A loan in the fallback state has not ended: its own end comes first.
The caller, the account and its owner on record are each screened (PLT-060).
The record names the loan, the side, the account paid and who ran it.

- **Tests owed:** the defaults for a rule, for each side, with a loan repaid, defaulted, and matched
  out of the fallback state; with one still in that state, refused, and collected after its end;
  with an account that is only locked, refused; with one replaced and then recovered; with the
  switch off; and with the sweep after it.

### VLT-046 · refusal

**Who:** anyone but the holder.
**When:** they run a position's collection with no allowance in force (VLT-036), while its switch
is off, or on a loan that was not repaid, and the holder's account is not recovered (VLT-048).

The collection is refused, and nothing moves.
A loan ended by a default, a liquidation or the fallback is collected only by its holder, a
recovered account apart (VLT-048).

- **Refused as:** no allowance in force, naming the loan and the side.
- **Refused for:** anyone but holder.
- **Tests owed:** the defaults for a refusal, with a loan ended by each of those three.

### VLT-037 · never

**Who:** the vault's owner, and the platform.
**When:** an amount is held for a position.

An amount held for a position leaves in one way only: to whoever holds that position's token
at that moment.
It becomes free balance in the same vault if that vault is the holder's own vault (VLT-200),
and is paid to the holder's vault otherwise.
Neither the owner of the vault that holds it nor the platform can withdraw it, spend it or
send it anywhere else.

- **Against:** VLT-T07.
- **Watch:** every fall in an amount held for a position is matched by a payment to its holder.
- **Tests owed:** the defaults for a never.

### VLT-038 · rule

**Who:** the account an amount already belongs to.
**When:** an amount in that account's own vault, under a lien, is released to it.

The lien falls by exactly the amount, nothing moves, and the free balance rises by it.
The release is refused unless the vault then holds that amount free of every lien.

- **Tests owed:** the defaults for a rule.

### VLT-039 · rule

**Who:** the vault.
**When:** a payment is made to the treasury, the reserve or the backstop.

Each is paid only at the address fixed in the vault's own code (section 3).

- **Tests owed:** the defaults for a rule, and a deploy check of each address.

### VLT-040 · rule

**Who:** the vault.
**When:** any sale of an asset under a lien is made.

The vault makes the sale itself.
It takes no more than the lien from itself.
It measures what arrived, at itself or at the vault that receives it for the other side.
It refuses a sale that brings less than its own floor:
the price guard's value of what was sold, less the widest slippage the settings allow [PRM-003].

- **Tests owed:** the defaults for a rule, at the floor and one step below it.

### VLT-041 · rule

**Who:** a non-party paid for running a step, or an inviter.
**When:** the vault pays them at their wallet (PLT-003).

The vault cannot establish who a non-party is.
The payment is bounded by the lien's budget for that class (VLT-019), and by nothing else.

- **Tests owed:** the defaults for a rule.

### VLT-042 · never

**Who:** the platform.
**When:** at any time.

A vault pays the platform's own address for one purpose only:
a fee in the platform's own token, inside an authorization its owner gave.
No other asset and no other purpose reaches the platform's address from a vault.
The treasury is a separate address and is never the platform's own
(DPL owed: the treasury's address is never the platform's own).

- **Against:** VLT-T08.
- **Watch:** every arrival at the platform's address from a vault is in the platform's token.
- **Tests owed:** the defaults for a never.

### VLT-043 · rule

**Who:** the owner of an amount set aside to lend who allowed lending for one transaction.
**When:** such a loan is made from it.

Only the part that is not lent may go, and nothing else in the vault.
The vault measures its own balance before and after, and refuses any outcome in which it holds
less at the end than it started with plus its fee.
Nothing is booked as lent: the loan and its fee have a public record of their own.
The borrowing contract repays in that transaction, on an allowance it gave for that loan's total.
It is refused while the platform or the asset is paused, for a flagged caller, and for a caller
not current on the Terms. A lender who is flagged, locked or replaced is never drawn.

- **Tests owed:** the defaults for a rule, and a path where the amount is not returned.

### VLT-044 · rule

**Who:** a seller of a lender's position.
**When:** the seller's claim for interest earned before the sale is paid.

Only the seller that the sale's own terms record is paid, and no more than that claim.

- **Tests owed:** the defaults for a rule.

### VLT-045 · rule

**Who:** the platform.
**When:** a position has changed hands and its custody is moved.

The custody moves only to the vault of whoever holds that side's token now.
It stays under a lien there, and is not credited as free balance.

- **Tests owed:** the defaults for a rule.

## 1.4 The owner's own withdrawal

### VLT-047 · refusal

**Who:** anyone but the owner.
**When:** they fund a group's collateral reserve from the owner's vault while no refill is due
(VLT-167): no rule in force (VLT-168), the reserve not below its trigger, a loan of the group not
open or its borrower side not held by the vault's owner, within the refill spacing [PRM-132] of
the group's last refill or of an unlock, or nothing to move by the least of VLT-167's limits.

The step is refused, and nothing moves.

- **Refused as:** no refill is due, naming the group and the reason.
- **Refused for:** anyone but owner.
- **Tests owed:** the defaults for a refusal, with each reason in turn.

### VLT-050 · always possible

**Who:** a vault's owner.
**When:** the vault holds a free balance.

The owner can withdraw the free balance to their own wallet, without anyone else's help.

- **From:** a vault that is open.
- **By:** withdraw. While paused, the escape withdrawal.
- **Except under:** a pause, for no longer than the escape period (VLT-091);
  protection, for the account's own delay (VLT-500), and a lock for as long as it lasts (section 5);
  a flag on the wallet, for as long as it lasts (PLT-060);
  the withdrawal limit, for its delay (VLT-054, VLT-055), never on the escape withdrawal (VLT-093);
  and an asset whose own code refuses the transfer.
  While a recovery address is in force, the escape withdrawal pays that address (VLT-091).
- **Holds through:** running; paused; asset-paused; outage-window; price-not-vouched; no-price;
  protected; cool-down; screen-unreadable; terms-not-current.
- **Tests owed:** the defaults for an always possible.

### VLT-051 · rule

**Who:** a party taking a step of their own.
**When:** the step is sent together with a withdrawal of what it credits.

The withdrawal takes the lesser of what that step credited to the party's vault and what is
withdrawable at that moment.
It gives no authority: every check of an ordinary withdrawal applies.
If the withdrawal is refused, the step still stands and the amount stays as free balance.

- **Tests owed:** the defaults for a rule, and a path where the withdrawal is refused.

### VLT-052 · rule

**Who:** a vault's owner.
**When:** a withdrawal is made.

A withdrawal names one asset, and only that asset leaves.
For a single NFT the amount is one, whatever amount is stated.

- **Tests owed:** the defaults for a rule.

### VLT-053 · rule

**Who:** a vault's owner.
**When:** a withdrawal the owner chose to make ends.

It ends in one of three ways, and says which: paid, queued, or refused.
It never succeeds while paying nothing and queuing nothing.
A withdrawal the withdrawal limit holds ends as queued (VLT-054, VLT-055).

- **Tests owed:** the defaults for a rule, with a lock and with a full queue.

### VLT-054 · rule

**Who:** a vault's owner.
**When:** the owner withdraws an asset that has a price, and the vault's withdrawals of such
assets to a wallet within the limit's window [PRM-109] pass the withdrawal threshold [PRM-107].

The withdrawal waits the withdrawal delay [PRM-108].
Where the owner has set the vault's own threshold or delay (VLT-094), those are the ones used.
A withdrawal to a trusted address of the vault does not wait for the threshold (VLT-095).
It is queued whole: it is not split, and it is not refused for the limit.
Queued withdrawals not yet released count toward the threshold too.

- **Tests owed:** the defaults for a rule, with a withdrawal just under and just over the
  threshold, a queued withdrawal that counts, and an account with protection off and on.

### VLT-055 · rule

**Who:** a vault's owner.
**When:** a withdrawal is larger than the vault's room for that asset [PRM-110], or than the
platform's room for that asset [PRM-112].

The withdrawal is queued.
A release pays what the room allows and keeps the rest in its row, with the time it already
served.

- **Tests owed:** the defaults for a rule, with each room short in turn, and a release in parts.

### VLT-056 · never

**Who:** any caller.
**When:** the withdrawal limit is in force.

The limit never delays, holds or refuses a repayment, a liquidation, a claim, any payout into
a vault, a treasury movement or a clawback to the recovery address.

- **Against:** VLT-T45.
- **Watch:** no step other than a withdrawal to a wallet is queued or refused for the limit.
- **Tests owed:** the defaults for a never, with every room at nil.

### VLT-057 · rule

**Who:** a vault's owner.
**When:** a withdrawal is measured against the withdrawal limit.

A price that is not vouched for delays the withdrawal of an asset that has a price.
Such an asset is never counted as worth nothing.
A held withdrawal of such an asset is released only on a price vouched for.
An escape withdrawal is counted and never waits for one.
An asset with no price, and an NFT, count nothing toward the threshold.
The NFT count [PRM-111] binds NFTs.

- **Tests owed:** the defaults for a rule, with a price not vouched for, an asset with no price,
  and NFTs up to and past the count.

### VLT-058 · never

**Who:** any caller.
**When:** a withdrawal reaches or passes any line of the withdrawal limit.

The withdrawal limit never pauses the platform.

- **Against:** VLT-T46.
- **Watch:** no pause begins in a step that queued a withdrawal for the limit.
- **Tests owed:** the defaults for a never, with every room at nil.

### VLT-059 · setting

**Who:** whoever changes a setting of the withdrawal limit.
**When:** a setting of the limit is changed.

Every setting of the limit has a floor and a ceiling, and the limit cannot be switched off.
A change that tightens the limit applies when it is made.
A change that loosens it waits a further delay, and the pause wallet may cancel it while it
waits.
The platform's room for an asset is never below its least multiple of a vault's room.

- **Parameter:** PRM-107, PRM-108, PRM-109, PRM-110, PRM-111, PRM-112.
- **Tests owed:** the defaults for a setting, with each bound, a loosening cancelled, and a
  platform's room asked below its floor.

### VLT-094 · rule

**Who:** a vault's owner.
**When:** the owner sets the vault's own withdrawal threshold, delay or room.

Each is kept inside the bounds of the platform's own setting (VLT-059).
The vault's own room is never above the platform's room for a vault [PRM-110].
A stricter value applies when it is set.
A looser value applies only after the delay in force when it was asked has passed.
The owner may cancel a looser value while it waits.
No owner changes the platform's room [PRM-112].

- **Tests owed:** the defaults for a rule, with each of the three made stricter and looser, a
  looser value cancelled, a value outside a bound, and a room asked above the platform's.

### VLT-095 · rule

**Who:** a vault's owner.
**When:** the owner names a trusted withdrawal address for the vault, or removes one.

A vault holds no more trusted addresses than the set number [PRM-113].
A new address becomes trusted only after the delay in force when it was named has passed.
A withdrawal to a trusted address does not wait for the threshold.
It is still counted against the limit's window, and the vault's room and the platform's room
still bind it.
Removing an address applies when it is made.

- **Tests owed:** the defaults for a rule, with a withdrawal to an address before and after it
  is trusted, a withdrawal to a trusted address past each room, a removal, and the set number
  reached.

### VLT-096 · never

**Who:** any caller.
**When:** a vault's own withdrawal settings or its trusted addresses are changed.

No step loosens a vault's own withdrawal settings, or makes an address trusted, sooner than
the delay in force when the change was asked.

- **Against:** VLT-T47.
- **Watch:** no looser setting and no trusted address takes effect before its recorded time.
- **Tests owed:** the defaults for a never, with a change asked and then the delay shortened.

### VLT-097 · rule

**Who:** a vault's owner.
**When:** the vault is locked while a looser setting or a new trusted address waits.

A lock ends both, as VLT-414 states: neither takes effect while locked or after the unlock.
Each is asked for again, and waits again.

- **Tests owed:** the defaults for a rule, with a lock set before and after the wait would end,
  and an unlock that brings neither back.

### VLT-098 · setting

**Who:** whoever changes the number of trusted addresses a vault may hold.
**When:** the number is changed.

The number has a floor and a ceiling.
Lowering it removes no address a vault already trusts; it only stops new ones.

- **Parameter:** PRM-113.
- **Tests owed:** the defaults for a setting, with each bound, and a vault above a lowered number.

## 1.5 Allowances

### VLT-060 · never

**Who:** the vault.
**When:** an allowance is open.

An open allowance never exposes more than the one lien it was granted against.
While it is open the vault refuses every other movement (VLT-062), and anyone can close it
(VLT-064).

- **Against:** VLT-T09.
- **Watch:** no vault holds an open allowance at the end of any block. One that does is the
  sign of a fault in the step that opened it.
- **Tests owed:** the defaults for a never.

### VLT-061 · rule

**Who:** the vault.
**When:** a swap or a sale needs a spender to take an asset from the vault.

An allowance is granted only against a lien and never above it:
for a token an exact amount, and for a single NFT that one token.
Granting it reserves the amount and does not yet lower the lien.

- **Tests owed:** the defaults for a rule.

### VLT-062 · refusal

**Who:** any caller.
**When:** an allowance is open on a vault, and another movement or another allowance is asked.

It is refused, and nothing moves.
While the allowance is open the lien counts in full.

- **Refused as:** an allowance is open.
- **Refused for:** anyone.
- **Tests owed:** the defaults for a refusal.

### VLT-063 · rule

**Who:** the vault.
**When:** an open allowance is closed.

The vault measures what the spender took from the allowance itself, not from its own balance:
for a token, the amount granted less the allowance that remains;
for a single NFT, the whole token if the vault no longer holds it, and nothing otherwise.
The lien falls by exactly that, and the allowance is cleared.
An allowance that was never used leaves the lien whole.

- **Tests owed:** the defaults for a rule, with tokens sent into the vault in between.

### VLT-064 · always possible

**Who:** anyone.
**When:** an allowance is open on a vault.

Anyone can close an open allowance.
Closing it can only reduce what the vault has exposed.

- **From:** an allowance that is open.
- **By:** close.
- **Except under:** nothing. Closing stays possible while the platform is paused.
- **Holds through:** running; paused; asset-paused; outage-window; price-not-vouched; no-price;
  protected; locked; cool-down; recovered; flagged-caller; screen-unreadable; terms-not-current.
- **Tests owed:** the defaults for an always possible.

### VLT-065 · never

**Who:** the vault.
**When:** at any time.

A vault never grants an approval over a whole collection.

- **Against:** VLT-T03, VLT-T10.
- **Watch:** no collection-wide approval is ever set with a vault as the owner.
- **Tests owed:** the defaults for a never.

### VLT-066 · rule

**Who:** the vault.
**When:** an outside marketplace or order book asks whether the vault signed an order.

The vault answers yes only for an order it recorded under its owner's commitment,
and only to the marketplace or order book that order names.
While the platform is paused every such order reads as unsigned.
A signature with no allowance moves nothing.

- **Tests owed:** the defaults for a rule, before, during and after a pause.

### VLT-067 · rule

**Who:** the vault.
**When:** an order is recorded for an asset under a lien.

The vault records an order only if its price is paid to this vault itself,
at or above the lowest price its owner committed,
never below the principal the lien records as owed,
and with its fees inside the lien's budgets.

- **Tests owed:** the defaults for a rule.

### VLT-068 · rule

**Who:** the platform.
**When:** a step opens an allowance.

The step that opens an allowance closes it before the step ends.
An allowance left open by a fault stays bounded by VLT-060 until someone closes it.

- **Tests owed:** the defaults for a rule, and a path where the closing is made to fail.

### Model: an allowance

**States:**

- None (start): no allowance has been open on the vault.
- Open: an allowance is granted and not yet closed.
- Closed (end): the last allowance was closed and cleared. Another may be granted.

**Steps:**

| From | Step | Who | Guarded by | To |
| --- | --- | --- | --- | --- |
| None | Grant | The platform, inside a swap or a sale | VLT-061 | Open |
| Closed | Grant | The platform, inside a swap or a sale | VLT-061 | Open |
| Open | Close | The step that opened it, or anyone | VLT-063, VLT-064, VLT-068 | Closed |

**Refusals out of state:**

| Step | Refused by |
| --- | --- |
| Grant | From Open: while one is open, VLT-062 |
| Close | With none open a close changes nothing. VLT-064 names its only state, an allowance that is open |

## 1.6 What arrives

### VLT-070 · rule

**Who:** the platform.
**When:** any movement is booked.

What is booked is what arrived at the payee, measured there, and never what was sent.

- **Tests owed:** the defaults for a rule, with a token that delivers less than it sends.

### VLT-071 · refusal

**Who:** a party who chose to start a step now.
**When:** any movement inside that step delivers less than it sent.

The whole step is refused, and nothing moves.
This holds at every hop: out of a vault, onward, and into the receiving vault.

- **Refused as:** less arrived than was sent, with both figures.
- **Refused for:** anyone.
- **For the mistake:** VLT-M08, refuse.
- **Tests owed:** the defaults for a refusal, with the short delivery at each hop.

### VLT-072 · rule

**Who:** the paying vault.
**When:** a payment that must not fail cannot be delivered, because the token refuses it.

The amount is held in the paying vault for the position it is owed to.
That record is proof of payment, as a receipt in the receiving vault is.
A debt whose repayment is delivered or held in full is repaid, and the collateral returns
without waiting for the lender's side to collect.

- **Tests owed:** the defaults for a rule, with a token that blocks the payee.

### VLT-073 · refusal

**Who:** any caller.
**When:** a loan's opening payment, or the purchase of a lender's side, cannot be delivered.

The whole step is refused, and nothing moves. Such a payment is never held.

- **Refused as:** the payment could not be delivered.
- **Refused for:** anyone.
- **Tests owed:** the defaults for a refusal.

## 1.7 What the owner must have committed

### VLT-080 · never

**Who:** the platform.
**When:** at any time.

By PLT-013 nothing leaves a vault unless its owner committed it. The vault adds its own check:
what was committed leaves only to a party the vault can establish itself,
within an amount the vault can bound itself.

- **Against:** VLT-T01, VLT-T11, VLT-T12.
- **Watch:** every movement's class and position name a commitment the vault holds.
- **Tests owed:** the defaults for a never.

### VLT-081 · never

**Who:** the platform.
**When:** an asset is taken from a wallet.

No step of the platform takes a token from a party's wallet on a standing approval.
A token is taken from a wallet only by the payer's own vault, under a permit the payer
signed for that purpose.
The permit is a signature under PLT-112: one amount, one purpose, used once, until its deadline.
An NFT is never taken from a wallet: its owner sends it. A contract may send a token (VLT-116).
A contract that borrows for one transaction is not a party's wallet: its return is VLT-043's.

- **Against:** VLT-T13. The replay of a permit is answered by PLT-112 (PLT-T14).
- **Watch:** no token leaves an account with the platform's address as the spender, outside the
  return of a recorded loan for one transaction.
- **Tests owed:** the defaults for a never.

### VLT-082 · rule

**Who:** the platform.
**When:** a vault's check passes.

What a vault does not check is stated here, and stays under the platform's own rules:
the rate and the term a loan is recorded at, and the interest due;
whether a priced loan may be liquidated now, and what it owes on the day;
who a budgeted non-party is;
and whether a payment is delivered or held.
The loss a fault in those could cause is bounded by the vault's floor (VLT-040),
the most a loan can owe (VLT-016) and the budgets (VLT-019).

- **Tests owed:** the defaults for a rule, one abuse case for each of the four.

## 1.8 Pause, lock and the escape route

### VLT-090 · refusal

**Who:** any caller.
**When:** the platform is paused, and a movement out of a vault is asked that is neither part
of a step PLT-041 keeps open nor the escape withdrawal of VLT-091.

The movement is refused, and nothing moves.

- **Refused as:** the platform is paused, with the time the escape route opens.
- **Refused for:** anyone.
- **For the mistake:** VLT-M19, refuse.
- **Tests owed:** the defaults for a refusal, for every class.

### VLT-091 · rule

**Who:** a vault's owner.
**When:** an administrative pause has lasted, without a break, as long as the escape period
[PRM-001].

The owner may withdraw their own free assets from their own vault to their own wallet while
the pause lasts.
A payout the owner queued before the pause is released by the escape too.
While a recovery address is in force the escape pays that address, with protection on or off.
A ban from an adoption (VLT-173) does not stop the escape while it pays a recovery address.
An automatic pause during the period does not start the count again.
The period that applies is the one in force when the pause began.
The time the escape route opens is readable from the start of the pause.

- **For the mistake:** VLT-M20, warn only. The rule is intended and must be findable.
- **Tests owed:** the defaults for a rule, a path that changes the period during a pause, and a
  vault banned by an adoption, with a recovery address in force and with none.

### VLT-092 · never

**Who:** a vault's owner.
**When:** protection is on, a destination list is set, or the vault is locked.

A vault's protection never delays, redirects or blocks a payment a lien owes to another party.
A payment owed to a locked owner stays in the vault and does not stop the step that pays it.

- **Against:** VLT-T14.
- **Watch:** no default or liquidation, and no repayment but one that VLT-422 refuses from a locked
  account's own vault, is refused for the state of a party's protection.
- **Tests owed:** the defaults for a never, with each protection setting on each side, and a
  repayment from a wallet while the payer's account is locked.

### VLT-093 · rule

**Who:** a vault's owner.
**When:** the owner makes the escape withdrawal of VLT-091.

The withdrawal limit does not queue the escape withdrawal: it pays at once.
It is counted against the limit's window and rooms. Where its asset has a price and none is
vouched for, it counts as the whole threshold, so every later withdrawal the threshold binds
waits until it leaves the window, and it empties the vault's and the platform's room for that
asset.
A lock, and the delay of protection, apply to it as VLT-050 states.

- **Tests owed:** the defaults for a rule, with an escape past the threshold and past each room,
  and one with no price vouched for followed by a withdrawal within the window.

## Outcome under each condition of the platform (section 1)

A cell names the statement that decides it. "Open" means the condition does not refuse the step.

| Movement | Paused | Asset paused | Caller flagged | Payee flagged | Screen cannot be read | Terms not current | No price, or a price not vouched for | Sequencer was down |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| The owner's withdrawal | VLT-090, then VLT-091 | Open (PLT-051) | PLT-060 | PLT-060 | PLT-065 | Open (PLT-071) | No price: needs none. A price not vouched for: delayed (VLT-057) | Open |
| The release of a queued payout | VLT-090, then VLT-091 | Open (PLT-051) | PLT-060 | PLT-060 | PLT-065 | Open (PLT-071) | Needs none, but a held withdrawal of an asset that has a price is released only on a price vouched for (VLT-057) | Open |
| A release by the holder's own step | PLT-040 | Stated with the step, in its own domain | PLT-060 | The holder is the caller | PLT-065 | Open (PLT-071) | Stated with the step | Stated with the step |
| A collection | PLT-040 | Open (PLT-051) | PLT-060 | The holder is the caller | PLT-065 | Open (PLT-071) | Needs no price | Open |
| A collection run by another (VLT-036, VLT-048) | PLT-040 | Open (PLT-051) | PLT-060 | PLT-060 | PLT-065 | Open (PLT-071) | Needs no price | Open |
| A payment for the other side, on a repayment | Open (PLT-041) | Open (PLT-051) | Open (PLT-061) | Held (PLT-062) | Never asks | Open (PLT-071) | Needs no price | Open (PLT-090) |
| A payment for the other side, at a close-out by force | PLT-040 | Open (PLT-051) | Refused for a liquidation it starts (PLT-060). Open with no reward for a step of PLT-063 | Held (PLT-062) | Never asks | Open (PLT-071) | Not vouched for: refused (PLT-080). No price: handed over whole (VLT-018) | PLT-090 |
| Any sale of an asset under a lien | PLT-040 | Open (PLT-051) | As its step | Held (PLT-062) | As its step | Open (PLT-071) | Not vouched for: refused (PLT-080). No price: nothing is sold (VLT-018) | Waits (PLT-090, PLT-080) |
| Principal to a borrower at an opening | PLT-040 | PLT-050 | PLT-060 | PLT-060 | PLT-065 | PLT-070 | Stated in the loan domain | Stated in the loan domain |
| The purchase of a lender's side | PLT-040 | PLT-050 | PLT-060 | Held (PLT-062) | PLT-065 | PLT-070 for the buyer | VLT-135 with no owner present. Otherwise stated in the exits domain | Stated in the exits domain |
| A non-party paid at a wallet, and an inviter | As its step | As its step | Not paid (PLT-063) | Not paid (PLT-060) | PLT-065 | Never asked (PLT-071) | As its step | As its step |
| A seller's claim for interest (VLT-044) | As the payment it is part of | Open (PLT-051) | As the payment | Held (PLT-062) | Never asks | Open (PLT-071) | Needs no price | Open |
| A side's custody moved to its new holder | PLT-040 | Open (PLT-051) | PLT-060 | PLT-060 | PLT-065 | Open (PLT-071) | Needs no price | Open |
| The loan for one transaction | VLT-043 | VLT-043 | VLT-043 | The lender is not drawn (VLT-043) | PLT-065 | VLT-043 | Needs no price | Open |

A payment to the treasury, the reserve or the backstop, a fee in the platform's token, and an
allowance take the outcome of the step they are part of. While the platform is paused an order
a vault recorded reads as unsigned (VLT-066).

## Section 2: the vault itself

The platform's rules (PLT) and section 1 apply throughout and are cited by id.
"Position" means one side of one loan or of one open offer. "Genuine vault" is defined in
section 3.
"Lien" alone means a position lien (VLT-120). A reserved commitment (VLT-141) is not a lien.

## 2.1 What a vault is

### VLT-100 · rule

**Who:** a wallet.
**When:** it uses the platform on a network.

A wallet has at most one vault of its own on a network (VLT-200), and a vault has one owner
on record at a time. A wallet becomes the owner on record of another wallet's vault only by
a replacement (VLT-452), and manages it beside its own.
A wallet's free balance on a network rests only in its own vault or in one it manages.
What is held for a position that wallet holds may rest in another vault until it is collected
or its custody is moved (VLT-033, VLT-045).
No vault holds another owner's free balance.

- **Tests owed:** the defaults for a rule.

### VLT-101 · rule

**Who:** the platform, a vault's owner and its signers, and the holder of a position's token.
**When:** a vault is asked to do something.

A vault answers to three voices, and none can speak for another. The platform alone asks it to move
an asset, and only within section 1. The owner alone, with the signers the owner named, gives its
authority: what the owner commits, and the owner record of VLT-180. A position's holder alone (after
a replacement, the owner of VLT-455) gives the authority for that position's own lien (VLT-131,
VLT-185), and for nothing else there. The platform gives none. Every other caller a vault answers is
named in its own statement, and none of them chooses where an asset goes: a step one of them may run
pays only the payee the vault's own record names (VLT-511, VLT-542, VLT-620, VLT-632, VLT-644).

- **Tests owed:** the defaults for a rule, with each voice attempting each other's part.

### VLT-102 · rule

**Who:** anyone who sends an asset to a vault's address.
**When:** the asset is sent on a network other than the one that shows the address.

A vault's address is valid only on the network that shows it.
An asset sent to that address on another network is in no vault of this network.
Where the platform's own address differs there, no vault can exist at that address and no
step recovers the asset.
Where the same owner's vault can come to exist at that address there, the asset is untracked
in it from its creation (VLT-162).
(DPL owed: which of the two holds between each pair of networks.)

- **For the mistake:** VLT-M01, warn only. The platform has no say at that address there.
- **Tests owed:** the defaults for a rule.

### VLT-103 · rule

**Who:** the vault.
**When:** at any time.

A vault's records are kept in the vault and nowhere else:
its balances, its commitments, its liens, its receipts, the amounts it holds for a position,
and its owner record.
The platform keeps the record of each loan and each offer, and totals worked out from the
vaults' records: how much of each asset is pledged, and the market's lending figures.
Such a total is never used as a vault's balance.
Any figure the platform gives for a vault's balance is a read of the vault.

- **Tests owed:** the defaults for a rule, and a build check that no second copy is written.
  The check names the derived totals.

### Model: a vault

**States:**

- Not created (start): the wallet has no vault on this network yet.
- Open: the vault is created, and is not locked.
- Locked: the vault's owner record carries a lock.
- Recovered (end): the account was clawed back, and is locked for good (VLT-630).

**Steps:**

| From | Step | Who | Guarded by | To |
| --- | --- | --- | --- | --- |
| Not created | Create | As section 3 states | VLT-200, VLT-034, PLT-060 | Open |
| Open | Lock | The owner or a signer | Section 5, VLT-184 | Locked |
| Locked | Unlock | As section 5 states | Section 5, VLT-184 | Open |
| Open | Claw back | The owner, a signer, or the recovery address by its claim | VLT-620, VLT-621, VLT-622, VLT-644 | Recovered |
| Locked | Claw back | The owner, a signer, or the recovery address by its claim | VLT-620, VLT-621, VLT-622, VLT-644 | Recovered |
| Recovered | Claw back | The owner, a signer, or the recovery address by its claim | VLT-620, VLT-621, VLT-622, VLT-630, VLT-644 | Recovered |

**Refusals out of state:**

| Step | Refused by |
| --- | --- |
| Create | A vault that exists is returned and not created again, VLT-200. An address that cannot have a vault, a flagged wallet, or a pause, VLT-202 |
| Lock | By anyone but the owner, a signer or a keeper the owner approved for locking only, VLT-420. Never for the platform's side, which is applied whole, then or when brought in line, VLT-184 |
| Unlock | By anyone but the owner, before its wait is over, after it lapsed, or cancelled by a signer, VLT-411, VLT-424. The platform's side is applied whole or the unlock is refused, VLT-184 |
| Claw back | By anyone VLT-620 does not name, with protection off or no recovery address in force, in a pause before the escape route opens, or for a flagged party, VLT-623. A claim's run, VLT-644 |

### Notes on the life of a vault

In every state after creation the vault keeps its records (VLT-103), receives payments for the
positions it backs (VLT-150), and pays what it owes the other side (VLT-092).
What a lock stops is stated in section 5, and what a recovery stops in VLT-630 and VLT-633.

## 2.2 The balance record

### VLT-110 · rule

**Who:** the vault.
**When:** it holds an asset.

For each asset, by its kind, its contract and its token id, the vault records the free
balance and each thing that holds a balance, by the one list in the domain's outline.
An asset that arrived outside the platform's steps is in none of those figures (VLT-162).

- **Tests owed:** the defaults for a rule, for each kind of asset.

### VLT-111 · rule

**Who:** the vault.
**When:** its free balance of an asset rises.

The free balance rises only in the ways of this statement and of VLT-115.
By an arrival, which the vault measures:
its own taking of a token from its owner's wallet under a permit (VLT-081);
its owner's own send of an NFT, or of a token booked inside the owner's own step (VLT-116);
the lender's part of the fee of a loan for one transaction (VLT-043);
a release from another genuine vault for a position its owner holds (VLT-154);
and from outside any position, a usage reward or a non-party's payment under PLT-003.

- **Tests owed:** the defaults for a rule, one path for each way, and a path for every other
  arrival showing the free balance unchanged.

### VLT-112 · rule

**Who:** the vault.
**When:** its free balance of an asset falls.

The free balance falls in these ways only:
the owner's withdrawal (section 1.4);
a commitment the owner made, which moves the amount under a lien or a reserved commitment;
a payment the owner authorized from it, then or by a standing commitment: a repayment,
a purchase, a fee (VLT-151) or a scheduled payment (VLT-542);
an amount moved into the held record when a token refuses its delivery (VLT-072);
a move into the Ready balance or into a queued payout (VLT-325, VLT-510);
and the clawback and the sweep of a recovered account (VLT-622, VLT-632).

- **Tests owed:** the defaults for a rule, one path for each way.

### VLT-113 · never

**Who:** the platform.
**When:** at any time.

No step of the platform leaves a vault's records counting more of an asset than the vault
holds: the free balance and everything that holds a balance, added together.
A token whose balance falls by itself is the one way the records can come to exceed the
holding. VLT-011 then bounds what may leave
(LON owed: what such a fall does to a lien).

- **Against:** VLT-T16.
- **Watch:** for every vault and asset, the sum of the recorded figures against the balance,
  a multi-unit NFT's balance read as VLT-354 states.
  An asset counted under two kinds is caught by PLT-110's watch, not by this one.
- **Tests owed:** the defaults for a never, for each kind of asset, and a token that shrinks.

### VLT-114 · rule

**Who:** any surface or step of the platform.
**When:** it shows a vault's balance, or decides anything by it.

The figure used is the smaller of the vault's record and what the vault holds.
An asset that is untracked is not shown as a balance and counts for nothing until adopted:
not for a fee discount, and not for any other decision.

- **Tests owed:** the defaults for a rule, with an untracked amount beside a recorded one.

### VLT-115 · rule

**Who:** the vault.
**When:** its free balance of an asset rises with nothing arriving.

The free balance also rises when the vault frees, for its own owner, an amount it holds:
the release to its owner of an amount held for a position its owner holds (VLT-037);
the release of a lien or a reserved commitment to its own side (VLT-128, VLT-035, VLT-140);
a queued payout that is cancelled, or an amount that comes back out of the Ready balance
(VLT-512, VLT-326);
and an adoption (VLT-170).
Nothing moves in any of these. A release to another vault's owner is VLT-154.
Each is refused unless the vault then holds that amount free of everything else (VLT-038).

- **Tests owed:** the defaults for a rule, one path for each way.

### VLT-116 · rule

**Who:** a vault's owner that is a contract and does not sign.
**When:** it sends a token to its own vault inside a step it starts and ends at the vault.

The owner may send a token to its own vault and have it booked with no permit.
The owner itself starts the step at the vault and ends it there, in one transaction.
Between that start and that end every other step on that vault is refused.
The vault counts what arrived between them, and adds exactly that to the free balance.
Anything that arrived before or after is untracked (VLT-162).
The owner is screened as the caller, as for any deposit.

- **Tests owed:** the defaults for a rule, with an arrival before the step, one after it, one
  inside it from a third party (booked, since only the owner's own code can bring it), and
  a payment for a position and a release from another vault attempted inside it (refused).

## 2.3 Liens

### VLT-120 · rule

**Who:** the vault.
**When:** it backs one side of a position.

A position lien is the vault's record of what it holds for one side of one position:
an open offer, a loan's collateral, or a rental's prepayment.
It names the position, the asset, its token id and the amount (for a basket, each of its assets
with its amount, VLT-164); this side's position token and, once there is one, the other side's;
and the budgets of VLT-019.
A collateral lien also records, from the terms its owner committed: the principal still owed,
its loan-to-value limit (for a basket, one for each asset, as opened or added), what VLT-016 needs,
and the earliest time the collateral may be taken for a missed due date.

- **Tests owed:** the defaults for a rule, for each kind of position lien.

### VLT-121 · never

**Who:** the platform.
**When:** at any time.

A lien never opens on the platform's word alone. It opens in two ways only:
under the authorization, in that transaction, of the one entitled to its side (VLT-181);
or as a draw on a commitment that still stands, authorized earlier by the one then entitled:
an open offer, an amount set aside to lend, a due-date plan or a refinance request.
A lien grows in the same two ways, by a draw on a loan reserve into that loan's own lien, and by
a move under a shared top-up (VLT-159).

- **Against:** VLT-T17.
- **Watch:** every lien recorded names an authorization or a standing commitment of its vault.
- **Tests owed:** the defaults for a never, on every step that opens a lien or adds to one,
  with a keeper's match of two posted offers among them.

### VLT-122 · rule

**Who:** the vault.
**When:** a lien is recorded.

The vault records a lien only with its own side's position token named, and only after
checking that the token is held by the one entitled to that side under the commitment:
the vault's owner, or whoever holds the offer's token the commitment was made under.
This holds for the borrower's side as for the lender's.
A token that was issued to anyone else opens no lien in the vault.

- **Tests owed:** the defaults for a rule, with a token issued to a third party on each side.

### VLT-123 · rule

**Who:** the vault that funds a loan's principal.
**When:** the loan opens.

It pays only within its offer's lien or the amount its owner set aside to lend.
It pays only when a genuine vault holds a collateral lien for the same position, authorized by
that vault's owner, on the terms its own commitment states.
It reads the borrower's side's token from that lien, never from the platform, and pays the
vault of that token's holder the principal less the opening fee the terms allow.
The fee leaves under its budget (VLT-019).
Where that holder has no vault the opening is refused (VLT-073). None is created for it.

- **Tests owed:** the defaults for a rule, and a path where the collateral lien is missing,
  is on other terms, or is in a vault that is not genuine.

### VLT-124 · rule

**Who:** the vault of a lender who set an amount aside to lend.
**When:** a loan is filled from it with no owner present.

The fill moves principal only within the amount set aside and the slot's exposure cap, in
the asset set aside, before the slot's end date, for a loan whose collateral is under a lien
in a genuine vault, in the slot's collateral asset, or for a basket slot in assets it names.
The collateral must cover the principal at the slot's own loan-to-value limit (for a basket,
each asset at the slot's limit for it, VLT-164), by the vault's own read of the price guard.
A pair slot never fills a basket. A fill never touches free balance outside the amount set aside.
It pays no one but the borrower's side and the payees of its budgets (VLT-019).

- **Tests owed:** the defaults for a rule, one path past each bound.

### VLT-125 · rule

**Who:** the vault that holds a loan's collateral.
**When:** the loan's opening payment is received.

A collateral lien is bound from the moment a receipt for the opening payment exists for the
same position, at the vault of whoever holds the lien's own side's token.
That holds whatever the platform's own record says.
The lien then records, as its other side, the token the paying vault's record names.
Until it is bound it binds nothing, and the one it answers to can release it (VLT-131).

- **Tests owed:** the defaults for a rule, and a path where the platform records a loan
  with no receipt.

### VLT-126 · never

**Who:** the platform.
**When:** at any time.

No one becomes the lender of a loan unless the principal was paid.
No borrower's collateral is bound unless the entitled borrower was paid, or the borrower's
earlier loan was paid off under the borrower's own commitment.
No one becomes the borrower of a loan that another party's collateral backs.

- **Against:** VLT-T18.
- **Watch:** every bound collateral lien has a receipt for its opening payment, for the same
  position, in the vault of its own side's holder at that time.
- **Tests owed:** the defaults for a never, one abuse case for each sentence.

### VLT-127 · rule

**Who:** the vault that holds a loan's collateral.
**When:** the principal still owed is read or changed.

The principal still owed is what was lent against the lien less what was repaid for the
borrower's side.
It falls only by the principal part of a repayment, read in the transaction that made the
repayment, and counted once.
No other payment lowers it: not an opening, and not the purchase of the lender's side.

- **Tests owed:** the defaults for a rule, with a receipt presented twice and a purchase
  presented as a repayment.

### VLT-128 · rule

**Who:** whoever holds a collateral lien's own side's token, or anyone running a shared top-up
that holder turned on (VLT-159).
**When:** the lien, or part of it, is released to its own side.

Outside a close-out in kind (VLT-143), a collateral lien is released in full to its own
side only when its own figure for the principal still owed is nil.
It is released in part only as far as what stays still covers the principal owed at the
lien's own loan-to-value limit, by the vault's own read of the price guard.
Collateral with no price, or whose price the guard does not vouch for, returns only in full.
What is released goes to this side's holder, by VLT-035 and VLT-038; under a shared top-up
it goes into the own lien of another loan that holder holds, in the same vault (VLT-159).
Every way a collateral lien ends is listed in VLT-142.

- **Tests owed:** the defaults for a rule, with a part release at the edge of the limit.

### VLT-129 · rule

**Who:** the vault.
**When:** a borrower holds several loans, or several loans opened in one step.

Each loan has its own collateral lien, with its own principal still owed, highest rate, date
and bound.
A group of loans opened together holds no lien of its own.
A reserve kept for such a group is a reserved commitment (VLT-141), and a draw from it tops
up one named loan's own lien.

- **Tests owed:** the defaults for a rule, with several loans opened in one step.

### VLT-130 · never

**Who:** any lender's side, and the platform.
**When:** a loan is closed out.

What a close-out takes comes from that loan's own lien and from nothing else.
One lender's close-out never reaches collateral that stands behind another loan.

- **Against:** VLT-T19.
- **Watch:** every payment to a lender's side is debited from the lien of that same position.
- **Tests owed:** the defaults for a never, with two loans of one borrower in one asset.

### VLT-131 · rule

**Who:** whoever holds a position's token after a plain transfer.
**When:** the token of either side changes hands outside the platform's steps.

Nothing changes in any vault.
A lien answers to its own side's holder at each moment: its steps need that holder's
authorization, and what it releases goes to that holder's vault.
What is paid for the other side is held for the position and released to its holder (VLT-033),
so no payment needs the holder's vault to exist first.

- **Tests owed:** the defaults for a rule, with each side transferred in each state of a lien.

### VLT-132 · never

**Who:** the platform, and anyone who governs it.
**When:** a step of the platform replaces a position's token with a new one.

A lien's other side is replaced only by a record the leaving side made:
"this token is replaced by that one", accepted only from the replaced token's holder or that
holder's genuine vault.
A lien, and an amount held for the replaced token, follow that record and nothing else.
The platform's own record of who holds a side never replaces it.

- **Against:** VLT-T20.
- **Watch:** every change of a lien's other side has a replacement record from the leaving side.
- **Tests owed:** the defaults for a never, with a token the platform issued to itself.

### VLT-133 · rule

**Who:** the vault of an incoming lender, and the vault of the leaving holder.
**When:** a lender's side is bought.

The purchase and the replacement happen in one call, or neither happens.
The incoming vault pays the leaving holder's vault a purchase that names the incoming side's
token, which it has checked as its own side's token (VLT-122).
In the same call the leaving vault checks its own condition (VLT-134), records the receipt and
declares the replacement to exactly that token.
The incoming vault checks the replacement record before its own call returns.

- **Tests owed:** the defaults for a rule, with each half made to fail.

### VLT-134 · never

**Who:** the platform.
**When:** a lender's side is bought.

A lender's vault never gives up a position for less than the principal still out unless its
owner signed for that sale.
With the owner's authorization for the sale, the least price is the one it names.
With no owner present, the leaving vault needs a standing consent to be taken out at face
value, and a purchase of at least the principal the collateral lien still records as owed.

- **Against:** VLT-T21.
- **Watch:** every purchase with no signature for it is at least the principal still owed.
- **Tests owed:** the defaults for a never.

### VLT-135 · rule

**Who:** the vault of an incoming lender.
**When:** it buys a lender's side.

It buys only a side it can see: a collateral lien for that position, in a genuine vault,
that is bound and names the leaving token as its other side.
With no owner present it pays no more than the principal that lien still records as owed,
and only when the collateral covers that principal at the slot's own loan-to-value limit,
by the vault's own read of the price guard.

- **Tests owed:** the defaults for a rule, with a lien that is unbound, and one that names
  another token.

### VLT-136 · never

**Who:** the platform.
**When:** a lender's side changes hands by any route.

A sale or a takeover of the lender's side never makes collateral releasable.
The borrower's lien follows the replacement record, and its principal still owed is the same
before and after.

- **Against:** VLT-T22.
- **Watch:** the principal still owed is unchanged across every replacement record.
- **Tests owed:** the defaults for a never.

### VLT-137 · rule

**Who:** a borrower whose commitment names an earlier loan of theirs.
**When:** a new loan pays that loan off: a refinance, or a continuation with another lender.

The paying vault pays the new principal for the earlier loan's lender's side, as the earlier
loan's collateral lien names it.
The payment is recorded once, as a repayment of the earlier loan and as the opening of the
new one. No other payment has two purposes.
The borrower's own vault pays any rest the earlier loan is owed.
Any part of the new principal beyond it goes to the borrower's side's holder.
Once the earlier loan's principal still owed is nil, its lien is carried whole to the new
loan and bound to the new lender's side, with the new principal as its principal still owed.

- **Tests owed:** the defaults for a rule, with the new principal below, at and above the
  earlier debt.

### VLT-138 · never

**Who:** the platform.
**When:** a new loan pays an earlier one off.

A paying vault never pays a loan off without holding the carried lien when its call returns.
A payoff never hands the collateral to another party:
the new loan's borrower's side's token must be held by whoever holds the earlier loan's.
A lien is never carried while the earlier loan's principal still owed is above nil.

- **Against:** VLT-T23.
- **Watch:** at every carried lien, one holder for both borrower's side tokens.
- **Tests owed:** the defaults for a never, one abuse case for each sentence.

### VLT-139 · rule

**Who:** the vault of the lender of an NFT rental.
**When:** the rental opens.

Nothing is paid at the opening.
The lender's vault itself records the renter's right on the token, for whoever holds the
borrower's side's token as the renter's prepayment lien names it.
The prepayment lien is bound on that record of the right, in place of a receipt.
It has no principal. Each day's rent leaves it as a repayment to the lender's side.
How it ends is stated in VLT-148.

- **Tests owed:** the defaults for a rule, for each standard of NFT.

### VLT-140 · rule

**Who:** whoever a commitment answers to.
**When:** a commitment is lowered or cancelled.

Each of these commitments answers to the owner of the vault that holds it: an amount set aside to
lend, a loan reserve, a due-date plan, standing instructions, and a lender's standing consent. One
made for a loan is drawn only while that owner holds that side's token of the loan. After a
replacement, the holding of the wallet whose own vault it is counts as the owner's (VLT-454).
Lowering or cancelling is that one's own step alone: an owner who sold a loan's token still takes
back its reserve. On a recovered account anyone may also release an amount set aside to lend
(VLT-631). It takes effect at once for what is not drawn, which is released to the vault's free
balance. What was drawn stays under its lien.

- **Tests owed:** the defaults for a rule, with a draw in the same block before and after,
  with a loan's token sold while its reserve and its plan stand (no draw, and the seller takes
  the reserve back), with a lender's token sold while a consent stands (no draw), and with a
  reserve for a loan whose token moved to the replaced wallet, after a second replacement (no
  draw, and the owner on record takes the reserve back).

### VLT-141 · rule

**Who:** the vault.
**When:** an amount is set aside to lend, or reserved for a loan.

A reserved commitment is an amount the vault holds back from the free balance with no lien
of its own: an amount set aside to lend, or a loan reserve.
It names the asset, the amount and what may draw on it.
It has no position token and no other side, and it is never bound.
It is drawn only as its commitment allows (VLT-121, VLT-124).
An amount set aside to lend grows without its owner only by a renewal its commitment allows,
from what its own loans returned, up to the most its owner named, before its end date.
What is not drawn is released by the one it answers to (VLT-140).

- **Tests owed:** the defaults for a rule, for each kind of reserved commitment, and a renewal
  from money its own loans did not return, past the most its owner named, and after its end date.

### VLT-142 · rule

**Who:** the vault that holds a loan's collateral.
**When:** a collateral lien ends.

A collateral lien ends in these ways only, with those an exit adds
(EXT owed: the ends an exit adds):
its principal still owed is nil, and what it holds is released to its own side (VLT-128);
it is carried whole to a new loan, where it continues (VLT-137);
a close-out has taken all it holds within VLT-017, and nothing is left to release;
or the loan is closed out in kind: the lender's side's slice is handed over or bought out
(VLT-143, VLT-144), and what is left leaves as VLT-143 states.
A custody move is not an end (VLT-045). A rental's prepayment lien ends as VLT-148 states.

- **Tests owed:** the defaults for a rule, one path for each way, and a path showing that no
  step outside these and an exit's ends a lien, a clawback included.

### VLT-143 · rule

**Who:** the vault that holds a loan's collateral.
**When:** a sale of the collateral has failed, and the loan is closed out in kind.

The collateral stays in the vault under its lien. When the sale fails the vault records the
split the platform asks for: the lender's side's slice, the treasury's share, and the rest.
It values the slice once, at that moment, within VLT-017, and not again at a hand-over. The
record keeps the price it read and the amount owed that the slice was valued against.
In kind, the slice leaves only to the lender's side's holder, or to the backstop in that
holder's place (VLT-144), and never more than the record states. In that call the treasury's
share leaves under the lien's budget for the treasury (VLT-019), and the rest is released to
the lien's own side's holder. (FEE owed: the share's size.) See also VLT-147, VLT-149 and VLT-178.

- **Tests owed:** the defaults for a rule, with the price risen and fallen after the split,
  and the treasury's share paid once and within its budget.

### VLT-144 · rule

**Who:** the backstop, and the two vaults of a loan that is closed out in kind.
**When:** the backstop buys out the lender's side.

The buyout is not a purchase: it replaces no position token, and the loan ends with it.
The backstop's vault pays the lender's side's holder's vault what that side is due, in cash.
In the same call the vault that holds the collateral hands the lender's side's slice to the
backstop's vault: the slice as recorded and no more, and only against proof of that payment.
The lender's side's vault accepts that payment from the backstop's vault and from no one else.
How much cash is due is the platform's figure. No vault sets a floor or a ceiling on it.
The slice can reach only the backstop's vault, at the address fixed in the vault code.
The rest is released in the same call (VLT-143).

- **Tests owed:** the defaults for a rule, with the cash due below, at and above the principal
  the lien records, with a caller that is not the backstop's vault, and with a due of nil:
  no payment is made, and the slice does not reach the backstop.

### VLT-145 · rule

**Who:** the vault that holds a loan's collateral.
**When:** the loan is renewed in place with the same lender.

A renewal in place pays no principal and opens no loan. It is a draw on the due-date plan of the
borrower's side's holder (VLT-140), and only when, in the same call, the lender's side's vault
confirms its own consent to renew. The interest owed and the renewal's fee leave that holder's
vault as a repayment and a fee (VLT-151): from the loan's payment reserve first, then from the free
balance (beyond the reserve, a protected account draws only from its Ready balance, VLT-333, and
nothing is drawn while the side is newly held, VLT-157, or the account is locked, VLT-422). The
lien stays and takes the renewal's terms in one step (date, highest rate, budgets), with no highest
rate above the plan's. What the loan could owe is carried over (VLT-016).

- **Tests owed:** the defaults for a rule, with a renewal at a higher rate followed by a
  close-out, a renewal above the plan's highest rate, one with no consent to renew, one whose
  plan was set by a former holder, and one the reserve and the free balance cannot pay for.

### VLT-146 · rule

**Who:** the vault that holds the collateral of a loan that ends by notice.
**When:** the lender's side gives notice.

Until notice is given the loan's due date is the end of its term. The lien's date is the due
date plus the loan's own grace.
A notice moves the due date earlier, by the notice period the lien's signed terms carry, and
never later. It is not withdrawn.
It is recorded on the lien by a call from the genuine vault of whoever holds the lender's
side's token at that moment, which the vault that holds the lien checks.
A continuation with another lender and a takeover clear it. A plain transfer does not.
The platform's own record of a notice is not one. (EXT owed: whether a sale clears it.)

- **Tests owed:** the defaults for a rule, with a notice the platform alone records, one from
  a former holder, and a takeover after a notice.

### VLT-147 · rule

**Who:** the vault that holds a split lien.
**When:** a retried sale or an internal match takes from it before the slice is handed over or
bought out.

A split lien still pays a retried sale or an internal match, in part or in full, within VLT-017.
A part taken scales the slice and the treasury's share by the share that remains of the
collateral the split was recorded over. The slice is then never above the vault's own ceiling:
the amount owed it was valued against, less what the lender's side has since received from this
lien as measured (VLT-143, VLT-150), at the split's own price. The two shares together never
exceed the most the loan can still owe (VLT-016) at that price, and the treasury's share gives
way first. No price is read.
The rest is what the lien then holds beyond those two (FCL owed: rounding, lender first).

- **Tests owed:** the defaults for a rule, with a retried sale, a match in part at a fallen
  price and in full, a match in part at an unchanged price where the ceiling is the lower
  figure, a part taken where the treasury's share gives way, a slice asked for above the
  ceiling, and a match in part after a top-up (the top-up is not scaled), each with every
  share checked after it, the slice at or below its ceiling, and the three summing to what the
  lien holds.

### VLT-148 · rule

**Who:** the vault that holds a rental's prepayment lien.
**When:** the rental ends.

A rental's prepayment lien ends in two ways only.
At a close in time: what is left is released to the borrower's side's holder, once the
lender's vault records that the renter's right has ended, and a receipt or a held record
(VLT-072) exists for the rent owed.
At a default: what is left of the rent leaves to the lender's side as a repayment, and the buffer
leaves to the treasury under the lien's budget for it (VLT-019). Nothing is released.
A late fee is taken from the buffer and never from the rent (RNT owed: its size and payee).

- **Tests owed:** the defaults for a rule, for each standard of NFT, with a close in time, a
  close inside the grace with a late fee, and a default.

### VLT-149 · rule

**Who:** the vault that holds a split lien.
**When:** collateral is added to it before the slice is handed over or bought out.

A cure returns a split lien to bound: collateral added under the borrower's side's
authorization, after which what the lien holds covers the principal owed at the lien's own
loan-to-value limit, by the vault's own price read.
With no price, or one the guard does not vouch for, there is no cure.
Collateral added short of a cure joins the rest (VLT-147): the slice stands, and no price is
read.

- **Tests owed:** the defaults for a rule, with a cure, a cure attempted with no price, a
  top-up short of a cure after a price rise and with no price (the slice unchanged, the step
  not refused), and a part repayment accepted again after a cure.

### VLT-155 · refusal

**Who:** anyone who pays for the borrower's side of a loan whose lien is split.
**When:** the payment would leave principal still owed above nil.

The payment is refused, and nothing is paid.
A split lien takes a repayment only of all the loan owes, which ends the split (VLT-127,
VLT-128). A part repayment is any payment for the borrower's side that leaves principal owed
above nil, by the principal part of its receipt (VLT-150): an interest payment made by hand,
a standing interest payment and a periodic settlement are each one.
A standing instruction's run is skipped with its reason, and does not fail
(LON owed: a standing instruction's skip).
A cure opens part repayments again (VLT-149).

- **Refused as:** the loan's close-out waits, with all the loan owes at that moment, and the
  collateral that would cure it where the guard vouches for a price.
- **Refused for:** anyone.
- **For the mistake:** VLT-M51, refuse.
- **Tests owed:** the defaults for a refusal, with each kind of part payment, the same in a
  pause, under an asset's pause and with a flagged lender's side, a standing instruction's
  run, a repayment to nil while split, and a part repayment accepted again after a cure.

### VLT-156 · rule

**Who:** the holder of a loan's borrower side.
**When:** the holder repays the loan, in full or in part, from their own vault.

The holder may pay a repayment from the free balance of their own vault in place of their wallet.
It is the same repayment as one paid from a wallet: the same checks, amounts, splits and records,
with the holder named as the payer.
Only the free balance pays (VLT-011). A protected account pays only from its Ready balance
(VLT-333). The vault pays only for a loan whose collateral lien it holds as the borrower's side,
to the lender's side that lien names, and never more than the most the loan can owe (VLT-016).
Anyone else pays from a wallet. It waits as VLT-157 states.

- **Tests owed:** the defaults for a rule, with a full and a part repayment, a payer who is not
  the holder, a loan whose collateral is in another vault, a free balance short of the amount while
  a reserve or the collateral would cover it, and a token refused on delivery.

### VLT-157 · refusal

**Who:** the holder of a loan's borrower side, or whoever runs that holder's standing instruction.
**When:** a step at the holder's own choice would pay the lender's side from the holder's vault,
by its free balance, by a sale of the loan's collateral or by rent from a rental's prepayment
before its day, or would sell that collateral for another asset (LON owed: the swap of a loan's
collateral), before the holder has held that side for the withdrawal delay in force at that moment
[PRM-108], counted from the later of the loan's opening and the holder's receipt of that side's
token.

Where the owner set the vault's own delay and it is in force, that one is used (VLT-094). Every such
step waits, by whatever route it is taken. Among them are a repayment from the vault (VLT-156), a
renewal's charge beyond the loan's reserve (VLT-145), and a sale of the collateral to repay, a
listing of NFT collateral included (LON owed: the borrower's sale of collateral to repay). The step
is refused, and nothing moves. A standing instruction's run is skipped with its reason (LON owed: a
standing instruction's skip). A repayment from a wallet, a draw on a reserve, a rental's return,
which pays only the rent then owed (VLT-148), and every step the platform takes to settle the loan
(a default, a liquidation, a periodic settlement, a day's rent, a claim) never wait.

- **Refused as:** the borrower's side is newly held, with the time the step opens.
- **Refused for:** borrower; stranger.
- **Tests owed:** the defaults for a refusal, with each step tried in the block the loan opens, a
  side received by sale and by hand-over, each step an instant before and after the time, the
  vault's own delay set longer and a looser one still waiting, a renewal paid wholly from its
  reserve, a listing of NFT collateral, a swap of the collateral, rent paid ahead and a rental's
  return, and a default, a liquidation and a periodic settlement inside the period.

### VLT-158 · rule

**Who:** the holder of a loan's borrower side.
**When:** the holder adds collateral from their own vault.

The holder may add collateral from the free balance of their own vault when that vault holds the
loan's collateral. The amount joins the loan's collateral lien and does not leave the vault.
Only the free balance adds (VLT-011). A protected account adds only from its Ready balance
(VLT-333). Where the collateral is held in another vault the step is refused, and nothing moves
between vaults. Collateral may still be added from a wallet.

- **Tests owed:** the defaults for a rule, with a top-up from the Ready balance, one asked while the
  collateral is in another vault, and one larger than the free balance.

### VLT-159 · rule

**Who:** the vault.
**When:** the owner has turned on a shared top-up for a group of their loans (VLT-129).

Under a shared top-up the vault's owner turned on for a group, part of one loan's collateral
moves into another loan's own lien only while the owner holds both borrower tokens, that loan
is below the owner's trigger and the group's reserve is short, and only down to the owner's
keep level, never past the limit of VLT-128. The source loan's lender is shown that the
shared top-up is on and how far its cover can fall.

- **Tests owed:** the defaults for a rule, with a move at the keep level and at the VLT-128 limit.

### VLT-164 · rule

**Who:** the vault that holds a loan's collateral.
**When:** the loan's collateral is a basket of two or three assets.

A basket's collateral lien names each asset with its own amount and loan-to-value limit.
An amount may rise or fall. No asset is dropped while the loan is open, and one is added only
as VLT-165 allows, up to three; a loan with one collateral asset becomes a basket that way.
What it covers is the sum, over its assets, of each one's value by the price guard times that
asset's own limit. It is never valued at one price for the whole.
A part release (VLT-128) of any asset is judged on that sum, and none is made while any of its
assets has no price or a price the guard does not vouch for.
A close-out in kind (VLT-143) records its split for each asset (FCL owed: the share of each).

- **Tests owed:** the defaults for a rule, with a part release at the edge of the sum, with each
  asset in turn unpriced and not vouched for, a fourth asset refused, and a single loan's second.

### VLT-165 · rule

**Who:** the borrower's side's holder, and the vault that holds the loan's collateral.
**When:** an asset the loan's collateral lien does not name is added to it.

Only that holder adds one, by its own call the vault verifies (VLT-181), from its free balance or
one exact pull, and only an asset the lender's side accepts for adding, at the limit it named.
That acceptance is never preset, may be withdrawn at any time, and lapses when the lender's side's
holder changes. The asset needs a price the guard vouches for and a calm pair (PRC-641) with the
lending asset. It comes under that loan's lien alone (VLT-130), so one balance may be split over
several loans, a part to each, and it never raises the most the loan can owe (VLT-016).
After an add, no part release is made until the pair is calm (PRC-641) on two hourly checkpoints
both written after it. The lender's side is shown the acceptance and each asset added.

- **Tests owed:** the defaults for a rule, with an asset the lender's side did not accept, an
  acceptance withdrawn and one lapsed by a sale, a pair not calm, a checkpoint after an add not
  calm and a release once two later ones are, a second add inside the wait, and one balance split
  over two loans.

### VLT-166 · rule

**Who:** the owner of a group of loans (VLT-129) whose collateral is in the owner's own vault.
**When:** the group's collateral reserve is funded from that vault.

The owner may fund the group's collateral reserve from the free balance of their own vault, in the
group's collateral asset. The amount joins the reserve and does not leave the vault. The record
names the vault, the group, the asset and the amount.
Only the free balance funds it (VLT-011); a protected account funds it only from its Ready
balance (VLT-333). A loan's payment reserve is funded only from a wallet: a draw on it pays the
lender's side and never waits (VLT-157), so a vault's balance never reaches a lender that way.

- **Tests owed:** the defaults for a rule, with a funding from the Ready balance, one larger than
  the free balance, one asked while the collateral is in another vault, and a payment reserve
  funded from a vault.

### VLT-167 · rule

**Who:** anyone, under a refill rule in force for a group of loans (VLT-168).
**When:** the group's collateral reserve is below the rule's trigger (DPL owed: the switch that
offers refills, and its state at launch).

Anyone may then fund that reserve from the owner's vault, as VLT-166 allows, under the rule as it
stands when the refill runs. The amount is the least of the gap to the rule's target, the free
balance above the floor the owner keeps, the rule's most per refill, and what is left of the
owner's most for that asset in the refill window [PRM-131], counted over all the owner's groups.
A group is refilled at most once in the refill spacing [PRM-132], and not within it after an
unlock. While the account is locked none is made (VLT-422). The caller names nothing and is paid
nothing. No shared top-up (VLT-159) moves while a refill that would move an amount is due. The
record names the vault, the group, the rule, the asset, the amount and the caller.

- **Tests owed:** the defaults for a rule, with each limit the least alone, two groups sharing
  one owner's most for an asset, a refill an instant before and after the spacing, one asked
  just after an unlock, one while locked, a shared top-up asked while a refill is due and while
  the limits leave nothing to move, and a protected account's Ready balance.

### VLT-168 · rule

**Who:** the owner of a group of loans whose collateral is in their own vault (VLT-166).
**When:** the owner signs a refill rule for that group, or the rule ends.

The rule names the network, the platform, the vault, its owner, the group, the asset, the trigger,
the target, the floor the owner keeps, the most per refill, the most in the refill window
[PRM-131] and an end date, and is used under one nonce. The owner may withdraw it at any time.
It ends at its end date, when a loan of the group changes holder, when the owner wallet on record
or a signer changes, at a clawback (VLT-620) and at an escape withdrawal (VLT-091).
A lock does not end it (VLT-425): no refill runs while the account is locked (VLT-167).
Every rule in force can be read, with the time it was signed.

- **Tests owed:** the defaults for a rule, with a rule used on another network, platform, vault
  or group, a nonce used twice, a withdrawal, each way the rule ends, and a lock and an unlock
  that leave it in force.

### VLT-169 · rule

**Who:** the holder of a borrower position, or the holder's manager.
**When:** their own steps open loans for that holder in one transaction, by any route.

Those loans may join one group (VLT-129) in that same transaction: the group their own steps
opened in it for the holder, or else a fresh group.
They never join a group opened before that transaction, and the group copies no settings,
reserve or funds from another.
A loan or a group that anyone else's step opens for the holder in that transaction stays out.
If any of the holder's own loans cannot join, none joins and the step is refused, with its reason.

- **Tests owed:** the defaults for a rule, with an accept and an instant fill in one transaction,
  and another party's fill of the holder's offer in the same transaction, which stays out.

### VLT-177 · refusal

**Who:** the owner of a group of loans.
**When:** a refill rule (VLT-168) is recorded.

The rule is refused if its trigger is not below its target, if any of its limits is zero, if its
end date has passed, or if the group is not the signer's.

- **Refused as:** the rule's reason, naming the group.
- **Refused for:** owner.
- **Tests owed:** the defaults for a refusal, one test for each reason.

### VLT-178 · rule

**Who:** the vault that holds a basket's collateral (VLT-164).
**When:** the basket's loan is closed out in kind (VLT-143).

The split is final: no retried sale, internal match, cure or repayment takes from it or changes it.
In the call that records it, the treasury's share of each asset leaves under the lien's budget
for the treasury (VLT-019), and the rest of each asset is released to the lien's own side's holder.
Only the lender's side's slice stays under the lien, and a rest owed to a flagged holder (PLT-062).
Each leaves only at a claim by the holder of the side it is owed to, never past the record:
the slice as VLT-143 states, and a held rest once its release screens that holder (PLT-062).
An asset whose token refuses a move stays recorded under the lien for the side it is owed to.

- **Tests owed:** the defaults for a rule, with the treasury refusing one asset, the slice handed
  over after a price change at the split's figures, one asset refused at the hand-over, and a
  flagged borrower's rest held, refused while the flag stands and claimed once it clears.

### VLT-179 · rule

**Who:** the platform.
**When:** a basket offer or slot names assets, one fills, or an asset is added (VLT-165).

An asset may be named only while its effective tier (PRC-522) is at or above the lowest tier
allowed in a basket (PRM-133). One below it is refused by name, and the step names nothing.
The setting is asked at each of those steps, so a narrowing refuses a later fill of an offer or
a slot posted before it. It never changes an open loan or an asset already in one, and a leg
whose tier falls after opening stays.
Governance widens it to a thinner tier after the delay of the setting; governance or the pauser
narrows it at once. Each change is on record with the setting before and after and who made it.

- **Tests owed:** the defaults for a rule, with each step one tier below the setting, a fill and an
  add after a narrowing, and an open loan unchanged by it.

### Model: a lien

**States:**

- None (start): no lien is recorded for the position in this vault.
- Recorded: the lien is recorded and not bound. An offer's lien stays here.
- Bound: the lien is bound to its other side, by a receipt or by the record of a rental right.
- Split: a sale failed, and the vault recorded the split for a close-out in kind.
- Released (end): the lien has ended, in one of the ways VLT-142 and VLT-148 list.

**Steps:**

| From | Step | Who | Guarded by | To |
| --- | --- | --- | --- | --- |
| None | Record | The authorization of the one entitled, or a draw on a standing commitment | VLT-121, VLT-122, VLT-179 | Recorded |
| Recorded | Draw an offer's lien into a loan | A match, a fill or an accept | VLT-121, VLT-123 | Recorded |
| Recorded | Bind | The receipt of the opening payment, or the lender vault's record of a rental right | VLT-125, VLT-126, VLT-139 | Bound |
| Recorded | Release | The one it answers to | VLT-125, VLT-131 | Released |
| Recorded | Move custody to the new holder's vault | The platform, for the new holder | VLT-045 | Recorded |
| Bound | Move custody to the new holder's vault | The platform, for the new holder | VLT-045 | Bound |
| Bound | Add to it | The borrower's side's authorization, a draw on a loan reserve, a move under a shared top-up, or a draw on a standing commitment | VLT-121, VLT-159, VLT-165, VLT-179 | Bound |
| Bound | Pay the other side | A repayment, or a close-out | VLT-015, VLT-017, VLT-127, VLT-130 | Bound |
| Bound | Pay the other side, leaving nothing | A close-out | VLT-015, VLT-017, VLT-127, VLT-130, VLT-142 | Released |
| Bound | Replace the other side | The leaving side's record | VLT-132, VLT-133, VLT-134, VLT-135, VLT-136 | Bound |
| Bound | Take fresh terms in place | Both sides' standing commitments | VLT-145 | Bound |
| Bound | Take a date from a notice | The vault of the lender's side's holder | VLT-146 | Bound |
| Bound | Release in part | Its own side's holder, or a shared top-up that holder turned on | VLT-128, VLT-159 | Bound |
| Bound | Carry to a new loan | The borrower's commitment | VLT-137, VLT-138 | Bound |
| Bound | Split for a close-out in kind | A failed sale | VLT-143 | Split |
| Split | Add to the rest | Collateral added short of a cure | VLT-149 | Split |
| Split | Cure | The borrower's side's added collateral | VLT-149 | Bound |
| Split | Pay the other side | A retried sale, or an internal match | VLT-017, VLT-147 | Split |
| Split | Pay the other side, leaving nothing | A retried sale, or an internal match | VLT-017, VLT-142, VLT-147 | Released |
| Split | Repay the last of the debt | A repayment | VLT-127, VLT-128 | Released |
| Split | Pay the treasury's share and release the rest | The step that records a basket's split | VLT-178 | Split |
| Split | Hand over the slice, or the backstop's buyout | The lender's side's holder, or the backstop | VLT-143, VLT-144 | Released |
| Split | Hand over the slice, leaving a held rest | The lender's side's holder | VLT-143, VLT-178 | Split |
| Split | Release a held rest | The borrower's side's holder's claim | VLT-178, PLT-062 | Split |
| Split | Release a held rest, leaving nothing | The borrower's side's holder's claim | VLT-178, PLT-062 | Released |
| Bound | Release in full | Its own side's holder, or the step that pays the last of the debt | VLT-128, VLT-072 | Released |
| Bound | End a rental | A close in time, or a default | VLT-148 | Released |

**Refusals out of state:**

| Step | Refused by |
| --- | --- |
| Record | On the platform's word alone, VLT-121. With a position token issued to anyone else, VLT-122. On a basket, an asset below the lowest tier allowed, VLT-179 |
| Draw an offer's lien into a loan | Beyond the offer's lien, or with no collateral lien for the same position, VLT-123 |
| Bind | A second binding, or one with no receipt for the opening payment, VLT-125, VLT-126 |
| Release | By anyone but the one the lien answers to, VLT-131 |
| Move custody to the new holder's vault | To any vault but that of the side's present holder, VLT-045 |
| Add to it | With none of the borrower's side's authorization, a draw on a loan reserve, a move under a shared top-up and a draw on a standing commitment, VLT-121. An asset the lien does not already name, unless VLT-165 allows it, or a fourth, VLT-164, VLT-165. On a basket, an asset below the lowest tier allowed, VLT-179 |
| Pay the other side | From a lien that is not bound or split, VLT-125. Beyond the lien, VLT-015. From another loan's lien, VLT-130. By a repayment that leaves principal owed, while the lien is split, VLT-155. A slice above its ceiling, VLT-147. From a basket's split lien, VLT-178 |
| Pay the other side, leaving nothing | As for any payment for the other side, and beyond the most the loan can owe, VLT-017 |
| Replace the other side | Without the leaving side's own record, VLT-132 |
| Take fresh terms in place | Without the lender's side's consent in the same call, or above the plan's highest rate, VLT-145 |
| Take a date from a notice | From anyone but the genuine vault of the lender's side's holder, or to a later date, VLT-146 |
| Release in part | Beyond what still covers the principal owed, or with no price the guard vouches for, VLT-128. Under a shared top-up: while the owner does not hold both borrower tokens, while the receiving loan is not below the owner's trigger, while the group's reserve is not short, or below the keep level, VLT-159. On a basket, while any of its assets has no price or a price the guard does not vouch for, VLT-164. After an asset is added, until its pair is calm on two hourly checkpoints both written after the add, VLT-165 |
| Carry to a new loan | While the earlier loan's principal still owed is above nil, or to another holder, VLT-138 |
| Split for a close-out in kind | With no failed sale, VLT-143 |
| Pay the treasury's share and release the rest | On a lien that is not a basket's, or outside the call that records the split, VLT-178 |
| Add to the rest | On a lien that is not split, VLT-149. On a basket, VLT-178 |
| Cure | With no price the guard vouches for, or short of cover, VLT-149. On a basket, VLT-178 |
| Repay the last of the debt | A release while principal is still owed, VLT-128. On a basket, VLT-178 |
| Hand over the slice, or the backstop's buyout | With no split, above the recorded slice, or a buyout without proof of its payment, VLT-143, VLT-144. On a basket, while a held rest stays under the lien, VLT-178 |
| Hand over the slice, leaving a held rest | On a lien that is not a basket's, or with no held rest, VLT-178. As for any hand-over of the slice, VLT-143 |
| Release a held rest | On a lien that is not a basket's, with nothing else left under the lien, above the recorded rest, or to anyone but that side's holder, VLT-178. A flagged holder, PLT-062 |
| Release a held rest, leaving nothing | On a lien that is not a basket's, while a slice is still under the lien, above the recorded rest, or to anyone but that side's holder, VLT-178. A flagged holder, PLT-062 |
| Release in full | While principal is owed, outside a close-out in kind, VLT-128 |
| End a rental | At a close in time, before the renter's right has ended and the rent owed has a receipt or a held record, VLT-148 |

**Dimensions:**

| Dimension | Values | Named by |
| --- | --- | --- |
| The kind of lien | An open offer's, a loan's collateral, a rental's prepayment | VLT-120 |
| Who is present | The one entitled, in that transaction; or a standing commitment with no owner present | VLT-121 |
| The collateral's price | Vouched for by the guard; not vouched for; none | VLT-128, VLT-149 |

### Notes on the life of a lien

An offer's lien is never bound: it is recorded, drawn on and released.
A draw of an offer's lien into a loan lowers it by what was drawn.
A reserved commitment is not a lien and has no states of its own beyond that (VLT-141).
What a split lien may still do is VLT-147 and VLT-155. It returns to bound only by a cure
(VLT-149).
Collateral added short of a cure leaves the slice unchanged.
A payment from a split lien scales the slice and the treasury's share by the share of the
collateral that remains, and the slice is never above its ceiling (VLT-147).
The platform may ask for a smaller slice than that ceiling, and never a larger one.
A split lien takes no repayment that leaves principal owed (VLT-155).
At a hand-over or a buyout the treasury's share is paid in the same call (for a basket, when
the split is recorded, VLT-178).
A basket's split lien ends when the last of what stays under it has left (VLT-178).
A custody move ends no lien: the lien continues in the other vault, in the same state (VLT-045).
A lien carried to a new loan is bound for the new loan.
Which steps replace each side is stated in the exits domain
(EXT owed: the steps that replace a side).
At a rental's default nothing is left to release.
Inside an owner's own send every other step on the vault is refused (VLT-116).

## 2.4 Receipts

### VLT-150 · rule

**Who:** a vault that is paid by another vault.
**When:** the payment arrives.

The paying vault names the position, the purpose and how much of the payment is principal.
The receiving vault checks that the caller is a genuine vault, or for a buyout the backstop's
fixed address (VLT-144, VLT-210), and measures what arrived.
It records a receipt under a number: the asset and the amount that arrived, the paying
vault, the position, the purpose and the principal part.
The principal part can never exceed what arrived.
A receipt is counted once.

- **Tests owed:** the defaults for a rule, with a caller that is not a genuine vault, the
  backstop's vault under each purpose, and a principal part above what arrived.

### VLT-151 · rule

**Who:** the paying vault.
**When:** it names the purpose of a payment.

The purpose is set by the paying vault from the record its payment draws on. The platform
cannot choose it, and the receiving vault records it as given. There are four:
an opening, drawn on an offer's lien or on an amount set aside to lend;
a repayment, paid for the borrower's side from that side's own lien, reserve, free balance
or collateral proceeds, or from another payer's own funds under that payer's authorization;
a purchase, paid by an incoming lender for the lender's side;
a buyout, paid by the backstop's vault for the lender's side (VLT-144).
Only a repayment lowers the principal still owed (VLT-127).

- **Tests owed:** the defaults for a rule, and a payment from each source under each purpose.

### VLT-152 · never

**Who:** the platform.
**When:** a vault is asked to accept that a payment was made.

A receipt in the receiving vault, or a record of an amount held in the paying vault
(VLT-072), is the only proof of payment a vault accepts.
The platform's own record that a payment was made is never proof.

- **Against:** VLT-T24.
- **Watch:** every fall in a principal still owed has a receipt or a held record for it.
- **Tests owed:** the defaults for a never.

### VLT-153 · rule

**Who:** the holder of the position a receipt is for.
**When:** a payment has been received for the position.

What arrived is held for the position until it is released to whoever holds its token:
in the same call where PLT-001 pays a party to the transaction at once, and on the holder's
own collection otherwise.
A receipt is counted when it is made. A side that changes hands later changes nothing in what
a lien has already counted.

- **Tests owed:** the defaults for a rule, with the side sold between payment and collection.

### VLT-154 · rule

**Who:** a vault that receives a release from another vault.
**When:** an amount held or freed for a position its owner holds is released to it.

A release to a holder is not a payment for the other side.
It has none of the four purposes, makes no receipt, and lowers no principal.
The releasing vault names the position and says that it is a release: a collection of an
amount held (VLT-037), what a cancel frees (VLT-035), or collateral
released to a holder who does not own that vault (VLT-128, VLT-143).
The receiving vault checks that the caller is a genuine vault, measures what arrived, and
adds exactly that to the free balance.

- **Tests owed:** the defaults for a rule, one path for each kind of release, and a release
  presented as a repayment.

## 2.5 What arrives uninvited

### VLT-160 · refusal

**Who:** any sender.
**When:** the network's own coin is sent to a vault.

The coin is refused, and stays with the sender. A vault never holds the network's own coin.

- **Refused as:** a vault does not accept the network's coin.
- **Refused for:** anyone.
- **For the mistake:** VLT-M13, refuse.
- **Tests owed:** the defaults for a refusal.

### VLT-161 · refusal

**Who:** any sender other than the vault's owner, a genuine vault or the vault's own listing-locker.
**When:** an NFT is sent to a vault by a send that asks the vault to accept it.

The NFT is refused, and stays with the sender.
Every send of a multi-unit NFT asks, so every such send from anyone else is refused.
The owner's own send is accepted (VLT-111).
So is a delivery inside a step of the platform: from a genuine vault, the return of a listed
lot from the vault's own listing-locker, up to the lot left, or the return of a rental.

- **Refused as:** the vault accepts an NFT only from its owner or inside a step.
- **Refused for:** anyone but owner, genuine-vault, listing-locker; other listing-locker.
- **For the mistake:** VLT-M12, refuse.
- **Tests owed:** the defaults for a refusal, for each standard and each kind of sender, and
  a lot coming back from a listing-locker that is torn down, and a return that carries more
  than the lot left.

### VLT-162 · rule

**Who:** anyone who sends an asset straight to a vault.
**When:** a token arrives by a plain transfer, an NFT by a send that does not ask, a token is
issued to the vault's address, a token's balance grows by itself, or an asset comes from the
vault's own listing-locker other than the lot left.

What arrived is untracked: the vault's balance of the asset less everything it records.
It is in no figure of VLT-110, and no step moves it, counts it or shows it as a balance.
An asset that reached the address before the vault was created is untracked from creation.
It stays untracked until the vault's owner adopts it (VLT-170).
The one exception is a token its owner sends inside the owner's own step (VLT-116).

- **For the mistake:** VLT-M02 and VLT-M10, undo through adoption.
- **Tests owed:** the defaults for a rule, one path for each way of arriving.

### VLT-163 · rule

**Who:** anyone who sends an asset to a vault that is not theirs.
**When:** the asset arrives untracked.

Only that vault's owner can adopt it. No step returns it to the sender.

- **For the mistake:** VLT-M11, warn only. The vault cannot tell a gift from a mistake.
- **Tests owed:** the defaults for a rule.

## 2.6 Adoption and disowning

### VLT-170 · rule

**Who:** a vault's owner.
**When:** the vault holds an untracked amount of an asset.

The owner may adopt it. The owner names the address it came from and signs an acknowledgement
bound to the exact warning shown, to a number used once, and to a deadline.
The named source is screened. If it is clean the amount is added to the free balance.
Nothing moves. From then on it is free balance like any other: the owner may commit it, or
withdraw it with the account's own delay where protection is on.

- **Tests owed:** the defaults for a rule, for each kind of asset.

### VLT-171 · refusal

**Who:** a vault's owner.
**When:** an adoption asks for more than the untracked amount, comes after its deadline,
reuses a number, or names an NFT of a standard the asset does not answer as.

The adoption is refused, and nothing changes.

- **Refused as:** more than the untracked amount, with both figures; past its deadline;
  already used; or the wrong kind of asset (PLT-110), never as "nothing untracked".
- **Refused for:** owner.
- **For the mistake:** VLT-M38, refuse.
- **Tests owed:** the defaults for a refusal, one path for each reason.

### VLT-172 · refusal

**Who:** a vault's owner.
**When:** an adoption is asked while the network's sanctions screen is unset or cannot be read.

The adoption is refused, and nothing changes. This is a step that states its own outcome for
that condition (PLT-065).

- **Refused as:** the screen cannot be read.
- **Refused for:** owner.
- **For the mistake:** VLT-M40, refuse.
- **Tests owed:** the defaults for a refusal, with the screen unset, failing and reverting.

### VLT-173 · rule

**Who:** a vault's owner.
**When:** the source named in an adoption is flagged.

Nothing is credited. The source is recorded against the vault, and PLT-060 to PLT-065 apply
to the vault's owner as to a flagged wallet until that source is no longer flagged.
The ban stops none of the steps that pay the account's recovery address (VLT-624): each pays only
an address fixed in advance and screened itself, and the asset the adoption named stays untracked.
The ban is on the vault: it holds for the owner wallet in force, the first or a replacement.
It then lifts by itself, with no step from anyone.
The text the owner signs says so.

- **For the mistake:** VLT-M39, warn only, signed. The platform cannot tell a mistaken
  declaration from a true one.
- **Tests owed:** the defaults for a rule, a path where the source is later cleared, and a
  clawback, a sweep and an escape to the recovery address with the vault banned.

### VLT-174 · rule

**Who:** a vault's owner.
**When:** the untracked amount is a token's own growth of a balance the vault already records.

The owner adopts it as any other untracked amount, naming the token's own address as the
source. That address is screened like any other.
Until it is adopted the growth is not the owner's balance: it is untracked (VLT-162).

- **For the mistake:** VLT-M41, undo through adoption.
- **Tests owed:** the defaults for a rule, with a token whose balance grows.

### VLT-175 · rule

**Who:** the owner wallet in force for a vault, the first or a replacement.
**When:** it adopts or disowns.

Adoption and disowning belong to the owner wallet the vault's own record names at that
moment. A replacement owner wallet may adopt as the first one could.

- **Tests owed:** the defaults for a rule, with a replaced owner wallet.

### VLT-176 · rule

**Who:** a vault's owner.
**When:** the owner disowns an untracked asset.

Disowning is a public mark that the asset is not the owner's property.
It moves nothing, credits nothing and binds nothing: the owner may still adopt the asset later.
It asks for no source, no signature of acknowledgement and no screen, and stays open when
adoption is refused.

- **Tests owed:** the defaults for a rule, and an adoption after a disowning.

### Model: an untracked asset

**States:**

- Not in the vault (start): the asset has not arrived outside a step.
- Untracked: the asset is at the vault's address and in none of the vault's figures.
- Adopted (end): the owner adopted it, and it is free balance.

**Steps:**

| From | Step | Who | Guarded by | To |
| --- | --- | --- | --- | --- |
| Not in the vault | Arrive outside a step | Anyone | VLT-160, VLT-161, VLT-162 | Untracked |
| Untracked | Adopt, source clean | The owner | VLT-170, VLT-171, VLT-172, VLT-174, VLT-175 | Adopted |
| Untracked | Disown | The owner | VLT-176 | Untracked |

**Refusals out of state:**

| Step | Refused by |
| --- | --- |
| Arrive outside a step | The network's own coin, VLT-160. An NFT by a send that asks, from anyone but the owner or a step, VLT-161 |
| Adopt, source clean | More than the untracked amount, late, reused, or the wrong kind, VLT-171. The screen unset or unreadable, VLT-172. By anyone but the owner wallet in force, VLT-175. The vault banned, VLT-173 |
| Disown | By anyone but the owner wallet in force, VLT-175 |

### Notes on the life of an untracked asset

Disowning is a mark, not a state.
An adoption that names a flagged source credits nothing: the asset stays untracked, and the
vault is banned (VLT-173). That ban is the vault's, not one asset's, so it has a model of its
own, the next one. This model follows one asset in a vault that is not banned.
An asset that leaves a vault and later returns outside a step is untracked again.

### Model: a vault's adoption ban

**States:**

- Not banned (start): no adoption has named a flagged source.
- Banned: an adoption named a source that is still flagged (VLT-173).
- Lifted (end): the source is no longer flagged, and the vault is as if never banned.

**Steps:**

| From | Step | Who | Guarded by | To |
| --- | --- | --- | --- | --- |
| Not banned | Adopt an asset, source clean | The owner | VLT-170, VLT-174 | Not banned |
| Not banned | Adopt an asset, source flagged | The owner | VLT-173 | Banned |
| Not banned | Disown an asset | The owner | VLT-176 | Not banned |
| Banned | Disown an asset | The owner | VLT-176 | Banned |
| Banned | The source stops being flagged | No one: the ban lifts by itself | VLT-173 | Lifted |
| Lifted | Adopt an asset, source clean | The owner | VLT-170, VLT-174 | Lifted |
| Lifted | Adopt an asset, source flagged | The owner | VLT-173 | Banned |
| Lifted | Disown an asset | The owner | VLT-176 | Lifted |

**Refusals out of state:**

| Step | Refused by |
| --- | --- |
| Adopt an asset, source clean | The vault banned, VLT-173. Otherwise as in the model of an untracked asset |
| Adopt an asset, source flagged | The vault banned, VLT-173. As for a clean source, VLT-171, VLT-172, VLT-175 |
| Disown an asset | By anyone but the owner wallet in force, VLT-175 |
| The source stops being flagged | Nothing refuses it: no one takes it, VLT-173 |

### Notes on a vault's adoption ban

The ban covers every asset of the vault: those untracked now, those that arrive later, and
those already adopted, which stay free balance like any other. While it holds, PLT-060 to
PLT-065 apply to the owner on every step, adoption included. Disown stays open (VLT-176).
The ban lifts with no step from anyone once the source is no longer flagged. A later adoption
that names a flagged source bans the vault again.

## 2.7 The owner record and signed authority

### VLT-180 · rule

**Who:** a vault's owner, and its signers.
**When:** at any time.

Each vault alone records its owner wallet, its signers, its delay, its lock, its payout
destinations and a pending replacement of its owner.
The platform reads that record and cannot write it.
A vault's address follows from its first owner, so a look-alike contract with a forged owner
record is not a genuine vault and is never paid as one.

- **Tests owed:** the defaults for a rule, and a build check that no platform step writes it.

### VLT-181 · rule

**Who:** a vault's owner, a signer where the rule for a change names one, or a position's
holder (VLT-185).
**When:** an authorization is given.

An authorization takes one of these forms and no other:
the right key's own call to the vault;
that key's signature, from an ordinary wallet or a contract wallet, under PLT-112;
a permit the owner signed for the vault to take a token from the wallet (VLT-081);
or, for an NFT, the owner's own send of it to the vault with the commitment named.
A signature for one action is never accepted for another: a request, an approval, a
cancellation and a removal do not stand in for each other or for a later round.

- **Tests owed:** the defaults for a rule, with each form used for each other's action.

### VLT-182 · rule

**Who:** a vault's owner.
**When:** the owner sends an NFT to the vault with a commitment named.

The vault holds that commitment as authorized only when the asset's own contract reports the
owner as both the sender and the one who made the send, and only for the token and amount
that arrived.
The step that follows uses it once. It lapses at the commitment's own deadline, or when the
owner takes the token back.
A send with nothing named adds the token to the free balance.
A send by anyone else authorizes nothing, whatever it names.

- **Tests owed:** the defaults for a rule, with a send by an approved third party.

### VLT-183 · rule

**Who:** the key that gave a signature.
**When:** the signature has not been used.

That key may void it. A voided signature is never accepted.
Voiding stays possible while the platform is paused.

- **For the mistake:** VLT-M32, undo.
- **Tests owed:** the defaults for a rule, with the void and the use in one block, each first.

### VLT-184 · rule

**Who:** a vault's owner, or its signers.
**When:** a change to the owner record has an effect on the platform's side:
switching protection on or off, raising the delay, a lock, an unlock, replacing the owner.

The platform's side of the change is applied in the same transaction, or the change is
refused. A change never reports success with half of it applied.
A lock alone is never refused for the platform's side: the vault applies it on its own record
at once (VLT-710). Where the platform's side fails, the lock reports that side as waiting, and
that side is applied whole when it is brought in line.
Each lock cancels the work waiting at that lock. A later unlock does not bring it back, and
an old lock applied late cancels nothing requested after that unlock.
Anyone may ask the platform to bring its side in line with a vault's record.

- **Tests owed:** the defaults for a rule, with the platform's side made to fail for each
  change, a lock among them, then brought in line, and with too little gas.

### VLT-185 · rule

**Who:** the holder of a position's token who does not own the vault that holds its lien.
**When:** the holder authorizes a step of that lien.

The right key is the holder's, read from the position's token at that moment and never from
the owner record of the vault that holds the lien. Once the holder's wallet was replaced, the
key is the owner that the holder's own vault records, read from that vault itself (VLT-455).
The holder authorizes by its own call, by its signature under PLT-112, or through its own
genuine vault acting under one of those.
The authorization reaches that position's lien and what is held for the position, and
nothing else in the vault.
The vault's owner, once no longer the holder, can authorize nothing for that lien.

- **Tests owed:** the defaults for a rule, with the vault's owner, the first holder and a
  later holder each attempting each step of the lien.

## Outcome under each condition of the platform (section 2)

A cell names the statement that decides it. "Open" means the condition does not refuse the step.

| Step | Paused | Asset paused | Caller flagged | Screen cannot be read | Terms not current | No price, or a price not vouched for | Sequencer was down |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Recording a lien for a new commitment | PLT-040 | PLT-050 | PLT-060 | PLT-065 | PLT-070 | Stated with the step | Stated with the step |
| Lowering or cancelling a commitment | PLT-040 | Open (PLT-051) | PLT-060 where value is released | PLT-065 | Open (PLT-071) | Needs no price | Open |
| A fill from an amount set aside to lend | PLT-040 | PLT-050 | PLT-060, either side | PLT-065 | PLT-072 | Either case: no fill (VLT-124) | Stated in the loan domain |
| Releasing collateral in part | PLT-040 | Stated with the step | PLT-060 | PLT-065 | Open (PLT-071) | Either case: only in full (VLT-128) | Stated with the step |
| Funding a group's collateral reserve from the vault, by its owner or under a refill rule (VLT-166, VLT-167) | PLT-040 | Open (PLT-051) | PLT-060 | Open (PLT-065): no new money enters the vault | Open (PLT-071) | Needs no price | Open |
| A plain transfer of a position's token | Stated in the position domain | Open | PLT-060 | PLT-065 | Open (PLT-071) | Needs no price | Open |
| An adoption | PLT-040 | Open (PLT-051) | PLT-060 | VLT-172 | Open (PLT-071) | Needs no price | Open |
| A disowning | PLT-040 | Open | Open (VLT-176) | Open (VLT-176) | Open (PLT-071) | Needs no price | Open |
| A change to the owner record | Stated in section 5 | Open | Stated in section 5 | Stated in section 5 | Open (PLT-071) | Needs no price | Open |
| Voiding a signature | Open (VLT-183) | Open | Open | Open | Open (PLT-071) | Needs no price | Open |
| A renewal in place, and a notice | Stated in the loan domain | Stated in the loan domain | Stated in the loan domain | Stated in the loan domain | PLT-072 | VLT-145 needs no price | Stated in the loan domain |
| A close-out in kind, and the backstop's buyout | PLT-040 | Stated in the close-out domain | PLT-061 to PLT-063 | PLT-065 | Open (PLT-071) | The slice is valued once (VLT-143) | Stated in the close-out domain |

The purchase of a lender's side has its row in section 1's table, and is not repeated here.

## Section 3: creation and code

The platform's rules (PLT) and sections 1 and 2 apply throughout and are cited by id.
This section states what a vault itself holds to. Who governs, and with what delay, is owed by
the authority rules and is cited in the owed form.

## 3.1 Creating a vault

### VLT-200 · rule

**Who:** anyone.
**When:** a wallet has no vault on a network.

Anyone may create the vault of any wallet, by the step whose only purpose is that. Creating it gives
the creator no right over it, and moves nothing. A wallet has no vault until one is created for it,
and it is created once. A wallet's own vault is the one its address gives (VLT-201), and asking
again returns that vault. A vault it owns by a replacement is a second one, which it manages
(VLT-452). Wherever a statement speaks of a wallet's, a holder's or a caller's vault, it means its
own vault. No other step creates a vault for anyone but its own caller: a payment never creates one
for the party it pays (VLT-034), and a payer's first payment creates only the payer's own. Only the
wallet created for is screened: a flagged creator may create a clean wallet's vault.

- **For the mistake:** VLT-M03, bound. The harm is the network fee the creator paid.
- **Tests owed:** the defaults for a rule, with a creator who is not the wallet, and with a
  flagged creator.

### VLT-201 · rule

**Who:** anyone.
**When:** a vault's address is read.

A vault's address follows from its first owner wallet and from the platform on that network.
It can be worked out before the vault exists, and it never changes.
Replacing the owner wallet changes who controls the vault, and not which vault it is:
the positions it backs and the payments owed to it stay with it.

- **Tests owed:** the defaults for a rule, with an address read before creation and after a
  replacement.

### VLT-202 · refusal

**Who:** anyone.
**When:** creation is asked for an address that cannot have a vault, for a flagged wallet, or
while the platform is paused.

No vault is created for the zero address, for a vault, or for one of the platform's own
addresses, except the backstop's own vault as a lender (VLT-212).
No vault is created for a flagged wallet (PLT-060).
In a pause creation is refused (PLT-040), except a payer's own vault created inside a
repayment or a collateral top-up that PLT-041 keeps open.
Creation stays open while the sanctions screen cannot be read: it opens no position and
takes no commitment (PLT-065).

- **Refused as:** the address cannot have a vault; the wallet is flagged, naming it; or the
  platform is paused.
- **Refused for:** first owner; stranger; flagged first owner.
- **Tests owed:** the defaults for a refusal, one path for each reason, a borrower's first
  repayment in a pause, and the backstop's own vault created and used as a lender's.

## 3.2 A genuine vault

### VLT-210 · rule

**Who:** a vault.
**When:** it has to know whether another contract is a vault of the platform.

Every vault is the same shell, made by the platform's one creation step, and it runs the code
the version registry gives it (VLT-220).
A vault tells a genuine vault by two things together: it is that shell, and it sits at the
address that its own recorded first owner derives (VLT-201).
The shell alone is not enough: anyone can deploy a copy of it with any owner record.
A vault does not ask the platform, and nothing the platform can change inside a transaction
changes the answer.

- **Tests owed:** the defaults for a rule, with a copy of the shell made outside the creation
  step, carrying a forged owner record, and a contract that copies a vault's records.

### VLT-211 · rule

**Who:** anyone.
**When:** a vault is genuine.

Anyone can have a genuine vault, an attacker included.
Being genuine gives a vault no right over any other vault.
What it can be paid is bounded by the lien it is paid from (VLT-015) and by the position it
is paid for (VLT-033).

- **Tests owed:** the defaults for a rule, with a genuine vault that holds no position.

### VLT-212 · rule

**Who:** a vault.
**When:** it deals with the backstop, the treasury or the reserve.

The backstop's vault and the treasury's vault are built to a vault's rules and are not
genuine vaults. A vault knows them and the reserve only by the addresses fixed in its own
code (VLT-240).
From the backstop's fixed address a vault accepts only the buyout of VLT-144. To it a vault
hands only that buyout's slice, and that slice is what a lien's budget for the backstop pays.
As a lender the backstop acts through an ordinary vault that it owns: a genuine vault.
To the treasury's vault and to the reserve a vault pays only under a lien's budget
(VLT-019) or a fee authorization (VLT-151). (FEE owed: the treasury vault's own rules.)

- **Tests owed:** the defaults for a rule, with each fixed address attempting each payment a
  genuine vault may make, the backstop lending and collecting through its ordinary vault, a
  fee paid from free balance, and a rental's buffer paid at a default (VLT-148).

## 3.3 Which code a vault runs

### VLT-220 · rule

**Who:** a vault.
**When:** it runs.

A vault runs the version its owner pinned, as long as that version is not revoked.
Otherwise it runs the current version.
Both are read from one version registry, which no part of the platform can change.
At the registry the platform can do four things only: pass on an owner's signed pin change,
raise a vault's pin delay as far as the longest protected pin delay [PRM-006], void what is
waiting for a vault (VLT-233), and apply the change that retires a price guard (VLT-229).
The registry reads one thing of the platform's: which price guard is the platform's
(PRC-300).

- **Tests owed:** the defaults for a rule, with a pinned vault and an unpinned one across a
  change of the current version, and the platform attempting each other change.

### VLT-221 · rule

**Who:** any caller.
**When:** a step needs a vault.

No step ever waits on a vault's version.
There is no version a vault must reach first and no upgrade a vault's owner must send:
a change of the current version reaches every vault that is not pinned at once.

- **Tests owed:** the defaults for a rule, with a close-out on a vault created under an
  earlier version.

### VLT-222 · authority

**Who:** governance.
**When:** a version of the vault code is registered, made current or revoked.

Only governance may register a version, propose making one current, or propose revoking one.
A proposal to revoke the current version names its successor (VLT-228).
One change waits at a time: a second proposal is refused while one waits.
Once a change has waited (VLT-223), anyone may apply it.
The one exception is the change that retires a price guard, which only the step that replaces
the guard applies (VLT-229).
Governance or the pauser may cancel a change that is waiting.
The pauser may never propose one or hurry one.

- **Held by:** governance, with the pauser's cancel.
- **Changed by:** governance, by its own rules (AUT owed: who governs the version registry).
- **Tests owed:** the defaults for an authority, with a second proposal while one waits, and
  a revoke of the current version proposed with no successor.

### VLT-223 · rule

**Who:** governance.
**When:** a version is to be made current, or revoked.

Each waits at least the vault code wait [PRM-002] between its proposal and its execution.
The registry enforces the wait itself, whatever delay governance otherwise runs under.
The wait is fixed, and always longer than the longest delay a protected account may choose
for its payouts [PRM-005]: outside a pause, a payout queued when a change is proposed is
released before the change lands.
Raising that longest delay needs a new registry with a longer wait. A vault is tied to its
registry for good (VLT-201), so for a vault that exists it is never raised.
Proposing, applying and cancelling a change stay open while the platform is paused.

- **Tests owed:** the defaults for a rule, with an execution one second early, and a change
  proposed and applied through a pause.

### VLT-224 · rule

**Who:** the pauser.
**When:** the platform is paused, and only then.

The pauser may revoke a version at once, in a pause of either kind.
When it revokes the current version it names the version that becomes current in the same
call: one registered at least the vault code wait [PRM-002] earlier, not revoked, and naming
the platform's price guard and no other (VLT-228).
So vaults then run only code that was visible for the full wait.
A change that is waiting and names a version the pauser revokes ends with that revoke. So
does one waiting to make current the version the pauser names as successor.
The pauser cannot register code, and cannot make current any code governance did not register.

- **Tests owed:** the defaults for a rule, with a revoke outside a pause, one that names no
  successor for the current version, one onto code registered too recently, one onto a
  version that names another price guard, a waiting change ended by a revoke of the version
  it names, and a waiting change to make current the version the pauser names.

### VLT-225 · never

**Who:** governance, the pauser, a vault's owner, and anyone else.
**When:** at any time.

No vault ever runs code that was not visible in the version registry for the full vault code
wait [PRM-002] first.
That holds by the ordinary route, by the pauser's route and by an owner's pin alike (VLT-231).
The one exception is the first version a fresh deployment starts with, which is current
before any vault exists (DPL owed: the first version and its launch check).

- **Against:** VLT-T02.
- **Watch:** every version a vault runs was registered at least the wait before it first ran.
- **Tests owed:** the defaults for a never, by each route.

### VLT-226 · rule

**Who:** governance.
**When:** a version is registered.

A version that does not report itself as vault code cannot be registered.
Every version keeps every record of the versions before it, unchanged and readable:
a new version may add to a vault's records and never moves or drops one.
A revoked version is never restored.
No more than the most live versions [PRM-008] are registered and not revoked at once.
A further one is refused, so the change that retires a price guard walks a bounded number
(VLT-229).

- **Tests owed:** the defaults for a rule, with code that is not a vault, a version that
  moves a record, and one registered above the most live versions.

### VLT-227 · rule

**Who:** governance.
**When:** a rule of the platform is to change while earlier versions stay registered.

Every version that is not revoked serves every step the platform's rules allow on the
positions a vault backs: a repayment, a collection, a close-out and every other.
A pinned vault keeps its version's bounds and fixed figures (VLT-230). So a version that
could not serve a step under the new rule is revoked no later than the rule changes: before
it, or in the transaction that changes it (VLT-229).
An owner's pin is never a way to refuse the other side (VLT-005).
(AUT owed: a change to the platform is tested against every registered version first.)

- **Tests owed:** the defaults for a rule, with every step of every lifecycle path run on a
  vault pinned to each registered version.

### VLT-228 · never

**Who:** governance, the pauser, a vault's owner, and anyone else.
**When:** at any time.

No vault ever runs a version that names another price guard than the platform's.
A version names one price guard and no earlier one (VLT-240).
The registry holds this on each of the four routes by which a vault comes to run a version.
It refuses such a version as an owner's pin (VLT-231), as the successor a revoke names, by
governance (VLT-222) or by the pauser (VLT-224), and as the version an ordinary change makes
current (VLT-222).
It refuses when the change is asked for and again when it is applied.
Only the change that retires a price guard makes such a version current (VLT-229).

- **Against:** VLT-T30.
- **Watch:** the price guard every version a vault runs names is the platform's.
- **Tests owed:** the defaults for a never, by each of the four routes, at the ask and at the
  apply, before and after a replacement of the price guard.

### VLT-229 · rule

**Who:** governance, and the step that replaces the platform's price guard.
**When:** the platform's price guard is replaced.

One change of the vault code retires a price guard. It names the replacement it belongs to,
and is refused with none pending. It makes a named version current and, in the same call,
revokes every version that is not revoked and names another price guard than the named
version's. Nothing is revoked before. Governance proposes it, and it waits like any change
(VLT-223). Only the step that replaces the platform's price guard applies it, in that step's
own transaction, as proposed. It lapses or is cancelled with its replacement.
Cancelled alone (VLT-222), or ended by the pauser's revoke (VLT-224), it leaves the
replacement pending, and the step is refused until a new change has waited.

- **Tests owed:** the defaults for a rule, with the change proposed with no replacement
  pending, applied by anyone but the step, the step run after the replacement lapsed, the
  step run after the change alone was cancelled or was ended by the pauser's revoke, and a
  version naming the old guard still live after the step.

### Model: a version of the vault code

**States:**

- Not registered (start): the registry does not know the version.
- Registered: the version is registered, is not current, and no change of it waits.
- Registered, to be made current: a proposal to make it current waits.
- Registered, to be revoked: a proposal to revoke it waits.
- Current: new vaults and vaults with no pin run the version.
- Current, to be revoked: a proposal to revoke it, naming its successor, waits.
- Revoked (end): no vault runs the version, and it is never restored.

**Steps:**

| From | Step | Who | Guarded by | To |
| --- | --- | --- | --- | --- |
| Not registered | Register | Governance | VLT-222, VLT-226 | Registered |
| Not registered | Start as the first version of a fresh deployment | The deployment | VLT-225 | Current |
| Registered | Propose making it current | Governance | VLT-222 | Registered, to be made current |
| Registered, to be made current | Apply, after the wait | Anyone | VLT-223, VLT-225, VLT-228 | Current |
| Current | Another version is made current | Governance's proposal, applied by anyone after the wait | VLT-223 | Registered |
| Registered | Propose a revoke | Governance | VLT-222 | Registered, to be revoked |
| Registered | Propose the change that retires a price guard, naming this version | Governance | VLT-222, VLT-229 | Registered, to be made current |
| Registered, to be made current | Apply the change that retires a price guard | The step that replaces the price guard | VLT-229 | Current |
| Current | Revoked by the change that retires a price guard | The step that replaces the price guard | VLT-229 | Revoked |
| Registered | Revoked by the change that retires a price guard | The step that replaces the price guard | VLT-229 | Revoked |
| Current | Propose a revoke, naming its successor | Governance | VLT-222, VLT-228 | Current, to be revoked |
| Registered, to be revoked | Apply the revoke, after the wait | Anyone | VLT-223 | Revoked |
| Current, to be revoked | Apply the revoke, after the wait | Anyone | VLT-223 | Revoked |
| Registered | Revoke at once, in a pause | The pauser | VLT-224, VLT-225 | Revoked |
| Current | Revoke at once, in a pause, naming its successor | The pauser | VLT-224, VLT-225 | Revoked |
| Registered, to be made current | Revoke at once, in a pause | The pauser | VLT-224 | Revoked |
| Registered, to be revoked | Revoke at once, in a pause | The pauser | VLT-224 | Revoked |
| Current, to be revoked | Revoke at once, in a pause, naming its successor | The pauser | VLT-224, VLT-225 | Revoked |
| Current, to be revoked | The successor its waiting revoke names is revoked at once | The pauser | VLT-224, VLT-225 | Current |
| Registered | Become current as the successor a revoke names | Governance's revoke after the wait, or the pauser's in a pause | VLT-223, VLT-224, VLT-225, VLT-228 | Current |
| Registered, to be made current | Become current as the successor a revoke names | The pauser's revoke, in a pause | VLT-224, VLT-225, VLT-228 | Current |
| Registered, to be made current | Cancel | Governance or the pauser | VLT-222 | Registered |
| Registered, to be revoked | Cancel | Governance or the pauser | VLT-222 | Registered |
| Current, to be revoked | Cancel | Governance or the pauser | VLT-222 | Current |

**Refusals out of state:**

| Step | Refused by |
| --- | --- |
| Register | A version that does not report itself as vault code, a revoked version restored, and one above the most live versions, VLT-226. By anyone but governance, VLT-222 |
| Start as the first version of a fresh deployment | Once any vault exists, VLT-225 |
| Propose making it current | A version that was never registered, or a second proposal while one waits, VLT-222. A version that names another price guard than the platform's, VLT-228 |
| Apply, after the wait | Before the wait has passed, VLT-223. A version that names another price guard than the platform's when it is applied, VLT-228 |
| Another version is made current | As the apply that makes the other one current, VLT-223 |
| Propose a revoke | A second proposal while one waits, or by anyone but governance, VLT-222 |
| Propose a revoke, naming its successor | As for any revoke, VLT-222. With no successor, or one that was never registered or is revoked, VLT-220, VLT-226. With one that names another price guard than the platform's, VLT-228 |
| Apply the revoke, after the wait | Before the wait has passed, VLT-223 |
| Revoke at once, in a pause | Outside a pause, or by anyone but the pauser, VLT-224 |
| Revoke at once, in a pause, naming its successor | Outside a pause, VLT-224. With no successor, or one that is revoked or was registered too recently, VLT-224, VLT-225. With one that names another price guard than the platform's, VLT-228 |
| Become current as the successor a revoke names | A successor that is revoked, or was registered less than the wait before, VLT-224, VLT-225. One that names another price guard than the platform's when the revoke is applied, VLT-228 |
| The successor its waiting revoke names is revoked at once | Outside a pause, or by anyone but the pauser, VLT-224 |
| Cancel | With no change waiting, or by anyone but governance or the pauser, VLT-222 |
| Propose the change that retires a price guard, naming this version | By anyone but governance, or while a change waits, VLT-222. With no replacement of the price guard pending, VLT-229 |
| Apply the change that retires a price guard | By anyone but the step that replaces the price guard, before the wait has passed, after the replacement lapsed or was cancelled, or after the change itself was cancelled, VLT-222, VLT-223, VLT-229 |
| Revoked by the change that retires a price guard | A version that names the same price guard as the version made current is not revoked, VLT-229 |

### Notes on the life of a version of the vault code

One change waits at a time in the registry (VLT-222).
A revoke of the current version names its successor in the same proposal or the same call.
On governance's route the successor's season is measured when the revoke is applied, not
when it is proposed (VLT-225), so a successor may be registered on the day of the proposal.

The pauser may revoke at once a version whose own change is waiting, from each of the three
waiting states, and the waiting change ends in the same call (VLT-224 says "a version",
with no exception).
From "Current, to be revoked" the pauser names a successor, which need not be the one the
proposal named.
When the pauser revokes the version that a waiting revoke names as its successor, that
change can never be applied, so it ends too and the current version is "Current" again.

VLT-222 states that governance's revoke of the current version names a successor, and
VLT-224 that a waiting change naming the revoked version ends with the revoke.
Where a change to make a version current is waiting and the pauser names that same version
as successor, the version is current at once and the waiting change ends (VLT-224).
The change that retires a price guard ends the same ways, and VLT-229 states what follows.

A version naming another price guard than the platform's is refused when a change is asked
for and again when it is applied (VLT-228), on every route: an ordinary change, a successor
named by governance's revoke or by the pauser's, and a pin.
The change that retires a price guard belongs to one replacement. Governance or the pauser
may cancel it alone: the replacement then stays pending, and its step is refused until a
new change has been proposed and has waited (VLT-229).

Two consequences of the retiring change are worth stating.
A new guard must answer the read a vault already makes, since the version made current
differs in the guard's address alone (VLT-245). A guard that needs other vault code is
adopted only after that code has shipped by the ordinary route, in a version that names
the present guard.
After the step the pauser has a successor to name (VLT-224) only if a second version naming
the new guard was registered and seasoned beforehand. The check that precedes the proposal
of a replacement reports whether one exists. It is stated there and not required.

## 3.4 The pin

### VLT-230 · rule

**Who:** a vault's owner.
**When:** the owner pins the vault to a version.

A pin promises this: the vault runs that version until its owner changes the pin, or until
governance revokes the version.
A revoke moves a pinned vault to the current version without its owner's consent.
The owner may re-pin and may remove the pin.

- **For the mistake:** VLT-M37, undo.
- **Tests owed:** the defaults for a rule, with a pin across a change of the current version
  and across a revoke.

### VLT-231 · refusal

**Who:** a vault's owner.
**When:** a pin names a version that is not registered, one that is revoked, one that was
registered less than the vault code wait [PRM-002] ago, or one that names another price
guard than the platform's (VLT-228).

The pin is refused, and nothing changes.
A pin that waits is refused the same way when it is applied.

- **Refused as:** the version is not live; or the version is too new, with the time from
  which it can be pinned; or the version names a price guard that is not the platform's.
- **Refused for:** owner.
- **Tests owed:** the defaults for a refusal, one path for each reason, with a pin asked to
  the version a waiting replacement names.

### VLT-232 · rule

**Who:** the owner wallet in force for a vault, the first or a replacement.
**When:** a pin is set, changed or removed, or the pin delay is changed.

Each pin change needs that owner's own authorization (VLT-181) and takes effect after the
vault's pin delay. With no pin delay it takes effect at once. After a delay anyone applies it.
With protection on, the pin delay is raised, to no more than the longest protected pin delay
[PRM-006], so that a pin asked for as soon as a code change is proposed still lands first.
Only the owner's own authorization may raise it further. Raising it takes effect at once.
Lowering it waits the delay in force.
A pin change is a safety setting: it stays open while the platform is paused.

- **Tests owed:** the defaults for a rule, with a pin asked on the day a change is proposed,
  and a pin change in a pause.

### VLT-233 · rule

**Who:** a vault's owner, its signers, and the platform.
**When:** a pin change, or a lowering of the pin delay, is waiting.

One pin change waits at a time for a vault.
The owner or a signer may cancel what is waiting.
With protection on, no pin change is accepted while the account is locked.
Everything waiting for a vault is voided when protection is switched on or off, at a lock,
and when the owner wallet is replaced: nothing asked under one posture matures under the next.
A waiting pin whose version is revoked meanwhile lapses, and the pin stays as it was.
When the version a vault is pinned to is revoked, a waiting change of the pin goes on as a
first pin, and a waiting removal ends.

- **Tests owed:** the defaults for a rule, one path for each way a waiting change ends.

### VLT-234 · rule

**Who:** a vault's owner.
**When:** the platform's price guard is replaced.

Every pin ends at the step that replaces the price guard, whether or not the unit changes:
every version naming the retired guard is revoked in that step (VLT-229, VLT-230).
A pin that is waiting lapses at the step as well.
A vault's owner is told from the proposal on: the date, that the pin ends then, and that a
version naming the new guard may be pinned from the step on (PLT-121).

- **Tests owed:** the defaults for a rule, with a pinned vault across the step, a pin and a
  change of pin waiting at the step, and a pin to the new version asked before and after it.

### Model: a pin

**States:**

- Not pinned (start): the vault has never been pinned. It runs the current version.
- Waiting to pin: a pin waits the pin delay, with none in force. The vault runs the current version.
- Pinned: the vault runs the version its pin names.
- Waiting to change the pin: a pin to another version waits. The vault runs the version pinned.
- Waiting to unpin: a removal waits. The vault runs the version pinned.
- Unpinned (end): no pin is in force after one was asked for. The vault runs the current version.

**Steps:**

| From | Step | Who | Guarded by | To |
| --- | --- | --- | --- | --- |
| Not pinned | Ask for a pin, with a pin delay | The owner | VLT-231, VLT-232 | Waiting to pin |
| Unpinned | Ask for a pin, with a pin delay | The owner | VLT-231, VLT-232 | Waiting to pin |
| Pinned | Ask for a pin, with a pin delay | The owner | VLT-231, VLT-232 | Waiting to change the pin |
| Not pinned | Ask for a pin, with no pin delay | The owner | VLT-231, VLT-232 | Pinned |
| Unpinned | Ask for a pin, with no pin delay | The owner | VLT-231, VLT-232 | Pinned |
| Pinned | Ask for a pin, with no pin delay | The owner | VLT-231, VLT-232 | Pinned |
| Waiting to pin | Apply, after the pin delay | Anyone | VLT-232 | Pinned |
| Waiting to change the pin | Apply, after the pin delay | Anyone | VLT-232 | Pinned |
| Waiting to unpin | Apply, after the pin delay | Anyone | VLT-232 | Unpinned |
| Waiting to pin | Cancel | The owner or a signer | VLT-233 | Unpinned |
| Waiting to change the pin | Cancel | The owner or a signer | VLT-233 | Pinned |
| Waiting to unpin | Cancel | The owner or a signer | VLT-233 | Pinned |
| Waiting to pin | Void: protection switched on or off, a lock, a replacement of the owner wallet | The platform, with the owner's change | VLT-233 | Unpinned |
| Waiting to change the pin | Void: protection switched on or off, a lock, a replacement of the owner wallet | The platform, with the owner's change | VLT-233 | Pinned |
| Waiting to unpin | Void: protection switched on or off, a lock, a replacement of the owner wallet | The platform, with the owner's change | VLT-233 | Pinned |
| Waiting to pin | The version asked for is revoked | Governance, the pauser in a pause, or the step that replaces the price guard | VLT-233, VLT-234 | Unpinned |
| Waiting to change the pin | The version asked for is revoked | Governance, or the pauser in a pause | VLT-233 | Pinned |
| Pinned | Ask to remove, with a pin delay | The owner | VLT-232 | Waiting to unpin |
| Pinned | Ask to remove, with no pin delay | The owner | VLT-232 | Unpinned |
| Pinned | The pinned version is revoked | Governance, the pauser in a pause, or the step that replaces the price guard | VLT-230, VLT-234 | Unpinned |
| Waiting to change the pin | The pinned version is revoked | Governance, or the pauser in a pause | VLT-230, VLT-233 | Waiting to pin |
| Waiting to unpin | The pinned version is revoked | Governance, the pauser in a pause, or the step that replaces the price guard | VLT-230, VLT-234 | Unpinned |
| Waiting to change the pin | The pinned version and the version asked for are revoked in one call | The step that replaces the price guard | VLT-230, VLT-233, VLT-234 | Unpinned |

**Refusals out of state:**

| Step | Refused by |
| --- | --- |
| Ask for a pin, with a pin delay | A version that is not live, is too new, or names another price guard than the platform's, VLT-231. While a pin change waits, or while a protected account is locked, VLT-233 |
| Ask for a pin, with no pin delay | A version that is not live, is too new, or names another price guard than the platform's, VLT-231. While a pin change waits, or while a protected account is locked, VLT-233 |
| Apply, after the pin delay | Before the pin delay has passed, VLT-232 |
| Cancel | With nothing waiting, or by anyone but the owner or a signer, VLT-233 |
| Void: protection switched on or off, a lock, a replacement of the owner wallet | With nothing waiting it changes nothing, VLT-233 |
| The version asked for is revoked | A revoke is refused as the version registry states, VLT-222, VLT-224 |
| Ask to remove, with a pin delay | With no pin in force, while a pin change waits, or while a protected account is locked, VLT-232, VLT-233 |
| Ask to remove, with no pin delay | With no pin in force, while a pin change waits, or while a protected account is locked, VLT-232, VLT-233 |
| The pinned version is revoked | A revoke is refused as the version registry states, VLT-222, VLT-224 |
| The pinned version and the version asked for are revoked in one call | By any call but the change that retires a price guard, which alone revokes more than one version, VLT-229 |

**Dimensions:**

| Dimension | Values | Named by |
| --- | --- | --- |
| The pin delay | None; a delay the owner chose; a delay raised for protection, as far as PRM-006 | VLT-232 |
| Protection | On, and not locked; on, and locked; off | VLT-232, VLT-233 |

### Notes on the life of a pin

When the version a vault is pinned to is revoked while a change of the pin waits, the
change goes on at its original time as a first pin, and the vault runs the current version
until then (VLT-230).
The owner's authorization named the version asked for, not the one left, and a revoke
changes none of the things that void what waits (VLT-233).
A removal that waits ends with the revoke, since no pin is left to remove.
A lowering of the pin delay that waits is untouched: the delay belongs to the vault.
VLT-233 states both.

At the step that replaces the price guard a pin that is waiting names a version of the
retired guard too, since no other could be asked for (VLT-231). So it lapses in the same
call, and a vault waiting to change its pin ends "Unpinned" (VLT-234).
An ordinary revoke takes one version in a call, and reaches the same end by two rows.

A revoke does not visit every vault, so a waiting pin to the revoked version lapses without a
step of its own. It is lapsed from the revoke on: it is refused if it is applied (VLT-231), a
new pin may be asked as if nothing waited, and a read of what waits shows it lapsed. The vault
never runs the revoked version (VLT-233). The row "The version asked for is revoked" states
that end, whenever it is found.

The pin delay is a figure beside the states, and changes none of them.
Raising it takes effect at once, by the owner, or by the platform as far as PRM-006 with
protection on. A lowering waits the delay in force (VLT-232).
A lowering that waits is voided as a waiting pin is, and the delay then stays unchanged (VLT-233).
A cancel, a void and a lapse leave the pin as it was before the ask.

## 3.5 The addresses fixed in the code

### VLT-240 · rule

**Who:** a vault.
**When:** it pays or approves one of the platform's own endpoints.

The treasury, the reserve, the backstop, the marketplace with its listing conduit, the order
protocol and the price guard are fixed in the vault code.
A vault reads them from no registry and from no setting of the platform.
Changing one means a new version of the vault code, with its wait (VLT-223).

- **Tests owed:** the defaults for a rule, with a platform setting that names another address:
  the vault refuses it.

### VLT-241 · rule

**Who:** a vault.
**When:** an open loan's listing still uses an earlier conduit.

Beside the conduit that new listings use, a version may list a small number of earlier ones
[PRM-007] that open listings still use.
A vault accepts any that its code lists and refuses every other.
A version whose earlier list repeats an entry, repeats the current one, skips a place or
leaves a conduit without its key cannot be built.
A version lists no earlier price guard: it names one (VLT-228).

- **Tests owed:** the defaults for a rule, with a listing on an earlier conduit across a
  change of version.

### VLT-242 · rule

**Who:** whoever pays a fee.
**When:** a fee is paid to the treasury.

The treasury is named in one place only: the vault code.
The platform keeps no second copy and no setting that changes it, and the treasury it reports
is the one the current version names.
A fee drawn from a vault goes to the treasury that vault's own version names.
So a pinned vault pays its version's treasury until its owner removes the pin or the version
is revoked.

- **Tests owed:** the defaults for a rule, with a pinned vault across a change of treasury.

### VLT-243 · refusal

**Who:** whoever pays a fee.
**When:** the vault code in force names no treasury.

The fee is refused. It is never sent to an empty address.

- **Refused as:** no treasury is named.
- **Refused for:** anyone.
- **Tests owed:** the defaults for a refusal.

### VLT-244 · rule

**Who:** governance.
**When:** a version of the vault code is kept registered.

A version registered at least the vault code wait earlier, and not revoked, could become the
code vaults run at once in a pause (VLT-224). So the addresses it fixes could take effect
at once.
A version whose addresses are no longer accepted, or whose code is found unsafe, is revoked
and not left registered.
The pauser's revoke falls back only to a version that is not revoked.
(DPL owed: a launch is refused until the endpoints fixed in the vault code and those the
platform is configured with agree.)

- **Tests owed:** the defaults for a rule, a launch check on every registered version, and a
  pauser's revoke with an older version revoked before it.

### VLT-245 · rule

**Who:** governance.
**When:** a version is proposed as the one a change that retires a price guard makes current.

That version differs from the version it replaces in the price guard's address alone.
No owner can decline it, since every pin ends at the step (VLT-234), so it carries no other
change of the vault code.
The chain cannot hold this. A named check does: the two versions are compared with their
fixed addresses masked, before the proposal, and its report is published with the proposal.

- **Tests owed:** the defaults for a rule, with a version that differs in one more thing
  refused by the check.

### VLT-246 · never

**Who:** a vault.
**When:** it checks an outcome for a loan whose lien holds the collateral as priced.

A vault never treats that collateral as having no price, whatever price version the platform
names. A lien holds the collateral as the loan stands: as priced in a priced loan, and only
there (PRC-018, PRC-533). The collateral of an unpriced loan is held as unpriced, also where
the asset by itself has a price, and its hand-over is that loan's own route.
Its bound holds against the most lenient version the guard still answers (PRC-254). Where such
a version has no source for the asset, the vault's read is a refusal, and never the route for
an asset with no price (PRC-255).

- **Against:** PRC-T20.
- **Watch:** no vault let an outflow go on the route for an asset with no price for
  collateral its lien holds as priced, outside the record of the last resort.
- **Tests owed:** the defaults for a never, with each version still answered named for a lien
  whose asset gained its source at a later one, and the default of an unpriced loan whose
  collateral by itself has a price.

## Outcome under each condition of the platform (section 3)

A cell names the statement that decides it. "Open" means the condition does not refuse the step.

| Step | Paused | Asset paused | Caller flagged | Screen cannot be read | Terms not current |
| --- | --- | --- | --- | --- | --- |
| Creating a vault | PLT-040. Open inside a step PLT-041 keeps open (VLT-202) | Open | PLT-060, for the wallet it is created for. Open for a flagged creator (VLT-200) | Open (VLT-202) | Open (PLT-071) |
| Setting, changing or removing a pin, and changing the pin delay | Open (VLT-232) | Open | Stated in section 5 | Stated in section 5 | Open (PLT-071) |
| Making a version current, or revoking one | Open (VLT-223). The pauser's route opens (VLT-224) | Open | Not a party's step | Not a party's step | Not a party's step |

No step of this section sets a price, and none is moved by a sequencer outage. VLT-246 states
what a vault's own read of a price never does.

## Section 4: deposits, the Ready balance and listing-lockers

The platform's rules (PLT) and sections 1 to 3 apply throughout and are cited by id.
Protection itself belongs to section 5, and what a protected account pays out to section 6.
A listing and its sale are owed by the exits rules. This section states the deposit, the Ready
balance, and the listing-locker of a listed lot.

## 4.1 A deposit

### VLT-300 · rule

**Who:** a vault's owner.
**When:** the owner puts an asset of their own into their own vault.

A deposit moves an asset from the owner's wallet into the owner's own vault, where it joins the
free balance (VLT-111).
The vault itself takes a token, under a permit the owner signed for that deposit (VLT-081).
An NFT is never taken: the owner sends it by a send that asks, to a vault that exists, and
the vault accepts its owner's send (VLT-161).
An owner that is a contract and does not sign sends a token as VLT-116 states.
A wallet's first deposit of a token creates its vault (VLT-200).
A deposit opens no position and commits nothing.

- **Tests owed:** the defaults for a rule, with one deposit of each kind of asset, a first
  deposit of a token, an NFT sent before the vault exists, and a deposit by a contract that
  does not sign.

### VLT-301 · rule

**Who:** a vault's owner.
**When:** a deposit is booked.

The vault adds to the free balance exactly what arrived, measured in the vault (VLT-070).
A deposit that delivers less than it states is refused whole (VLT-071). So a deposit happens
in full or not at all.
The amount is the figure the owner stated, in the asset's own smallest unit. The vault corrects
no figure and assumes no number of decimals.
What was deposited stays the owner's to withdraw (VLT-050), with the account's own delay where
protection is on.

- **For the mistake:** VLT-M04, undo. A withdrawal returns an amount deposited by mistake.
- **Tests owed:** the defaults for a rule, with a token that delivers less than it sends, and
  a withdrawal of the whole deposit afterwards, with protection off and on.

### VLT-302 · refusal

**Who:** a vault's owner.
**When:** the vault is asked to take a token for a deposit with no permit for it, or for more
than the permit allows or the wallet holds.

The deposit is refused, and nothing moves.
An approval the owner gave to the vault's address, or to the platform's, is never used: the
vault takes a token from a wallet only under a permit signed for that deposit (VLT-081).
A token the owner sends inside its own step is not taken: it is booked as a deposit under VLT-116
and needs no permit. A token sent outside such a step is untracked (VLT-162), never a deposit.
The refusal states the amount asked for, what the wallet holds and what the permit allows, so
the owner sees which of them fell short.

- **Refused as:** no permit covers this deposit, with the amount asked for, the wallet's
  balance and the permit's amount.
- **Refused for:** owner.
- **For the mistake:** VLT-M05, refuse.
- **Tests owed:** the defaults for a refusal, with an approval given to the vault and no permit,
  a permit below the amount, a permit past its deadline, a permit used once already, a permit
  signed for another purpose, a wallet that holds less than the amount, and a contract
  owner's send inside its own step (not refused).

### VLT-303 · refusal

**Who:** a vault's owner.
**When:** a deposit states an amount of nil.

The deposit is refused, and nothing moves.
This holds for a token and for one id of a multi-unit NFT.

- **Refused as:** the amount is nil.
- **Refused for:** owner.
- **For the mistake:** VLT-M06, refuse.
- **Tests owed:** the defaults for a refusal, for a token and for a multi-unit NFT.

### VLT-304 · refusal

**Who:** a vault's owner.
**When:** a deposit states a kind of asset the asset does not answer as, or a kind the
platform does not know.

The deposit is refused, and nothing moves (PLT-110).
The vault decides by what the asset answers as, and never by what is stated.
No amount is ever stated with a single NFT: it is sent, and never taken (VLT-300).

- **Refused as:** the asset is not of the stated kind.
- **Refused for:** owner.
- **For the mistake:** VLT-M07, refuse.
- **Tests owed:** the defaults for a refusal, with each kind stated for each other kind, a kind
  the platform does not know, and an asset that answers as no kind.

### VLT-305 · rule

**Who:** any party.
**When:** a party wants to fund a vault.

A deposit goes only from the caller's own wallet into the caller's own vault.
No deposit names another party's vault, and nobody deposits for another.
Payments between parties go through the steps of an offer or a loan.
An asset sent straight to another party's vault is untracked there, and only that vault's owner
can adopt it (VLT-162, VLT-163).

- **For the mistake:** VLT-M09, warn only. There is no deposit for another party to refuse.
- **Tests owed:** the defaults for a rule, with a deposit that names another wallet's vault.

### VLT-306 · rule

**Who:** a vault's owner.
**When:** a deposit is asked for under a condition of the platform.

A deposit is refused while the platform is paused (PLT-040). A pause of the asset does not
refuse it, for a deposit opens no position (PLT-050). It never asks for the Terms (PLT-071).
A flagged wallet's deposit is refused (PLT-060). While the screen cannot be read a deposit is
refused, for it brings new money into a vault (PLT-065). Money that cures an open loan is not
a deposit and follows its own step. If the screen flags a wallet after it deposited, the
deposit stays in its vault and is not withdrawn while flagged (VLT-050).
A lock of the account does not refuse a deposit (VLT-422), and no rule asks an owner to
protect the account before one (VLT-460).

- **Tests owed:** the defaults for a rule, with one deposit under each condition, a wallet
  confirmed flagged before the screen stopped answering, a deposit asked while the screen
  could not be read, and a wallet flagged after it deposited.

## 4.2 The Ready balance

### VLT-320 · rule

**Who:** the owner of a protected account.
**When:** the vault holds a token.

A protected account's vault keeps two parts of each token that nothing else holds: the Ready
balance and the protected balance.
The protected balance is the account's free balance (VLT-011). The Ready balance is held apart
from it (VLT-014).
The Ready balance is nil until the owner funds it. It never fills or grows by itself:
returned principal, interest and every collection join the protected balance.
An account with protection off has no Ready balance, and every step of this part is refused
on it.

- **For the mistake:** VLT-M24, refuse.
- **Tests owed:** the defaults for a rule, with a repayment and a collection arriving in a
  vault whose Ready balance is above nil and in one whose Ready balance a fee emptied, and
  each step of this part on an account with
  protection off.

### VLT-321 · never

**Who:** the owner of a protected account.
**When:** at any time.

The protected balance is never committed at once. A step that commits, at once, a balance
already in the vault draws only on the Ready balance. There are six such steps (VLT-333).
What comes from the wallet in the same step is new, and is never delayed.
The protected balance reaches such a step only by a move into the Ready balance (VLT-325).

- **Against:** VLT-T31.
- **Watch:** every draw by one of the six steps against the Ready balance recorded before it
  (VLT-332). No draw is larger, and none follows a move that had not yet waited.
- **Tests owed:** the defaults for a never, with each of the six steps drawing on a Ready
  balance that covers it, covers part of it and is nil, and each step tried the instant before
  a move comes to count.

### VLT-333 · rule

**Who:** the owner of a protected account, whoever fills that owner's signed offer, whoever
runs the renewal of that owner's loan, and whoever runs a refill under that owner's rule.
**When:** one of the six steps of VLT-321 runs.

The six steps are: a fill of an offer the owner signed off the book and backed with the vault's
balance; a borrow on the instant market, for collateral already in the vault, the wallet paying what
the Ready balance does not cover (VLT-081); a renewal's charge beyond the loan's own reserve
(VLT-145); a repayment from the vault (VLT-156); collateral added from the vault (VLT-158); and a
group's collateral reserve funded from the vault (VLT-166, VLT-167). A due-date plan sets nothing
aside beyond a loan's reserve, so that charge draws on no commitment made. No draw passes through
the free balance: it goes under a lien (a filled offer, a borrow's collateral, collateral added),
into a group's reserve, or out of the vault with its fee (VLT-151). Each is within VLT-121.

- **Tests owed:** the defaults for a rule, with each of the six steps and where its draw is
  recorded afterwards, a borrow whose rest the wallet pays, a renewal run by a third party, and a
  reserve funded by the owner and by a refill.

### VLT-322 · refusal

**Who:** the owner of a protected account, or whoever fills that owner's signed offer.
**When:** a signed offer's fill, a renewal's charge, or a repayment or collateral added from the
vault, needs more than the Ready balance holds.

The step is refused, and nothing moves. The protected balance never makes up the difference.
The refusal states what was needed and what the Ready balance holds.

- **Refused as:** more than the Ready balance, with the amount needed and the Ready balance.
- **Refused for:** owner; filler.
- **Tests owed:** the defaults for a refusal, with a Ready balance one smallest part short,
  one that stopped counting an instant before, and a protected balance that would cover it.

### VLT-323 · rule

**Who:** the owner of a protected account.
**When:** a balance that is already committed moves, or a fee is paid from the vault.

These are not held to the Ready balance, for none commits a free balance to a new position:
a draw on a commitment the owner already made, such as an amount set aside to lend, a loan
reserve or an open offer's lien (VLT-121, VLT-124); a movement of what is already under a lien;
and a fee the vault pays in the platform's token on a settlement, which its own rule bounds
(FEE owed: the fee paid from a vault in the platform's token).
Such a fee is paid from the protected balance first. For the rest, that part of the Ready
balance returns to the protected balance and is paid in the same step (VLT-115, VLT-112).
It is gone from the Ready balance for good, and does not start the idle period again.

- **Tests owed:** the defaults for a rule, with a fill from an amount set aside to lend and a
  draw on a loan reserve while the Ready balance is nil, a fee larger than the protected
  balance, and a repayment arriving after such a fee.

### VLT-324 · rule

**Who:** the owner of a protected account.
**When:** the owner funds the Ready balance from the wallet.

A deposit may be made straight into the Ready balance. It is a deposit, held to every statement
on a deposit (VLT-300 to VLT-306), and it counts at once: what comes from the wallet is new.

- **Tests owed:** the defaults for a rule, with a deposit into the Ready balance under each
  refusal of a deposit.

### VLT-325 · rule

**Who:** the owner of a protected account.
**When:** the owner asks to move an amount of the protected balance into the Ready balance.

The move waits the account's delay, as VLT-402 and VLT-410 measure it.
When it has waited it counts as Ready with no further step.
One move waits for each token. A new ask replaces the one that waits, and its wait starts
again: the two amounts do not add up.
Only the owner asks. A move counts for no more than the vault holds of the token free of
everything else at the moment it comes to count (VLT-113). What it lacks then is not made up
later.

- **For the mistake:** VLT-M22, warn only. The record of the new ask states the amount replaced.
- **Tests owed:** the defaults for a rule, with a second ask an instant before and after the
  first has waited, the delay changed while a move waits, a move larger than the protected
  balance at the time it comes to count, and a repayment arriving just after.

### VLT-326 · rule

**Who:** the owner of a protected account, or any of its signers.
**When:** a move into the Ready balance waits, or the Ready balance is above nil.

The owner or any signer may cancel a move that waits.
The owner or any signer may move any part of the Ready balance back to the protected balance,
at once. Both only tighten, so neither waits.
Both stay possible while the platform is paused: the escape withdrawal reaches only the
protected balance (VLT-014, VLT-091).

- **Tests owed:** the defaults for a rule, with each step by the owner, by a signer and by
  anyone else, and each step in a pause followed by the escape withdrawal.

### VLT-327 · never

**Who:** the owner of a protected account.
**When:** at any time.

The Ready balance never pays a wallet. A withdrawal reaches only the protected balance
(VLT-014).
The Ready balance leaves the vault for a wallet only after it is moved back to the protected
balance, and then as any payout of a protected account does
(VLT-500).

- **Against:** VLT-T32.
- **Watch:** every payment from a protected account's vault to a wallet against the protected
  balance recorded before it. None is larger, and no record of VLT-332 shows the Ready balance
  falling by a payment to a wallet.
- **Tests owed:** the defaults for a never, with a withdrawal of more than the protected balance
  while the Ready balance would cover it, and a move back followed at once by a withdrawal.

### VLT-328 · rule

**Who:** the owner of a protected account, or its signers.
**When:** the account is locked, its protection is switched off, or its owner wallet is
replaced.

The Ready balance returns to the protected balance, and a move that waits ends, for good
(VLT-414 for a lock).
This happens with the platform's side of the change (VLT-184).
After an unlock the Ready balance is nil, and the owner funds it again, with the wait.

- **Tests owed:** the defaults for a rule, with each of the three changes, a move that had
  waited but was not yet drawn on, and an unlock followed by a step of VLT-321.

### VLT-329 · setting

**Who:** the owner of a protected account.
**When:** the owner sets, changes or removes the idle period of the Ready balance.

The owner may set an idle period, no shorter than its least [PRM-085] and no longer than its
most [PRM-086]. With none set, the Ready balance does not lapse.
Setting one, or shortening it, applies at once. Lengthening it, or removing it, waits the
account's delay (VLT-402), counts with no further step, and ends with the changes of VLT-328.

- **Parameter:** PRM-085, PRM-086.
- **Tests owed:** the defaults for a setting, with a period set, shortened, lengthened and
  removed, and a lengthening that waits when the account is locked.

### VLT-330 · rule

**Who:** the owner of a protected account.
**When:** an idle period is set.

A token's Ready balance that is neither funded nor drawn on for the idle period returns to the
protected balance at that moment, with no step by anyone.
Each funding of it, each move that comes to count, and each draw on it starts the period again.
The owner may keep a token's Ready balance counting until a time the owner names, at once, no
further ahead than the longest idle period [PRM-086].

- **Tests owed:** the defaults for a rule, with a draw one instant before and after the period
  ends, a funding that restarts it, and a time named one instant inside the longest period.

### VLT-331 · refusal

**Who:** the owner of a protected account.
**When:** the owner sets an idle period outside its bounds, or names a time to keep the Ready
balance until that has passed or lies beyond the longest idle period [PRM-086].

The step is refused, and nothing changes.

- **Refused as:** outside the bounds of the idle period, with the bounds.
- **Refused for:** owner.
- **For the mistake:** VLT-M23, refuse.
- **Tests owed:** the defaults for a refusal, with a period one instant below its least and
  above its most, and a time that has passed.

### VLT-332 · rule

**Who:** any surface or step that shows a protected account's balances.
**When:** the Ready balance changes, or is read.

Every move into the Ready balance, out of it, and every draw on it is recorded with the
account, the token, the amount and the direction. So is each ask, each cancel and each end
of a move that waits, with the amount.
A read states, for each token: the Ready balance, a move that waits and when it comes to count,
when the Ready balance lapses, and the reason whenever it counts as nil.
No surface calls the protected balance savings.

- **Tests owed:** the defaults for a rule, with one record checked for each kind of move, and
  a read in each case where the Ready balance counts as nil.

### Model: a move into the Ready balance

**States:**

- Not asked (start): no move of the token waits.
- Waiting: the owner asked, and the account's delay has not passed.
- Applied (end): the move has waited, and its amount counts as Ready.
- Replaced (end): a new ask for the same token took its place.
- Cancelled (end): the owner or a signer cancelled it, or a change of VLT-328 ended it.

**Steps:**

| From | Step | Who | Guarded by | To |
| --- | --- | --- | --- | --- |
| Not asked | Ask for a move | The owner | VLT-320, VLT-325 | Waiting |
| Waiting | The delay passes | Nobody: the clock | VLT-325 | Applied |
| Waiting | Ask again for the same token | The owner | VLT-325 | Replaced |
| Waiting | Cancel | The owner or a signer | VLT-326 | Cancelled |
| Waiting | End with a lock, protection switched off, or a replacement of the owner wallet | The platform, with the owner's change | VLT-328 | Cancelled |

**Refusals out of state:**

| Step | Refused by |
| --- | --- |
| Ask for a move | An account with protection off, VLT-320. Anyone but the owner, VLT-325 |
| The delay passes | Nothing brings the time forward, VLT-325 |
| Ask again for the same token | As for the first ask, VLT-320, VLT-325 |
| Cancel | By anyone but the owner or a signer, or with no move waiting, VLT-326 |
| End with a lock, protection switched off, or a replacement of the owner wallet | A change applied in part, VLT-184, VLT-328 |

**Dimensions:**

| Dimension | Values | Named by |
| --- | --- | --- |
| The account's delay | As it stood when the move was asked | VLT-325 |
| What the vault holds free when the move comes to count | At least the amount; less than it | VLT-325 |
| An idle period | None; set | VLT-329, VLT-330 |

### Model: a Ready balance

**States:**

- Nil (start): nothing of the token counts as Ready.
- Counting: an amount of the token counts as Ready.
- Ended (end): protection is switched off, and the account has no Ready balance.

**Steps:**

| From | Step | Who | Guarded by | To |
| --- | --- | --- | --- | --- |
| Nil | Fund from the wallet | The owner | VLT-324 | Counting |
| Nil | A move comes to count | Nobody: the clock | VLT-325 | Counting |
| Counting | Fund from the wallet | The owner | VLT-324 | Counting |
| Counting | A move comes to count | Nobody: the clock | VLT-325 | Counting |
| Counting | Draw part of it | One of the three steps | VLT-321, VLT-333 | Counting |
| Counting | Draw all of it | One of the three steps | VLT-321, VLT-333 | Nil |
| Counting | Move part of it back | The owner or a signer | VLT-326 | Counting |
| Counting | Move all of it back | The owner or a signer | VLT-326 | Nil |
| Counting | Pay the rest of a fee, leaving some | The settlement that charges the fee | VLT-323 | Counting |
| Counting | Pay the rest of a fee, leaving none | The settlement that charges the fee | VLT-323 | Nil |
| Counting | Lapse | Nobody: the clock | VLT-330 | Nil |
| Counting | Return with a lock or a replacement of the owner wallet | The platform, with the change | VLT-328 | Nil |
| Counting | Switch protection off | As section 5 states | VLT-328 | Ended |
| Nil | Switch protection off | As section 5 states | VLT-320 | Ended |

**Refusals out of state:**

| Step | Refused by |
| --- | --- |
| Fund from the wallet | Every refusal of a deposit, VLT-302 to VLT-306. An account with protection off, VLT-320 |
| A move comes to count | Nothing brings the time forward, VLT-325. A move ended by a change of VLT-328 never counts |
| Draw part of it | More than the Ready balance, VLT-322 |
| Draw all of it | More than the Ready balance, VLT-322 |
| Move part of it back | By anyone but the owner or a signer, or more than the Ready balance, VLT-326 |
| Move all of it back | By anyone but the owner or a signer, VLT-326 |
| Pay the rest of a fee, leaving some | While the protected balance covers the fee, VLT-323 |
| Pay the rest of a fee, leaving none | While the protected balance covers the fee, VLT-323 |
| Lapse | With no idle period set, or before it has run, VLT-329, VLT-330 |
| Return with a lock or a replacement of the owner wallet | A change applied in part, VLT-184, VLT-328 |
| Switch protection off | While locked, in a cool-down, on a replaced account or on a recovered account, VLT-403, VLT-410. The Ready balance returns whole or the change is refused, VLT-184, VLT-328 |

**Dimensions:**

| Dimension | Values | Named by |
| --- | --- | --- |
| An idle period | None; set; kept counting until a named time | VLT-329, VLT-330 |
| A move that waits for the token | None; one | VLT-325 |
| The protected balance against a fee | Covers it; covers part; nil | VLT-323 |

## 4.3 Listing-lockers

### VLT-350 · rule

**Who:** a vault whose owner lists a lot of a multi-unit NFT that is under a lien.
**When:** the listing is recorded.

The vault moves exactly the listed id and amount into a listing-locker that it creates for
that one listing. The lien never leaves the lot: the move is a reservation inside the lien, as
an allowance's is (VLT-061).
It does so because a marketplace takes a multi-unit NFT only under an approval over the whole
collection, which a vault never grants (VLT-065). A token and a single NFT are listed from the
vault itself, by an allowance (VLT-061).
A listing-locker's address follows from its vault and its listing, and the vault's version fixes its
code. A vault knows only the listing-lockers it created, and keeps that record across its versions.

- **Tests owed:** the defaults for a rule, with a lot above its lien, a lot under no lien, a
  second listing of the same id, a listing-locker that another vault created, and a teardown after
  the vault's version changed.

### VLT-351 · never

**Who:** a listing-locker.
**When:** at any time.

A listing-locker is never a way out of its vault. It holds the listed lot, obeys only its own
vault, and sends the lot only to a buyer under the listing or back to its vault (VLT-352).
It is the listing's seller toward the marketplace. It alone grants the marketplace's approval,
and only to a listing conduit the vault code fixes (VLT-240, VLT-241).
It answers that an order is signed only from its vault's record of the listing, and only to
that marketplace (VLT-066). While the platform is paused its order reads as unsigned.
The price is paid to the vault itself, within VLT-067, and never to the listing-locker.

- **Against:** VLT-T33.
- **Watch:** every approval a listing-locker grants names the fixed conduit. Every fall in a
  listing-locker's holding of its lot is a sale under its vault's recorded listing or a return to
  its vault, and the price of each sale arrives at the vault.
- **Tests owed:** the defaults for a never, with an order the vault did not record, an approval
  asked for another spender, a sale in a pause, a price paid to the listing-locker's address, and a
  lot larger than the listing asked to leave.

### VLT-352 · rule

**Who:** the step that ends a listing.
**When:** the listing ends: sold, cancelled or lapsed (EXT owed: when a listing ends).

The listing-locker returns to its vault whatever is left of the lot, in the same transaction,
withdraws the approval it gave, and grants nothing afterwards.
The vault accepts the lot left (VLT-161) and holds it in the vault again, under the same lien.
More of that id than the lot left, if any comes back with it, is untracked (VLT-162).
A listing-locker is torn down once, and is never used for another listing.
What was sold left the listing-locker for the buyer, and its price arrived at the vault.
No condition of the platform refuses a teardown: it is open whenever the step that ends the
listing is, so a lot never rests in a listing-locker after its lien has ended.

- **Tests owed:** the defaults for a rule, with a listing that ends unsold, sold in part and
  sold whole, a second teardown, an order and the approval tried after the teardown, a teardown
  inside a full repayment in a pause, and a return that carries more of the id than the lot left.

### VLT-353 · refusal

**Who:** any sender other than the listing-locker's own vault.
**When:** a multi-unit NFT, or the network's own coin, is sent to a listing-locker.

It is refused, and stays with the sender. A listing-locker accepts nothing except from its own
vault.

- **Refused as:** a listing-locker accepts only from its own vault.
- **Refused for:** anyone but owner, genuine-vault, listing-locker; owner; other genuine-vault;
  other listing-locker.
- **For the mistake:** VLT-M48 and VLT-M50, refuse.
- **Tests owed:** the defaults for a refusal, for each sender and each of the two assets.

### VLT-354 · rule

**Who:** a vault with a lot in one of its own listing-lockers.
**When:** its records are read, or its owner asks to withdraw the listed asset.

A lot in the vault's own listing-locker is still the vault's, and still under its lien.
For a multi-unit NFT, what a vault holds of an id is its own balance and what its own
listing-lockers hold of that id as their lots. Every statement that speaks of what the vault holds,
or of the vault's balance, reads it so (VLT-011, VLT-038, VLT-113 to VLT-115, VLT-162). So the lot
counts once, as held under that lien, and never makes another lien's release of the same id fall
short. It never leaves by the owner's withdrawal (VLT-014). The refusal says that a listing holds it
(VLT-013). It is free again only when the listing ends unsold and its lien is released.

- **For the mistake:** VLT-M47, refuse.
- **Tests owed:** the defaults for a rule, with a withdrawal of a listed lot, a release under
  another lien of the same id while a listing is open, the vault's count before, during
  and after a listing, and free units of the listed id read and withdrawn while it is listed.

### VLT-355 · rule

**Who:** a vault's owner.
**When:** one of the vault's own listing-lockers holds an asset other than its listed lot: a
token, or a single NFT sent without asking.

The owner may have the vault take that asset from the listing-locker into the vault: all the
listing-locker holds of it. The listing-locker sends it only at its own vault's word, and only to
that vault. It arrives untracked (VLT-162). The owner may adopt it, naming the address that sent it
to the listing-locker and never the listing-locker. That is the owner's word, as for an asset sent
straight to the vault, and the adoption screens the address named (VLT-170, VLT-173).
The step never moves the listed lot or any unit of its collection, and pays nobody.
After the teardown it is the listing-locker's only remaining action: no approval and no answer for
an order outlives the teardown (VLT-352).

- **For the mistake:** VLT-M49, undo through adoption.
- **Tests owed:** the defaults for a rule, with a token and a single NFT taken before and after
  the teardown, the listed collection named as the asset, a caller who is not the owner, a
  listing-locker another vault created, an adoption that names the listing-locker as the source, an
  adoption that names a flagged sender, an approval and an order tried after the teardown, and a
  token that calls back into the listing-locker or the vault during the send.

### Model: a listing-locker

**States:**

- Not created (start): no listing-locker exists for the listing.
- Created: the listing-locker holds the listed lot, or what is left of it, for an open listing.
- Torn down (end): the listing has ended, and what was left of the lot is back in the vault.

**Steps:**

| From | Step | Who | Guarded by | To |
| --- | --- | --- | --- | --- |
| Not created | Create, and move the lot in | The vault, at its owner's listing | VLT-350 | Created |
| Created | Sell the lot, or part of it | The marketplace, for a buyer | VLT-351, VLT-067 | Created |
| Created | Tear down, returning what is left | The step that ends the listing | VLT-352 | Torn down |
| Created | Take another asset into the vault | The vault, at its owner's ask | VLT-355 | Created |
| Torn down | Take another asset into the vault | The vault, at its owner's ask | VLT-355 | Torn down |

**Refusals out of state:**

| Step | Refused by |
| --- | --- |
| Create, and move the lot in | A lot under no lien or above it, or an asset that is not a multi-unit NFT, VLT-350 |
| Sell the lot, or part of it | An order the vault did not record, another marketplace, or a pause, VLT-351. After the teardown, VLT-352 |
| Tear down, returning what is left | A second teardown, or a step that does not end the listing, VLT-352. No condition of the platform refuses it |
| Take another asset into the vault | By anyone but the vault's owner. From a listing-locker the vault did not create. The listed lot, or any unit of its collection, VLT-355 |

**Dimensions:**

| Dimension | Values | Named by |
| --- | --- | --- |
| The lot | Whole; sold in part; sold whole | VLT-352 |
| The platform | Open; paused | VLT-351 |
| Another asset in the listing-locker | None; a token; a single NFT | VLT-355 |

## Outcome under each condition of the platform (section 4)

A cell names the statement that decides it. "Open" means the condition does not refuse the step.

| Step | Paused | Asset paused | Caller flagged | Screen cannot be read | Terms not current |
| --- | --- | --- | --- | --- | --- |
| A deposit, into the free balance or the Ready balance | PLT-040 (VLT-306) | Open (VLT-306) | PLT-060 (VLT-306) | Refused (PLT-065, VLT-306) | Open (PLT-071) |
| Asking for a move into the Ready balance | PLT-040 | Open | Stated in section 5 | Stated in section 5 | Open (PLT-071) |
| Cancelling a move, or moving the Ready balance back | Open (VLT-326) | Open | Stated in section 5 | Stated in section 5 | Open (PLT-071) |
| A step that draws on the Ready balance | As the step itself (VLT-333) | As the step itself | As the step itself | As the step itself | As the step itself |
| Setting, changing or removing the idle period | Stated in section 5 | Open | Stated in section 5 | Stated in section 5 | Open (PLT-071) |
| Creating a listing-locker, and a sale from it | PLT-040. An order reads as unsigned (VLT-351) | The exits domain states it | The exits domain states it | The exits domain states it | The exits domain states it |
| Tearing a listing-locker down | As the step that ends the listing (VLT-352) | Open | As the step that ends the listing (VLT-352) | As the step that ends the listing (VLT-352) | Open (PLT-071) |
| Taking another asset from a listing-locker into its vault | PLT-040 | Open | Open: it arrives untracked, and its adoption is refused (PLT-060) | Open: its adoption states its own outcome (VLT-172) | Open (PLT-071) |

No step of this section sets a price or reads one.

## Section 5: protection settings

The platform's rules (PLT) and sections 1 to 4 apply throughout and are cited by id.
What a protected account pays out belongs to section 6, and what it may commit at once to
section 4. The recovery address and the clawback belong to section 7. This section states the
settings: on and off, the delay, the lock, the signers, the destinations and the replacement of
the owner wallet.

## 5.1 Protection on and off

### VLT-400 · rule

**Who:** a vault's owner.
**When:** the owner chooses whether the account is protected.

Protection is the owner's choice. The owner switches it on with a delay within its bounds [PRM-005],
and it applies at once, for it only tightens. It is switched on only once a recovery address is set
for the account, in force or still waiting (VLT-600). From then on a payout to the owner's wallet
waits the delay (VLT-500), a balance is committed at once only from the Ready balance (VLT-321), and
the vault's pin delay is raised (VLT-232). Protection never delays what the account owes another
party (VLT-092).

- **For the mistake:** VLT-M33, bound. Switching it on only tightens, and the delay is bounded.
- **Tests owed:** the defaults for a rule, with protection switched on at each bound of the
  delay, with a recovery address in force and one that waits, and each of the three effects
  read straight afterwards.

### VLT-401 · refusal

**Who:** a vault's owner.
**When:** the owner switches protection on, or changes the delay, with a delay outside its
bounds [PRM-005], or switches protection on with no recovery address set.

The step is refused, and nothing changes.

- **Refused as:** the delay is outside its bounds, with the bounds; or no recovery address is
  set.
- **Refused for:** owner.
- **For the mistake:** VLT-M25, refuse.
- **Tests owed:** the defaults for a refusal, with a delay one instant below its least and
  above its most, a delay given in another unit of time, and a recovery address that was
  cancelled before the switch-on.

### VLT-402 · rule

**Who:** a vault's owner.
**When:** the owner changes the delay of a protected account.

The account's delay is the one figure every wait of this section is measured by.
Raising it applies at once. Lowering it is a loosening change (VLT-410): it waits the delay in
force when asked.
A change that already waits then waits the longer of the wait it was asked under and the delay
now in force, each counted from when it was asked. Lowering the delay never shortens a wait.

- **For the mistake:** VLT-M26, bound. The delay never passes its most [PRM-005].
- **Tests owed:** the defaults for a rule, with a raise and a lowering, a lowering cancelled by
  a signer, and a change that waits across a raise and across a lowering, applied an instant
  before and after each of the two waits.

### VLT-403 · rule

**Who:** a vault's owner.
**When:** the owner asks to switch protection off.

Switching protection off is a loosening change (VLT-410). Only the owner asks for it. Until it is
applied the account counts as protected in every rule. When it is applied the account has no signers
and no destinations, and nothing asks for a co-signature. The Ready balance ends (VLT-328), every
waiting change of a destination or a signer ends (VLT-412), and so does a replacement of the owner
wallet that waits (VLT-450). The recovery address in force stays set, and a setting or a change of
it that waits ends (VLT-602). What happens to payouts that wait is stated with them (VLT-515). It is
refused for good on an account whose owner wallet was replaced, whose payouts stay under its
protection (VLT-454), and on a recovered account (VLT-630).

- **Tests owed:** the defaults for a rule, with a payout asked while the switch-off waits, a
  switch-off cancelled by a signer, the account's state straight after it is applied with a
  destination in force and a replacement waiting before it, protection switched on again with no
  destination back, and a switch-off asked on a replaced account after its cool-down.

## 5.2 Delayed changes

### VLT-410 · rule

**Who:** a vault's owner.
**When:** the owner asks for a change to a protected account's settings.

A change that loosens the account's protection waits the account's delay as it stands when asked, or
longer if the delay is raised meanwhile (VLT-402). A tightening applies at once. The loosening
changes are: adding a destination, adding or removing a signer, lowering the delay, an unlock,
switching protection off, switching the holder lock off (VLT-470), a move into the Ready balance and
a longer idle period (VLT-325, VLT-329), a move of position tokens (VLT-457), switching co-signing
off (VLT-521), setting a scheduled payment or a change that can make it pay more (VLT-541), and
switching the recovery claim on or shortening its wait (VLT-640). Only the owner asks for one. Each
is refused while the account is locked, an unlock apart, and in a replacement's cool-down (VLT-453).

- **Tests owed:** the defaults for a rule, with each loosening change asked, each tightening
  change applied at once, and each loosening change asked while locked and in a cool-down.

### VLT-411 · rule

**Who:** a vault's owner, or any of its signers.
**When:** a loosening change waits, or has waited.

The owner or any signer may cancel a change that waits, at once.
A change that has waited is applied by a further step of the owner's, unless its own
statement says otherwise (VLT-325, VLT-329, VLT-450, VLT-457).
A change that has waited and is not applied lapses one further delay after its wait ended,
by the account's delay then in force. A lapsed change does nothing, and may be asked for again.

- **Tests owed:** the defaults for a rule, with a cancel by the owner, by a signer and by
  anyone else, and a change applied an instant before and after it has waited and it lapses.

### VLT-412 · rule

**Who:** a vault's owner, or its signers.
**When:** the account is locked, its owner wallet is replaced, or protection is switched off.

A lock ends every change that waits or has waited and is not applied (VLT-414), and the
owner's own proposal of a replacement.
A completed replacement and a switch-off end every such change of a destination or a
signer. A replacement also ends every other change the replaced wallet asked for.
What ended does not return (VLT-184). Each is asked for again, and waits again.

- **Tests owed:** the defaults for a rule, with one change of each kind, still waiting and
  waited but not applied, under each of the three events, and an unlock that brings none back.

### VLT-413 · rule

**Who:** a vault's owner, or any of its signers.
**When:** the platform is paused.

A lock, every other change that only tightens, and every cancel of this section stay open
while the platform is paused: each only stops value leaving.
An unlock may be asked for, cancelled and applied in a pause: it opens nothing there but the
escape withdrawal (VLT-091).
Asking for any other loosening change of this section, applying one, and completing a
replacement are refused in a pause (PLT-040).
A wait, a cool-down and the time before a lapse are read from the clock alone. A pause
neither stops nor lengthens them.

- **Tests owed:** the defaults for a rule, with each tightening step and each cancel taken in
  a pause, each loosening step refused in one, an unlock asked and applied in one and the
  escape withdrawal after it, and a change whose wait, and whose lapse, ends inside a pause.

### VLT-414 · never

**Who:** the owner of a locked account, and anyone acting for it.
**When:** the account is locked.

No change that loosens a protected account, in any domain, takes effect while the account is locked.
A lock ends every such change, whether it still waits, has waited and is not applied, or would count
by time alone, and nothing comes to count while locked. An unlock is the one loosening change asked
for and applied while locked (VLT-424). A replacement by the signers loosens nothing, and a lock
does not end it (VLT-451). A lock also ends a recovery address, or a change of it, that still waits
(VLT-602). A change of a recovered account's recovery address comes into force while locked
(VLT-630). Every delayed loosening stated elsewhere follows this statement.

- **Against:** VLT-T39.
- **Watch:** every loosening change that takes effect against the account's lock at that
  moment. None takes effect while locked, an unlock apart, and none asked before a lock takes
  effect after it.
- **Tests owed:** the defaults for a never, with a change of each kind in each of the three
  states when the lock is placed, and a change that counts by time alone read while locked
  and again after the unlock.

### Model: a delayed change

**States:**

- Not asked (start): no change of that kind waits.
- Requested: the owner asked, and the change is neither applied, cancelled nor lapsed.
- In force (end): the change has waited and is applied.
- Cancelled (end): the owner or a signer cancelled it, or an event of VLT-412 or VLT-414 ended it.
- Lapsed (end): it had waited, and was not applied within one further delay.

**Steps:**

| From | Step | Who | Guarded by | To |
| --- | --- | --- | --- | --- |
| Not asked | Ask | The owner | VLT-410 | Requested |
| Requested | Apply after the wait | The owner, or whoever the change's own statement names | VLT-411 | In force |
| Requested | Cancel | The owner or a signer | VLT-411 | Cancelled |
| Requested | End with a lock, a replacement or a switch-off | The vault, with the event | VLT-412 | Cancelled |
| Requested | Lapse | Nobody: the clock | VLT-411 | Lapsed |

**Refusals out of state:**

| Step | Refused by |
| --- | --- |
| Ask | By anyone but the owner, while locked, or in a cool-down, VLT-410. In a pause, an unlock apart, VLT-413 |
| Apply after the wait | Before the wait is over, or after the change lapsed, VLT-411. While locked, VLT-414. In a pause, an unlock apart, VLT-413 |
| Cancel | By anyone but the owner or a signer, or with nothing waiting, VLT-411. A signer's own removal, VLT-431 |
| End with a lock, a replacement or a switch-off | An event applied in part, VLT-184, VLT-412 |
| Lapse | Before one further delay has passed, VLT-411 |

**Dimensions:**

| Dimension | Values | Named by |
| --- | --- | --- |
| The kind of change | Each loosening change of VLT-410 | VLT-410 |
| The account's delay | As it stood when the change was asked; raised since; lowered since | VLT-402, VLT-410 |
| The account | Open; locked; in a cool-down | VLT-410, VLT-453 |
| The platform | Running; paused | VLT-413 |

## 5.3 Lock and unlock

### VLT-420 · rule

**Who:** a vault's owner, any of its signers, or a keeper the owner approved for locking only.
**When:** the account is to be locked.

The owner or any signer may lock the account, by its own call or by a signature that anyone
relays (VLT-181).
A keeper the owner approved for locking only may lock it for the owner
(KPR owed: the lock-only approval), unless governance has stopped that keeper's address for
every account (AUT owed: the stop list). That approval can do nothing else.
A lock applies at once and waits for nothing: it only stops value leaving.
It stays possible while the platform is paused (VLT-413).

- **Tests owed:** the defaults for a rule, with a lock by each of the three, a relayed
  signature used twice, a lock in a pause, that keeper's approval tried for anything else, and a
  lock by a keeper whose address is stopped.

### VLT-421 · rule

**Who:** the vault, and the platform's side of a lock.
**When:** a lock is applied.

With the platform's side of the lock (VLT-184): every payout that waits is cancelled (VLT-513);
every scheduled payment ends (VLT-543); every change that waits or has waited, and the owner's
own proposal of a replacement, end (VLT-412); the Ready balance returns to the protected balance
(VLT-328); the account's position tokens are held fast (POS owed: the holder lock); and the
owner's standing permissions end (VLT-425).

- **For the mistake:** VLT-M30, undo. An unlock opens the account again after the delay, and
  what the lock ended is asked for again.
- **Tests owed:** the defaults for a rule, with one of each thing a lock ends present, and a
  lock applied with too little of the network's fee measure to finish.

### VLT-422 · refusal

**Who:** the owner of a locked account, or anyone acting for it.
**When:** the account is locked, and a step would let value leave it or open a position for it.

Refused: the owner's withdrawal and every new payout; every new position or commitment for
the account, by any route, the fill of its own open offers included; a release in part of
its own collateral (VLT-128); a deposit into the Ready balance (VLT-324); each step of VLT-157,
asked or run under a standing instruction; collateral added, or a reserve funded, from the
account's own vault (VLT-158, VLT-166), by its owner or under a rule (VLT-167); and every
loosening change but an unlock.
Not refused, for none lets value leave: a deposit, funding the reserve of the account's own
loan from a wallet, lowering or cancelling a commitment (VLT-140), and cancelling an offer.

- **Refused as:** the account is locked.
- **Refused for:** owner; filler; matcher; stranger.
- **Tests owed:** the defaults for a refusal, with each step refused, each step of VLT-157 asked
  and run under a standing instruction, collateral added and a reserve funded from the vault, by
  its owner and under a refill rule, a fill of the account's open offer by another party, and
  each of the four steps that are not refused.

### VLT-423 · never

**Who:** the other party of a locked account's loan, and the locked account itself.
**When:** the account is locked, and one of its loans is serviced or settled.

A lock never stops a loan being serviced. A repayment, collateral added and a reserve funded
from a wallet, a collection by the other side, and every default, liquidation and claim stay
open (VLT-092). Only the steps of VLT-422 that draw on the locked account's own vault (a payment,
collateral added or a reserve funded from it) or sell its collateral at its own choice are refused.
The locked owner's own collection of what is held for its position stays open: it arrives.
What a step pays the locked owner stays in the vault, and the step is not stopped by it.
A setting that only applies the owner's own funds to the owner's own loan keeps running,
drawing on its reserve (VLT-425).

- **Against:** VLT-T34.
- **Watch:** every refusal of a repayment, a top-up of collateral, a collection or a close-out on
  a loan with a locked party. None gives the lock as its reason, but one of those steps.
- **Tests owed:** the defaults for a never, with each servicing step on a loan of a locked
  account on each side, and a settlement that owes the locked owner an amount.

### VLT-424 · rule

**Who:** the owner of a locked account.
**When:** the owner asks to unlock.

An unlock is a loosening change (VLT-410). Only the owner asks for it, and it is the one loosening
change that may be asked while the account is locked. The owner or any signer may cancel it while it
waits. A lock never lapses with time. A lock placed again while an unlock waits ends that unlock
(VLT-184). When it is applied the account is open again. Nothing the lock ended returns (VLT-184). A
lock that a signer keeps in place is left by a recovery (VLT-620), or by the signers' replacement of
the owner wallet (VLT-450).

- **Tests owed:** the defaults for a rule, with an unlock asked by a signer, cancelled by a
  signer, applied after the wait, a second lock placed while the unlock waits, and a lock left
  standing for longer than any delay.

### VLT-425 · rule

**Who:** the owner of a locked account, and whoever would act under its standing permission.
**When:** a lock is applied.

A lock ends every standing permission of the owner's under which another party could later
take the account's position, collateral or capital at terms fixed when it was given.
It counts only while no lock has been applied since it was given. An unlock returns none.
A setting that only applies the owner's own funds to the owner's own loan, at terms the loan
already fixes, is not such a permission and does not end.
Each is stated in its own domain (EXT owed: what a lock ends of a listing)
(OFR owed: what a lock ends of an offer) (MKT owed: what a lock ends of a lending slot)
(LON owed: what a lock ends of a plan).

- **Tests owed:** the defaults for a rule, with each standing permission given before a lock
  and used after it, used after the unlock, and a setting of the second kind run while locked.

## 5.4 Signers

### VLT-430 · rule

**Who:** a vault's owner, and a wallet the owner nominates.
**When:** the owner adds a signer to a protected account.

An account has no more than its most signers [PRM-087].
The owner nominates a wallet, which needs a recovery address set for the account. The wallet
counts as a signer only after it has accepted with its own key and the wait of a loosening
change is over (VLT-410), and only if a recovery address is then in force
(VLT-600). Otherwise the addition waits on until it lapses.
A nominee may withdraw before it counts.
The account's first owner wallet and its owner wallet on record are never signers.

- **For the mistake:** VLT-M29, refuse. A wallet that cannot sign never accepts, and the owner
  cancels the nomination.
- **Tests owed:** the defaults for a rule, with a nominee that never accepts, one that accepts
  after the wait, one more than the most, each wallet that may never be a signer, and an
  addition applied while the recovery address still waits.

### VLT-431 · never

**Who:** a signer of a protected account.
**When:** it acts on the account.

A signer may lock the account (VLT-420), cancel a change or a payout that waits, or an open recovery
claim (VLT-411, VLT-512, VLT-602, VLT-642), claw the account back (VLT-620), co-sign a payout, the
setting of a scheduled payment or a change that can make it pay more (VLT-522, VLT-541), end a
scheduled payment (VLT-541), move the Ready balance back (VLT-326), and, with a majority of the
signers, replace the owner wallet (VLT-450). A signer never moves value but by the clawback, which
pays only the recovery address in force (VLT-624), never names a destination, and never loosens
anything. Removing a signer is a loosening change the owner asks for. Any other signer may cancel
it. The signer being removed may not.

- **Against:** VLT-T35.
- **Watch:** every payout, every destination added and every loosening change of a protected
  account against who asked for it. Each names the owner as the one who asked. A signer
  appears on a payout only as its co-signer, on a clawback only as its trigger, and on a
  replacement only as one of a majority.
- **Tests owed:** the defaults for a never, with each step a signer may take, each it may not,
  and a signer cancelling its own removal.

## 5.5 Destinations

### VLT-440 · rule

**Who:** the owner of a protected account.
**When:** the owner names where the account's payouts may go.

A payout of a protected account goes to the owner's wallet or to a destination in force, and
nowhere else (VLT-050). An account has no more than its most destinations [PRM-088].
Adding one is a loosening change (VLT-410, VLT-411). Removing one applies at once.
The vault itself pays only a destination that its own record holds in force (VLT-180).

- **For the mistake:** VLT-M27, undo. The owner or a signer cancels an addition that waits, and
  the owner removes a destination in force at once.
- **Tests owed:** the defaults for a rule, with a payout to a destination that waits, one in
  force, one removed, one more than the most, and an addition that lapses.

### VLT-441 · rule

**Who:** a destination, and the signers of the account that names it.
**When:** a destination is added, or a payout names it.

A destination may show it is controlled: by its own call, or by its signature bound to the
account, the platform and that request to add it (PLT-112).
Cancelling or voiding the request clears the proof. A later request needs its own.
While the account has signers, a payout to a destination that has not shown this needs a
signer's co-signature (VLT-520). A signer never co-signs a payout to itself.
The owner's own wallet needs no proof.

- **Tests owed:** the defaults for a rule, with a proof given for another account, another
  request and another network, a payout to an unproven destination with and without signers,
  and a signer co-signing a payout to itself.

### VLT-442 · rule

**Who:** a destination that is itself a protected account.
**When:** a payout names it.

It is paid in its own vault and not at its wallet, so its own protection covers what arrives.

- **Tests owed:** the defaults for a rule, with a destination protected before and after it
  was added.

## 5.6 Replacing the owner wallet

### VLT-450 · rule

**Who:** the owner of a protected account, or a majority of its signers.
**When:** the account's owner wallet is to be replaced.

There are two ways. The owner proposes a new wallet. Or, on an account with at least the
least number of signers for it [PRM-089], a majority of them names one.
Either waits the account's delay: from the owner's proposal, or from the moment the majority
is reached.
When it has waited, the new wallet completes it with its own key, which shows the key works.
It lapses as any change that has waited does (VLT-411).
The new wallet is never one of the account's signers.

- **For the mistake:** VLT-M31, undo. Until it completes, a replacement can be cancelled
  (VLT-451).
- **Tests owed:** the defaults for a rule, with each way, a majority reached by the last
  signature, one signer short of it, fewer signers than the least, a signer named, and a
  completion tried by anyone but the new wallet and after it lapsed.

### VLT-451 · rule

**Who:** the owner of a protected account, or any of its signers.
**When:** a replacement waits.

Any signer may cancel a replacement that waits, whoever asked for it.
The owner may cancel its own proposal. A lock ends it (VLT-412).
While a lock that a signer placed holds, only a signer cancels the signers' replacement: the
owner wallet cannot turn aside a replacement made against it.

- **Tests owed:** the defaults for a rule, with each cancel by each party, with no lock, under
  the owner's lock and under a signer's lock.

### VLT-452 · never

**Who:** the new owner wallet, and the wallet it replaced.
**When:** a replacement completes.

The vault's owner record names the new wallet (VLT-180). The vault is the same vault, at the same
address, with every record it kept. A flagged new wallet's completion is refused (PLT-060). From
that moment only the new wallet gives the owner's authority (VLT-181). The replaced wallet, and
every keeper it approved, lose every right over the account at once: over its offers, its amounts
set aside to lend, its reserves, its balances, its lock and its pin. Every consent it gave stops
counting. A reserve still pays its loan (VLT-140). The Ready balance ends (VLT-328), and the changes
the replaced wallet asked for end (VLT-412). Every destination is removed in the same transaction,
and every payout that waits is cancelled (VLT-513).

- **Against:** VLT-T36.
- **Watch:** every step taken with the owner's authority on an account after a replacement
  completed. Each is the wallet on record's, and none the replaced wallet's or its keeper's.
- **Tests owed:** the defaults for a never, with each right tried by the replaced wallet and by
  a keeper it approved straight after completion, the vault's address and records compared, the
  destinations read straight after completion, and a payout queued to a destination before it.

### VLT-453 · rule

**Who:** the new owner wallet.
**When:** a replacement has just completed.

For one account's delay after a replacement completes, every loosening change is refused.
This is the cool-down. Every tightening change stays open in it.
A completed replacement leaves a lock in place. The new wallet leaves it only by an unlock
(VLT-424).

- **Tests owed:** the defaults for a rule, with each loosening change an instant before and
  after the cool-down ends, a lock placed inside it, and a replacement completed on a locked
  account.

### VLT-454 · never

**Who:** the new owner wallet, and the wallet whose own vault the account is.
**When:** a replacement completes, and the wallet whose own vault the account is holds position
tokens.

A replacement moves no position token. The account's position tokens are those held by the
wallet whose own vault the account is (VLT-200). They stay where they are and are held fast:
they are neither moved nor approved by anyone, and that wallet may not ask to free them.
A token another wallet holds is not the account's, even if that wallet once owned the account.
The account's tokens leave only by the move of VLT-457, and only to the owner wallet on record.
Until they move, the new wallet acts on those positions for the account (VLT-455), and every
payout of theirs still goes to the account's vault, under the account's protection.

- **For the mistake:** VLT-M43, warn only. Leaving the tokens in place is intended.
- **Against:** VLT-T37.
- **Watch:** every move of a position token out of the wallet whose own vault a replaced
  account is. Each is a move of VLT-457 and ends at the owner wallet on record at that moment.
- **Tests owed:** the defaults for a never, with a transfer and an approval tried by the
  replaced wallet, by an operator it approved earlier and by a marketplace, and a second
  replacement, after which the tokens of the wallet replaced second are not held fast.

### VLT-455 · rule

**Who:** whoever acts on a position whose holder's account had its owner wallet replaced.
**When:** a step needs the holder's authority.

That authority is given by the owner wallet on record of the holder's own vault, and never by
the replaced wallet. This is the one case in which the key of VLT-185 is not the wallet that
holds the token.
The one who acts pays with its own funds. What the position is owed goes to the holder's
account, and nowhere else. Acting on a position of the account one manages earns no incentive.
Where such a step asks for the Terms (PLT-070), the wallet asked is the one that acts.

- **Tests owed:** the defaults for a rule, with each step of a position tried by the replaced
  wallet and by the new one, and where each payment comes from and goes.

### VLT-456 · never

**Who:** the new owner wallet, the wallet it replaced, and anyone who would fill an offer.
**When:** an account's owner wallet has been replaced.

After its owner wallet is replaced an account opens no new position, takes no deposit and adds no
destination. Servicing an existing loan is not a deposit here (VLT-423). An offer of it that was
open is never filled. The new wallet may cancel it, and what it held is free in the vault again.
Neither wallet changes its terms or its amount, or uses it for any other step. The new wallet
services the account, collects for it and is paid out from it. Its new business is its own account's
(VLT-200).

- **Against:** VLT-T38, VLT-T36.
- **Watch:** every fill against an offer that was open when its account's replacement
  completed, and every position opened or deposit taken for a replaced account. There is none.
- **Tests owed:** the defaults for a never, with a fill, a change and a cancel tried by each
  wallet and by a third party, and a new offer, a new position and a deposit tried for the
  replaced account by each wallet, and a destination added by the new wallet.

### VLT-457 · rule

**Who:** the owner wallet on record of a replaced account.
**When:** it wants the account's position tokens moved to itself.

The move is a loosening change (VLT-410). Only the owner wallet on record asks for it, and
only once a replacement has completed and its cool-down is over.
The owner or any signer may cancel it while it waits.
Once it has waited, anyone may run it, until one further delay later, when it lapses.
A flagged wallet cannot run it, and a flagged owner wallet on record cannot receive (PLT-060).
The tokens go to the owner wallet on record at that moment. Nobody names another place.
It is the account's own owner taking the account's own positions, and asks for no Terms
(PLT-071). A move that lapsed may be asked for again.

- **For the mistake:** VLT-M44, undo. The owner wallet asks again.
- **Tests owed:** the defaults for a rule, with the move run by a third party an instant
  before and after it has waited and it lapses, by a flagged caller, and a second replacement
  while it waits.

### VLT-458 · refusal

**Who:** anyone who asks for, or runs, a move of a replaced account's position tokens.
**When:** the move is asked by anyone but the owner wallet on record, before any replacement,
while the account is locked or in a cool-down, or on an account that was recovered.

The move is refused, and no token moves.
A lock, a further replacement and a clawback each end a move that waits. A move is refused
while the account is locked, whether it has waited or not.
On a recovered account it is refused for good (VLT-630).

- **Refused as:** the move is not open to this caller, or not at this time, with the reason.
- **Refused for:** anyone but owner; owner.
- **For the mistake:** VLT-M45 and VLT-M46, refuse.
- **Tests owed:** the defaults for a refusal, with each case, and a move that had waited when
  the lock was placed.

### VLT-459 · rule

**Who:** the new owner wallet.
**When:** the position tokens have moved to it.

A position that has moved is the new wallet's own. It is covered by that wallet's own
protection, if it has any, and no longer by the replaced account's.
Every surface that offers the move says so before the request (APP owed: the move's warning).

- **Tests owed:** the defaults for a rule, with a payout of a moved position and of one that
  has not moved.

## 5.7 Protection is never required

### VLT-460 · rule

**Who:** a vault's owner.
**When:** the value in an unprotected account grows, by any step.

Protection is offered and never required. No rule of a vault or of the platform refuses a
deposit, a position or any other step because the account is not protected, at any value.
Where a surface asks an owner to choose once the account's value passes a figure, the asking
and its record belong to that surface (APP owed: the protection prompt).

- **Tests owed:** the defaults for a rule, with each step that adds value or opens a position
  taken by an unprotected account at a large value.

## 5.8 The holder lock on position tokens

### VLT-470 · rule

**Who:** the owner of a protected account.
**When:** the owner switches the holder lock on or off.

The holder lock belongs to the position token: while it is on for a holder, that holder's
position tokens are neither moved nor approved, and there is no queue of transfers
(POS owed: the holder lock).
It is a choice of its own: switching protection on does not switch it on. For a protected
account, switching it on applies at once. Switching it off is a loosening change of the
account (VLT-410), and leaves the rest of protection as it is.
A lock of the account holds the tokens whatever this setting says (VLT-421).

- **Tests owed:** the defaults for a rule, with a transfer and an approval tried with the
  setting on, while its switch-off waits, and on a locked account with the setting off.

## Outcome under each condition of the platform (section 5)

A cell names the statement that decides it. "Open" means the condition does not refuse the step.

| Step | Paused | Asset paused | Caller flagged | Screen cannot be read | Terms not current |
| --- | --- | --- | --- | --- | --- |
| A lock | Open (VLT-420) | Open | Open | Open | Open (PLT-071) |
| Every other tightening change, and a cancel | Open (VLT-413) | Open | Open | Open | Open (PLT-071) |
| Asking for, or applying, an unlock | Open (VLT-413) | Open | Open | Open | Open (PLT-071) |
| Asking for, or applying, any other loosening change | PLT-040, VLT-413 | Open | Open | Open | Open (PLT-071) |
| Completing a replacement | PLT-040, VLT-413 | Open | VLT-452, for the new wallet | Open for a wallet never confirmed flagged (PLT-065) | Open (PLT-071) |
| Running a move of position tokens | PLT-040 | Open | PLT-060, for the wallet that receives them and the caller (VLT-457) | Open for a wallet never confirmed flagged (PLT-065) | Open (PLT-071) |

No step of this section moves an asset out of a vault.

## Section 6: a protected account's payouts

The platform's rules (PLT) and sections 1 to 5 apply throughout and are cited by id.
This section states how a protected account pays out: a payout and its queue, its release and
its cancel, co-signing, the room for payouts that wait, and scheduled payments. The recovery
address and the clawback belong to section 7, and the limits on outflow over time, which bind
every account, to section 8.

## 6.1 The payout of a protected account

### VLT-500 · rule

**Who:** the owner of a protected account.
**When:** a payout to the owner's wallet or to a destination is asked.

A payout from a protected account's vault to a wallet is never paid at once, with three exceptions:
a scheduled payment's period (VLT-542), never its setting, which waits the delay (VLT-541); the
escape withdrawal to a recovery address in force (VLT-091); and the clawback (VLT-620). Every other
such payout is queued, and released once the account's delay has passed (VLT-510, VLT-511): the
owner's own withdrawal, on every route that pays a wallet from the vault, and the escape withdrawal
when no recovery address is in force. Each queued payout and each scheduled payment counts against
the account's outflow limits (VLT-054, VLT-703).

- **Tests owed:** the defaults for a rule, with each route of the owner's withdrawal, each of the
  three exceptions, a scheduled payment's setting tried at once, and an escape withdrawal with and
  without a recovery address in force.

### VLT-501 · rule

**Who:** a protected account, and the parties it pays.
**When:** a step pays the owner from outside the vault, or pays another party.

Anything the platform would pay the owner's wallet from outside the vault is paid into the vault
instead, as free balance. What a step owes another party is never queued (VLT-092), wherever it is
paid. The owner's own payout to a destination that is itself protected is queued as any other, and
is paid in that destination's vault (VLT-511). A listing the account posts pays its fee recipients
only the owner's wallet or a destination in force, read again at every fill
(EXT owed: a protected account's listing).

- **Tests owed:** the defaults for a rule, with a payment the platform makes to the owner as a
  non-party, a payment owed to another party into its wallet and into its vault, a payout to a
  protected destination, and a listing whose fee recipient is removed as a destination before a
  fill.

### VLT-502 · rule

**Who:** the owner of a protected account, its signers, and anyone.
**When:** the platform is paused.

Asking a payout stays open in a pause, for it moves nothing out of the vault (VLT-090). So do
cancelling a payout (VLT-512), switching co-signing on, a co-signature, and a change that can only
make a scheduled payment pay less, its pause and its end (VLT-541). Asking for or applying
co-signing off, a scheduled payment's setting or a change that can make it pay more is refused
(PLT-040). A release waits as VLT-511 says, and a period's payment is refused and lapses (VLT-542).
A wait, and the time before a lapse, are read from the clock alone (VLT-413).

- **Tests owed:** the defaults for a rule, with each step of this section taken in a pause, and a
  payout asked in a pause and released when the escape opens.

## 6.2 The payout queue

### VLT-510 · rule

**Who:** the vault of a protected account.
**When:** a payout is queued.

The vault records the payout: the asset and, for an NFT, its id, the amount, the recipient,
and the time from which it may be released. That time is the moment it was asked plus the
account's delay, as VLT-402 measures a wait: a raise since makes it the longer of the two,
and a lowering never shortens it.
The amount leaves the free balance at once and is held for the payout (VLT-014). Nothing else
may spend it, and only its release or its cancel frees it.
A payout to a destination is bound to that destination as it stands in force when queued.

- **Tests owed:** the defaults for a rule, with each kind of asset, a delay raised and lowered
  while a payout waits, a release an instant before and after each of the two times, and a
  spend of the held amount tried by every other step.

### VLT-511 · rule

**Who:** anyone.
**When:** a queued payout's time has come.

Anyone may release it, and receives nothing for it
(KPR owed: the pass that releases payouts and makes scheduled payments). The release pays the
payout's amount, and only that, to its recorded recipient, a protected one in its own vault
(VLT-442). It is released only while the account is not locked, and with any co-signature VLT-520
asks for. A flagged owner, recipient or caller is refused (PLT-060), and what is booked is what
arrived (VLT-070). In a pause it is released at the later of its own time and the opening of the
escape route (VLT-091), to its recorded recipient even while a recovery address is in force: that
address takes only the escape withdrawal itself.

- **Tests owed:** the defaults for a rule, with a release an instant early, by the owner, a signer
  and a stranger, to a protected recipient, under each condition of the platform, by a flagged
  caller and for a flagged owner, a payout asked in a pause released an instant before and after the
  later of its two times, with a recovery address in force, and of a token that arrives short.

### VLT-512 · rule

**Who:** the owner of a protected account, or any of its signers.
**When:** a payout waits.

The owner or any signer may cancel it at once, until it is released, by its own call or by a
signature that anyone relays (VLT-181). This stays open while the platform is paused.
A cancelled payout moves nothing. Its amount is free balance again and counts again as the
owner's own (VLT-115), and the payout can never be released.

- **For the mistake:** VLT-M28, undo. The payout is cancelled and its amount stays in the
  vault, free.
- **Tests owed:** the defaults for a rule, with a cancel by the owner, by each signer, by a
  flagged signer and by a stranger, a relayed signature used twice, a cancel in a pause, and a
  release tried after it.

### VLT-513 · rule

**Who:** the platform and the vault, with the change that ends a payout.
**When:** a protected account is locked, its owner wallet is replaced, a destination is removed,
or the account is clawed back or recovered.

A lock and a completed replacement each cancel every payout that waits, in the change's own
transaction (VLT-184). A removal of a destination cancels every payout that waits for it. The
clawback (VLT-620) and a claim by the recovery address (VLT-644) cancel every one. Each is cancelled
as VLT-512 cancels. The vault reads this from its own record, so a payout queued before such a
change is never released after it: its release cancels it instead. An unlock, or the same
destination added again, never brings one back.

- **Tests owed:** the defaults for a rule, with payouts to the owner and to two destinations, each
  change with the platform's side brought in line afterwards, a payout to a destination queued
  before a replacement and cancelled, not paid, a destination removed and added again, and an
  unlock.

### VLT-514 · never

**Who:** the platform and the vault.
**When:** a queued payout is released.

A queued payout is paid at most once, never before its time, never to anyone but its
recorded recipient, and never more than its amount.
A payout queued before a lock, a replacement or the removal of its destination is never paid.
One asked after an unlock is never cancelled by an earlier lock applied late (VLT-184).
The vault checks each release against its own record before anything moves (VLT-004).

- **Against:** VLT-T40.
- **Watch:** every release against its own payout's queued record only: the same recipient and
  amount, a time at or after its own, and no lock, replacement or removal of its destination
  between them. A payout asked after an unlock is never cancelled by a lock that came before it.
- **Tests owed:** the defaults for a never, with a release tried twice, early, to another
  recipient, for more, and after each change of VLT-513.

### VLT-515 · rule

**Who:** a vault's owner.
**When:** a switch-off of protection has waited while a payout still waits.

The switch-off is applied only once no payout waits: the owner cancels them or lets them be
released. Until then it waits on, and it never holds back another change that is due. A payout asked
after the switch-off has waited keeps it from applying, so it lapses (VLT-411) unless the owner
cancels that payout in time. A payout asked while a switch-off waits is queued as any other, for the
account counts as protected until the switch-off applies (VLT-403).

- **Tests owed:** the defaults for a rule, with a switch-off applied the instant the last payout is
  released and the instant it is cancelled, a payout asked after the switch-off has waited,
  cancelled before the lapse and not, and a switch-off that lapses with a payout still waiting.

### Model: a queued payout

**States:**

- Not asked (start): no payout waits.
- Queued: the owner asked, and the payout waits for its time.
- Released (end): it was paid to its recipient.
- Cancelled (end): the owner or a signer cancelled it, or a change of VLT-513 ended it.

**Steps:**

| From | Step | Who | Guarded by | To |
| --- | --- | --- | --- | --- |
| Not asked | Ask a payout | The owner | VLT-500, VLT-502, VLT-510, VLT-530 | Queued |
| Queued | Co-sign | A signer | VLT-522 | Queued |
| Queued | Release | Anyone | VLT-511, VLT-514, VLT-520 | Released |
| Queued | Release after a lock, a replacement or the removal of its destination | Anyone | VLT-513 | Cancelled |
| Queued | Cancel | The owner or a signer | VLT-512 | Cancelled |
| Queued | End with a lock, a replacement of the owner wallet, the removal of its destination, the clawback or a recovery claim | The platform, with that change | VLT-513 | Cancelled |

**Refusals out of state:**

| Step | Refused by |
| --- | --- |
| Ask a payout | A locked account, VLT-422. A full queue, VLT-530. An address the account may not pay, VLT-031. More than the free balance, VLT-012. A flagged owner or recipient, PLT-060 for flagged owner; flagged destination |
| Co-sign | By anyone but a signer, by the recipient itself, or by a flagged signer, VLT-522 |
| Release | Before its time, or with the account locked, VLT-511. With no co-signature where one is needed, VLT-520. In a pause, before the later of its time and the escape's opening, VLT-511. A flagged owner, recipient or caller, PLT-060 for flagged owner; flagged destination; flagged caller |
| Release after a lock, a replacement or the removal of its destination | Nothing refuses it: the release only cancels, VLT-513 |
| Cancel | By anyone but the owner or a signer, or once released, VLT-512 |
| End with a lock, a replacement of the owner wallet, the removal of its destination, the clawback or a recovery claim | A change applied in part, VLT-184, VLT-513 |

**Dimensions:**

| Dimension | Values | Named by |
| --- | --- | --- |
| The kind of asset | A token; a single NFT; a multi-unit NFT | VLT-510 |
| The recipient | The owner's wallet; a destination that showed control; one that did not; a protected destination | VLT-511, VLT-520 |
| Signers | None; some | VLT-520 |
| Co-signing | Off; in force; ended by the last signer's removal | VLT-521 |
| The account's delay | As when asked; raised since; lowered since | VLT-510 |
| The platform | Running; paused; paused past the escape period | VLT-502, VLT-511 |
| A recovery address | None; in force | VLT-500, VLT-511 |

## 6.3 Co-signing

### VLT-520 · rule

**Who:** anyone who releases a queued payout, and the account's signers.
**When:** the payout is released.

The payout needs one signer's co-signature when, at its release, either holds: the account's
co-signing is in force (VLT-521), or the payout names a destination that has not shown it is
controlled (VLT-441) and the account has a signer.
A payout to the owner's own wallet needs one only by the first.
Whether a payout needs a co-signature, and whether it has one, is one rule: the release
applies it, and the platform reports it for each payout, never from the setting alone.

- **Tests owed:** the defaults for a rule, with each of the two reasons, both and neither,
  each with no signer and with signers, and the report read against the release in each case.

### VLT-521 · rule

**Who:** the owner of a protected account.
**When:** the owner switches co-signing on or off.

The owner switches co-signing on at once, for it only tightens. It cannot be switched on
while the account has no signer.
Switching it off is a loosening change (VLT-410): it waits, any signer may cancel it, and a
lock ends it (VLT-412).
When the account's last signer is removed, co-signing ends for good. A signer added later does
not bring it back: the owner switches it on again. Switching protection off ends it too
(VLT-403).

- **Tests owed:** the defaults for a rule, with a switch-on with no signer, a switch-off
  cancelled by a signer and ended by a lock, the last signer removed while co-signing is in
  force and while its switch-off waits, and a signer added afterwards.

### VLT-522 · rule

**Who:** a signer of a protected account.
**When:** it co-signs a payout.

A co-signature is for one payout. A signer gives it by its own call or by a signature that anyone
relays, bound to that payout (VLT-181). It never co-signs a payout to itself, and a flagged signer's
co-signature is refused (PLT-060). A co-signature counts only if, when the payout is released, the
wallet that gave it is still a signer and is not flagged; while the screen cannot be read it does
not count (PLT-065). A co-signature moves nothing and loosens nothing (VLT-431).

- **Tests owed:** the defaults for a rule, with a co-signature by a stranger, by the
  recipient, by a flagged signer, relayed twice, given for another payout, given by a signer
  removed before the release, given and then its giver flagged before the release, and a release
  while the screen cannot be read.

## 6.4 The room for payouts

### VLT-530 · refusal

**Who:** the owner of a protected account.
**When:** the owner asks a payout while the account's most payouts already wait [PRM-090].

The payout is refused. Nothing moves, and nothing is queued (VLT-053).
The queue never refuses or holds back anything paid into the vault, nor anything the account
owes another party (VLT-092).

- **Refused as:** the queue is full, with its most.
- **Refused for:** owner.
- **Tests owed:** the defaults for a refusal, with the payout that would make one more than
  the most, the same payout after one is released and after one is cancelled, and a repayment
  and a collection arriving while the queue is full.

## 6.5 Scheduled payments

### VLT-540 · rule

**Who:** the owner of a protected account.
**When:** the owner sets a scheduled payment.

A scheduled payment pays a fixed amount of one token, to the owner's wallet or to one
destination in force that has shown it is controlled (VLT-441), once in each period, for a
stated number of periods [PRM-092].
A period is a whole number of days, from [PRM-094] to [PRM-091]. The periods are fixed when it
is set, the first opening no earlier than the setting applies, and it ends after the last.
An account holds no more than its most scheduled payments that have not ended [PRM-093].
Nobody can make one pay more, earlier, more often, or to anyone else.
It is the owner's own record, held by the vault (VLT-180).

- **Tests owed:** the defaults for a rule, with a period at each bound and one outside them,
  the most periods and one more, a first period before the setting applies, a destination in
  force that has not shown it is controlled (refused), and a paused one counted towards the most.

### VLT-541 · rule

**Who:** the owner of a protected account, and its signers.
**When:** a scheduled payment is set, changed or ended.

Setting one is a loosening change (VLT-410): it waits, any signer may cancel it, and it lapses if
not applied in time (VLT-411). Where the account has a signer, one signer must also sign it, with or
without co-signing in force and even to the owner's own wallet. A signer never signs one that pays
its own address, and a signature counts as VLT-522 counts a co-signature, when the setting applies.
A change that can pay more is set the same way: a higher amount, a shorter period, more periods, an
earlier start, another token or destination. Until it applies, the old terms run. A change that can
only pay less applies at once: a lower amount, fewer periods, a pause, a resume to the same or lower
terms, an end. Any signer may end one at once, a flagged one included.

- **For the mistake:** VLT-M52 and VLT-M55, undo: a setting is cancelled while it waits, and
  a live one is lowered or ended at once; VLT-M56, warn only: a raise waits the delay by
  design, and the app says so before the owner asks for it.
- **Tests owed:** the defaults for a rule, with each change that can pay more and each that can only
  pay less, a setting with and without signers, one to the owner's own wallet with co-signing off
  and in force, a signer that signs one paying its own address, a signer removed or flagged before
  the setting applies, a signer that tries to set or raise one, and a resume to higher terms.

### VLT-542 · rule

**Who:** anyone.
**When:** a period of a live scheduled payment is open and unpaid.

Anyone may make the period's payment, and receives nothing for it
(KPR owed: the pass that releases payouts and makes scheduled payments). It pays exactly the amount,
in no queue, from the free balance and never the Ready balance (VLT-320), to the destination, a
protected one in its own vault (VLT-442). If the free balance is short at all, nothing moves. It is
refused while the platform is paused, the account is not protected or is locked, or the owner, the
destination or the caller is flagged (PLT-060). A pause of the token alone does not stop it
(PLT-051). A period that ends unpaid, or while the payment is paused, lapses and is never made up,
and nothing is held for it. The vault checks each payment against its own record first (VLT-004).

- **For the mistake:** VLT-M53, VLT-M54 and VLT-M57, warn only: a payment is all or nothing
  and a lapsed period is never made up, so that nothing is ever held back for one.
- **Tests owed:** the defaults for a rule, with a free balance that covers the amount and one short
  by its smallest part, each condition that stops it, the token paused, two payments tried in one
  period, a period that falls while the payment is paused and is not paid after the resume, and a
  period that lapses before a long pause ends.

### VLT-543 · rule

**Who:** the platform and the vault, with the change that ends a scheduled payment.
**When:** a protected account is locked, its owner wallet is replaced, protection is switched
off, a destination is removed, or the account is clawed back or recovered.

A lock, a completed replacement and a switch-off each end every scheduled payment, waiting, live or
paused, with the platform's side (VLT-184). A removal of a destination ends every one that pays it.
The clawback (VLT-620) and a claim by the recovery address (VLT-644) end them too. The vault reads
this from its own record. Nothing brings one back, not an unlock, the destination added again or a
new owner wallet: the owner sets it again, and it waits again. Before such a change is asked, the
platform reports the scheduled payments it would end and the payouts that wait which it would cancel
(VLT-513).

- **For the mistake:** VLT-M58, warn only: the change must still apply at once, so the report before
  it is asked is the answer.
- **Tests owed:** the defaults for a rule, with each change against a waiting, a live and a
  paused scheduled payment, the report read before each, and a payment tried after each.

### VLT-544 · never

**Who:** the platform and the vault.
**When:** a scheduled payment pays.

A scheduled payment never pays more than its amount in a period, never pays a period twice or
one that lapsed, and never pays anyone but its destination.
It never pays after a change of VLT-543, nor on terms that have not yet waited.

- **Against:** VLT-T41.
- **Watch:** every payment of a scheduled payment against its record: its amount, its
  destination, at most one payment in each period, and no change of VLT-543 since it was set.
- **Tests owed:** the defaults for a never, with a payment tried for more, twice in a period,
  for a lapsed period, to another address, on terms still waiting, and after each change of
  VLT-543.

### VLT-545 · refusal

**Who:** a vault's owner.
**When:** a scheduled payment is set on an account that is not protected, is locked or is in a
replacement's cool-down, or that already holds its most scheduled payments [PRM-093].

The setting is refused. Nothing is set, nothing waits, and nothing moves (VLT-053). A scheduled
payment counts towards the most until it ends, a paused one included (VLT-543). These are four of a
setting's refusals. The others are a pause (PLT-040, VLT-502), a destination or terms outside
VLT-540, and a missing or wrong signature (VLT-541).

- **Refused as:** which of the four holds: the account is not protected; it is locked; it is
  in a replacement's cool-down, with the time it ends; or it holds its most, with the most.
- **Refused for:** owner.
- **For the mistake:** VLT-M59 and VLT-M60, refuse.
- **Tests owed:** the defaults for a refusal, with each of the four, a setting the instant the
  cool-down ends and after an unlock, and one after a scheduled payment ends.

### Model: a scheduled payment

**States:**

- Not set (start): no scheduled payment.
- Waiting: the owner set it, and it has not applied yet.
- Live: it applies, and pays once in each period.
- Paused: the owner paused it, and its periods lapse.
- Ended (end): ended by its owner, a signer or VLT-543, or cancelled, lapsed or past its end.

**Steps:**

| From | Step | Who | Guarded by | To |
| --- | --- | --- | --- | --- |
| Not set | Set | The owner, with a signer's signature where the account has one | VLT-540, VLT-541, VLT-545 | Waiting |
| Waiting | Apply after the wait | The owner | VLT-541 | Live |
| Waiting | Cancel | The owner or a signer | VLT-541 | Ended |
| Waiting | Lapse | Nobody: the clock | VLT-411, VLT-541 | Ended |
| Live | Pay a period | Anyone | VLT-542, VLT-544 | Live |
| Live | Change to pay less | The owner | VLT-541 | Live |
| Live | Ask a change to pay more | The owner, with a signer's signature where the account has one | VLT-541 | Live |
| Live | Apply a change to pay more after its wait | The owner | VLT-411, VLT-541 | Live |
| Live | Pause | The owner | VLT-541 | Paused |
| Paused | Resume to the same or lower terms | The owner | VLT-541 | Live |
| Live | End | The owner or a signer | VLT-541 | Ended |
| Paused | End | The owner or a signer | VLT-541 | Ended |
| Live | The last period passes | Nobody: the clock | VLT-540 | Ended |
| Paused | The last period passes | Nobody: the clock | VLT-540 | Ended |
| Waiting | End with a lock, a replacement, a switch-off, the removal of its destination, the clawback or a recovery claim | The platform, with that change | VLT-543 | Ended |
| Live | End with a lock, a replacement, a switch-off, the removal of its destination, the clawback or a recovery claim | The platform, with that change | VLT-543 | Ended |
| Paused | End with a lock, a replacement, a switch-off, the removal of its destination, the clawback or a recovery claim | The platform, with that change | VLT-543 | Ended |

**Refusals out of state:**

| Step | Refused by |
| --- | --- |
| Set | By anyone but the owner, VLT-410. On an account that is not protected, is locked or is in a replacement's cool-down, or that holds its most, VLT-545. A destination not in force or not shown to be controlled, VLT-540. Without a signer's signature where one is needed, or signed by a signer it pays, VLT-541. A pause, VLT-502 |
| Apply after the wait | Before the wait has passed, or after it lapsed, VLT-411, VLT-541 |
| Cancel | By anyone but the owner or a signer, VLT-541 |
| Lapse | Nothing brings it forward, VLT-411 |
| Pay a period | A period paid or lapsed, a short free balance, the platform's pause, a lock, or a flagged owner, destination or caller, VLT-542 |
| Change to pay less | By anyone but the owner, VLT-541 |
| Ask a change to pay more | As for a setting, VLT-541 |
| Apply a change to pay more after its wait | Before its wait has passed, or after it lapsed, VLT-411, VLT-541 |
| Pause | By anyone but the owner, VLT-541 |
| Resume to the same or lower terms | By anyone but the owner, or to higher terms, which is a change to pay more, VLT-541 |
| End | By anyone but the owner or a signer, VLT-541 |
| The last period passes | Nothing brings it forward, VLT-540 |
| End with a lock, a replacement, a switch-off, the removal of its destination, the clawback or a recovery claim | A change applied in part, VLT-184, VLT-543 |

**Dimensions:**

| Dimension | Values | Named by |
| --- | --- | --- |
| The destination | The owner's wallet; a destination that showed control; one that did not (refused); a protected destination | VLT-540, VLT-542 |
| Signers | None; some | VLT-541 |
| The free balance in a period | Covers the amount; short of it | VLT-542 |
| The platform | Running; paused | VLT-542 |
| The token | Running; paused | VLT-542, PLT-051 |

## Outcome under each condition of the platform (section 6)

A cell names the statement that decides it. "Open" means the condition does not refuse the step.

| Step | Paused | Asset paused | Caller flagged | Payee flagged | Screen cannot be read | Terms not current |
| --- | --- | --- | --- | --- | --- | --- |
| Asking a payout | Open (VLT-502) | Open (PLT-051) | PLT-060 | PLT-060 | PLT-065 | Open (PLT-071) |
| The release of a queued payout | Waits for the escape as well as its time (VLT-511) | Open (PLT-051) | PLT-060, for the owner and the caller (VLT-511). A co-signature whose giver is flagged does not count (VLT-522) | PLT-060 | PLT-065. A needed co-signature does not count (VLT-522) | Open (PLT-071) |
| Cancelling a payout, and switching co-signing on | Open (VLT-502) | Open | Open | Never pays | Open | Open (PLT-071) |
| A co-signature | Open (VLT-502) | Open | Refused (PLT-060, VLT-522) | Never pays | Given, but counts only if the screen answers at the release (VLT-522) | Open (PLT-071) |
| Asking for, or applying, co-signing off | PLT-040, VLT-502 | Open | Open | Never pays | Open | Open (PLT-071) |
| Setting a scheduled payment, or a change that can make it pay more, asked or applied | PLT-040, VLT-502 | Open | PLT-060. A flagged signer's signature does not count (VLT-541) | PLT-060 | PLT-065 | Open (PLT-071) |
| A change that can only pay less, a pause and an end of a scheduled payment | Open (VLT-502) | Open | Open | Never pays | Open | Open (PLT-071) |
| A period's payment | Refused, and the period lapses (VLT-542) | Open (VLT-542, PLT-051) | PLT-060, for the owner and the caller (VLT-542) | PLT-060 (VLT-542) | PLT-065 | Open (PLT-071) |

Asking a payout and every step of 6.3 and 6.5 but a period's payment move nothing out of a vault.

## Section 7: recovery

The platform's rules (PLT) and sections 1 to 6 apply throughout and are cited by id.
This section states a protected account's recovery address, the clawback that pays it, the
account it leaves recovered, the sweep, and the recovery address's own claim. A recovered account
is locked, so what section 5 states of a lock holds for it as well. The limits on outflow over
time belong to section 8.

## 7.1 The recovery address

### VLT-600 · rule

**Who:** a vault's owner, and the address the owner names.
**When:** the owner sets or changes the account's recovery address.

An account has at most one recovery address in force, kept in the vault's own record. Only the owner
sets or changes it. A setting or a change counts only with the named address's own proof that it is
controlled: its own call, or its own signature bound to the network, the vault and this purpose,
which expires and is used once. A first setting comes into force once twice [PRM-095] the account's
delay as it stands when asked has passed; with protection off, twice the lower bound of [PRM-005]. A
change comes into force once [PRM-096] has passed. Each comes into force by its wait alone, with no
further step, and is announced (KPR owed: the alerts of a recovery address). A new setting or change
asked while one waits replaces it, and waits in full from its own ask.

- **For the mistake:** VLT-M62, warn only: a change waits so that a stolen owner key cannot move
  the clawback's payee, and the clawback stays open meanwhile, paying the address in force
  (VLT-624).
- **Tests owed:** the defaults for a rule, with a proof by a call and by a signature, a signature
  for another network, vault or purpose, expired or used again, a first setting with protection on
  and off read an instant before and after its wait, a change read the same way, and a second
  setting and a second change asked while one waits, read when the first one's wait would pass.

### VLT-601 · never

**Who:** a vault's owner, and every party the account names.
**When:** a recovery address, a signer, a nominee or a destination is asked for or applied.

The recovery address, in force or waiting, is never the owner wallet on record, the account's
first owner wallet, a signer, a wallet whose addition as a signer waits, a waiting owner,
or a destination, in force or waiting. It is checked from both sides,
when asked and again when applied: such an address is refused as a recovery address, and such a
signer, nominee or destination is refused while it is the recovery address.

- **Against:** VLT-T42.
- **Watch:** every recovery address against the account's other roles at every step that adds
  either. No address holds two of them.
- **Tests owed:** the defaults for a never, with each role tried as the recovery address, and the
  recovery address, in force and waiting, tried in each role.

### VLT-602 · rule

**Who:** a vault's owner, its signers, a recovered account's recovery address, and the changes
that end a setting.
**When:** a first setting or a change of the recovery address waits.

While it waits it is never paid and it starts nothing. A first setting that waits counts as set for
switching protection on (VLT-400), for nominating a signer (VLT-430) and for the claim's setting
(VLT-640); a signer counts only once an address is in force (VLT-430). The owner or any signer may
cancel it, in a pause too, and on a recovered account so may the recovery address in force, each
step of such a change being announced to it and to the signers (VLT-600). A lock, a completed
replacement, a switch-off of protection, a clawback and a clear (VLT-604) end it, in the change's
own transaction (VLT-184). An account whose first setting is cancelled or ended has no clawback
until one is set again and comes into force.

- **Tests owed:** the defaults for a rule, with a cancel by the owner and by a signer, in a pause,
  each change that ends it, a clear among them, a signer's addition applied while the first
  setting waits, a clawback tried after the first setting was ended, and a change on a recovered
  account cancelled by the recovery address an instant before it comes into force.

### VLT-603 · never

**Who:** the vault.
**When:** a lock, a replacement, a switch-off, a clawback, a cancel or a new ask follows an address
that waits.

An address whose wait has passed is in force, and nothing that follows ends it, even where no
step has yet recorded it as in force. An address that was cancelled or ended, or that a new ask
replaced, never comes into force by the passing of time, and the record of the new ask names the
address it replaced. Which address is in force is read from the vault's own record at each step
that pays it or needs it.

- **Against:** VLT-T42.
- **Watch:** every step that pays a recovery address or needs one in force, against the address
  whose wait last passed and was not ended before it passed.
- **Tests owed:** the defaults for a never, with an address that matures and a lock, a
  replacement, a cancel or a new ask in the next block, a change still waiting at that moment, and
  an ended or replaced setting read after its wait would have passed.

### VLT-604 · rule

**Who:** a vault's owner.
**When:** the owner clears the recovery address.

The recovery address is cleared only while protection is off, which is never while the account
has a signer and never on a recovered account (VLT-630). Switching protection off keeps it
(VLT-403). Clearing applies at once, and also ends a first setting or a change that waits.

- **Tests owed:** the defaults for a rule, with a clear tried with protection on, with a signer
  whose addition waits, after a switch-off, and on a recovered account, and a clear while a first
  setting waits and while a change waits, each read after that wait would have passed.

### VLT-605 · refusal

**Who:** anyone who sets, changes or clears a recovery address.
**When:** it is asked by anyone but the owner, without the address's own proof, for an address
VLT-601 refuses, while the account is locked, or in a pause; or a clear is asked while protection
is on.

The step is refused, and nothing changes. On a recovered account a change is still open, though the
account is locked (VLT-630). A change stays open in a replacement's cool-down. Neither a setting nor
a change is a change of VLT-410: each has its own wait and its own refusals.

- **Refused as:** which holds: not the owner; no proof, or a proof that does not match; an address
  that holds another role, naming it; the account is locked; the platform is paused; or protection
  is on, where a change is open instead.
- **Refused for:** anyone but owner; owner.
- **For the mistake:** VLT-M34, VLT-M61 and VLT-M65, refuse. An address nobody controls never
  shows control, a setting that waits can be cancelled, an address of another role is named, and
  a clear while protection is on points to a change.
- **Tests owed:** the defaults for a refusal, with each case, and a change asked on a recovered
  account and in a cool-down.

## 7.2 The clawback

### VLT-620 · rule

**Who:** the owner, any signer, or the recovery address by its claim.
**When:** a protected account is clawed back.

The owner and any signer may claw the account back, locked or not, by a direct call or by a
signature anyone submits. The recovery address may do so only by a claim the owner allowed, once its
wait has passed (VLT-644). A keeper acting on the owner's linked chat may do so only under a grant
the owner gave for the clawback alone, never under one given for a lock (VLT-420), and a lock does
not end it (KPR owed: the grant for a clawback from the linked chat). Nobody else may. No trigger
names where it pays (VLT-624). It is one step, and once sent it is neither cancelled nor undone.

- **For the mistake:** VLT-M35, bound. It pays only the address the owner proved in advance, and
  its finality is its purpose. No wait is added to the owner's own trigger, for it answers a
  stolen key.
- **Tests owed:** the defaults for a rule, with each trigger by a call and by a signature, on an
  open and on a locked account, and a stranger, a nominee and the recovery address with no claim.

### VLT-621 · rule

**Who:** whoever triggers a clawback.
**When:** a clawback is asked.

It needs protection on and a recovery address in force. It needs no co-signature (VLT-520), no proof
from the address at that moment, and no wait: it passes through no queue, and it is not held by the
outflow limits (VLT-056). It runs while the account is locked, whoever placed
the lock, and in a replacement's cool-down. In a pause it is refused until the escape route opens
(VLT-091), and open from then. A flagged owner or trigger is refused, and so is a flagged recovery
address, the payee (PLT-060). A ban from an adoption does not make the owner flagged here
(VLT-173). While the screen cannot be read, it stays open for a wallet never confirmed flagged
(PLT-065).

- **Tests owed:** the defaults for a rule, with a lock placed by a signer, a cool-down, a pause an
  instant before and after the escape route opens, co-signing in force, each flagged party, the
  vault banned by an adoption, and the screen unreadable.

### VLT-622 · rule

**Who:** the platform and the vault.
**When:** a clawback runs.

The account is locked for good, with every effect of a lock (VLT-421), and recovered (VLT-630). Then
the free balance of each asset the trigger names moves to the recovery address in force, the amounts
of the payouts the lock cancelled and of the Ready balance it returned (VLT-328) included. A
recovery address that is itself a protected account is paid in its own vault (VLT-442). Nothing
under a lien, held for a position, set aside to lend or kept in a reserve moves: what is released
later reaches the vault and is swept (VLT-632). The clawback may be run again for further assets.
Each movement's record (VLT-003) names the trigger: the owner, a signer, the linked chat or a claim.

- **For the mistake:** VLT-M63, warn only: what a lien or a position holds is owed to or held for
  another party, so it moves only once released, and the sweep then carries it on (VLT-632).
- **Tests owed:** the defaults for a rule, with one of each thing a lock ends present, several
  assets with some not named, a payout that waited, a collateral lien, an amount held for a
  position, a protected recovery address, and a second clawback for another asset.

### VLT-623 · refusal

**Who:** anyone who asks for a clawback.
**When:** it is asked by anyone VLT-620 does not name, on an account that is not protected, with
no recovery address in force, in a pause before the escape route opens, or for a flagged owner,
recovery address or trigger.

The clawback is refused, and nothing moves or changes.

- **Refused as:** which holds: not a trigger of this account; not protected; no recovery address
  in force, with the time a waiting one comes into force; paused, with the time the escape route
  opens; or flagged, naming the wallet.
- **Refused for:** anyone but owner, signer, clawback-keeper; owner; signer; clawback-keeper;
  flagged owner; flagged signer; flagged clawback-keeper; flagged recovery-address.
- **For the mistake:** VLT-M66, refuse. The refusal gives the time the escape route opens.
- **Tests owed:** the defaults for a refusal, with each case, and a clawback asked in the block
  in which protection was switched on and a first setting asked.

### VLT-624 · never

**Who:** anyone.
**When:** a step pays a recovery address.

An account's vault pays its recovery address only by the clawback, the sweep (VLT-632) and the
escape withdrawal (VLT-091). Each pays only the address in force at that moment, read from the
vault's own record, never one that waits, never one a caller names and never a flagged one
(PLT-060); the sweep and a claim's run never pay while the screen cannot be read (VLT-632, VLT-644).
Each moves only free balance: nothing a lien owes another party, nothing under a lien and nothing
held for a position (VLT-092).

- **Against:** VLT-T42.
- **Watch:** every payment to a recovery address against the account's record at that moment:
  the address in force and not flagged, a step of this statement, and free balance only.
- **Tests owed:** the defaults for a never, with a change of address waiting at the clawback,
  the sweep and the escape, a flagged recovery address, the screen unreadable at a sweep and at a
  claim's run, and each kind of amount that is not free.

## 7.3 A recovered account

### VLT-630 · rule

**Who:** a recovered account, its owner wallet on record and its signers.
**When:** the account has been clawed back once.

The account is recovered for good. It is locked and its lock never lifts: an unlock and switching
protection off are each refused as recovered (VLT-403). It opens nothing new (VLT-422, VLT-633). Its
loans are serviced and settle as on any locked account (VLT-423), and what they pay the owner
reaches the vault and is swept on (VLT-632). Only a setting that applies the account's own funds to
its own loan, at terms the loan fixed, keeps running; every other standing permission has ended and
never returns (VLT-425). The holder of its position tokens acts on those positions for it (VLT-185),
after a replacement the owner of VLT-455. A change of its recovery address stays open (VLT-605), and
the address in force may cancel it (VLT-602).

- **For the mistake:** VLT-M64, refuse. The refusal says the account is recovered for good.
- **Tests owed:** the defaults for a rule, with an unlock and a switch-off tried, a new position, a
  fill of its open offer, a repayment and a collection on each side, a setting of each kind run
  after the clawback, a change of address and its cancel by the recovery address.

### VLT-631 · rule

**Who:** anyone, and the holders of a recovered account's positions.
**When:** a recovered account holds position tokens, open offers or amounts set aside to lend.

Its position tokens, those held by the wallet whose own vault it is (VLT-200), stay where they are.
A transfer, a sale and a handover of them are each refused, read from the account's own record
whatever the token's holder lock says (POS owed: a recovered account's tokens) (EXT owed: a
recovered account's sale or handover), and a replacement's move of them is refused (VLT-458),
whichever of the two came first. Anyone may cancel its open offers and release what it set aside to
lend, with no wait, into its own vault only (OFR owed: a recovered account's offer) (MKT owed: a
recovered account's lending slot). That release is open to a flagged caller, for nothing leaves the
account.

- **For the mistake:** VLT-M71, refuse.
- **Tests owed:** the defaults for a rule, with each move of a token tried after the holder lock
  is lifted, replaced then recovered and recovered then replaced, and a release by a stranger and
  by a flagged caller.

### VLT-632 · rule

**Who:** anyone.
**When:** a recovered account's vault holds a free balance.

Anyone may move the free balance of an asset from a recovered account's vault to its recovery
address in force, and receives nothing for it (KPR owed: the pass that releases and sweeps a
recovered account). The sweep moves only free balance, only from a recovered account, only to the
address its own record names. With nothing free it is refused. In a pause it is refused until the
escape route opens. A flagged owner, recovery address or caller is refused (PLT-060), and so is
every sweep while the screen cannot be read. A ban from an adoption does not make the owner flagged
here (VLT-173). A protected recovery address is paid in its own vault, and if that account is
recovered too, its own sweep moves the amount on. Its record (VLT-003) names the caller.

- **For the mistake:** VLT-M70, warn only: a protected account is paid in its own vault, as every
  payout to it is (VLT-442), so the recovery address keeps its own protection.
- **Tests owed:** the defaults for a rule, with a sweep by a stranger, with nothing free, from an
  account that is not recovered, in a pause, with the screen unreadable, with a flagged owner, a
  flagged recovery address and a flagged caller, a vault banned by an adoption, and on to a
  recovered recovery address.

### VLT-633 · never

**Who:** anyone.
**When:** an account has been recovered.

A recovered account is never unlocked, never left unprotected, and never opens a position: its
Auto-lend slot never fills, its offers, a buy offer included, are never filled, and none of its
positions is taken over in the instant market or sold. Its position tokens never leave it, whichever
wallet acts and in whichever order a replacement and the clawback came. Only the platform's own
retirement of a token at the end of its loan takes one from it (PLT-060). Neither its owner wallet
on record nor a replaced one is ever paid from it.

- **Against:** VLT-T43.
- **Watch:** every step on a recovered account: no unlock, no switch-off, no new position, no
  fill, takeover or sale, no token leaving but by retirement, and no payment to an owner wallet.
- **Tests owed:** the defaults for a never, with each step tried by each wallet and by a stranger,
  in both orders of a replacement and the clawback, a fill of its Auto-lend slot and of its buy
  offer, a takeover in the instant market and a sale of its loan.

## 7.4 The recovery address's claim

### VLT-640 · rule

**Who:** a vault's owner.
**When:** the owner sets whether the recovery address may claim the account, and its wait.

It is off unless the owner switches it on. Only the owner switches it on and sets its wait, within
its bounds [PRM-097], with protection on and a recovery address set. Switching it on and shortening
the wait are loosening changes (VLT-410). Switching it off and lengthening the wait apply at once,
also while locked and in a pause. Switching protection off switches it off, and switching protection
on again leaves it off. On a recovered account it never changes. Every surface that offers it
states, as read, whether alerts are sent on that network (APP owed: the claim's warning).

- **For the mistake:** VLT-M36, refuse. A wait outside its bounds is refused.
- **Tests owed:** the defaults for a rule, with each change of the setting, a wait at and beyond
  each bound, a switch-on cancelled by a signer, and protection switched off and on again.

### VLT-641 · rule

**Who:** the recovery address in force.
**When:** it asks to claim the account.

Only the recovery address in force asks, by its own call or signature, while the claim is on. It
is refused while a claim is open, while a change of the address waits, within [PRM-099] of a
claim's cancel or end (VLT-643), in a pause, and on a recovered account; it is open on a locked
account. The claim records who asked, when, the time from which it may run (the request plus the
wait then in force) and its lapse, [PRM-098] after that. A later change of the wait moves neither.
An open claim holds nothing back (KPR owed: the alerts of a recovery claim).

- **For the mistake:** VLT-M72, warn only: the lapse never moves, so that no claim stays runnable
  past the window it was asked with; the claim's warning tells the recovery address so (VLT-640).
- **Tests owed:** the defaults for a rule, with a request by the owner, a signer, a stranger, a
  waiting address and the address in force, on a locked account, and a withdrawal, a loan and a
  change of settings made while a claim is open.

### VLT-642 · rule

**Who:** the owner, any signer, and the steps that end a claim.
**When:** a claim is open.

The owner or any signer may cancel it at any moment before it runs, after its wait has passed too,
while the account is locked and in a pause, by a direct call or by a signature anyone submits. A
signed cancel names the claim, so one signed earlier or for another claim never ends it. A lock, a
replacement, a clawback and switching the claim off each end it, and so does every write to the
account's protection that the owner's own key sends in that call.

- **For the mistake:** VLT-M67, warn only: a claim is for an owner who can no longer act, so it
  never waits on the owner's answer; the owner or any signer may cancel it until it runs, and
  every surface that offers it states whether alerts are sent (VLT-640).
- **Tests owed:** the defaults for a rule, with a cancel by each party before and after the wait,
  locked and paused, a signed cancel for an earlier claim, and each step that ends it.

### VLT-643 · rule

**Who:** the vault.
**When:** something happens to an account while a claim is open.

Only VLT-642's steps end a claim. An owner's write that someone else submits ends one only where
ending it is the write's meaning. A signer's other writes, a step anyone may call that brings an
earlier change into force, the linked chat's hold and every use of the platform end none. After a
cancel or an end, the recovery address may ask again once [PRM-099] has passed. A claim lapses at
its lapse time, and is void when its asker is no longer the address in force; after either it may
ask again at once.

- **For the mistake:** VLT-M68, warn only: a claim ends only by a step meant to end it, so that
  nothing another party causes or submits ends it unseen.
- **Tests owed:** the defaults for a rule, with each step that ends none, an owner's signed write
  submitted after the claim opened, a request an instant before and after the pause, a lapse, and
  a change of address that comes into force.

### VLT-644 · rule

**Who:** the recovery address that asked.
**When:** a claim's wait has passed.

Only the recovery address that asked runs it, while it is the address in force, from the claim's run
time until its lapse. The run is refused while a change of the address waits, in a pause, while the
screen cannot be read, and until [PRM-100] after the recovery window of the network's latest
sequencer outage ends (PLT-090), where the network reports one; it is refused when that cannot be
read. The lapse never moves. What runs is the clawback (VLT-621, VLT-622), its record naming a
claim, and the account is recovered.

- **For the mistake:** VLT-M69, refuse. The refusal names which holds, with the run time or the
  lapse.
- **Tests owed:** the defaults for a rule, with a run an instant before the wait passes and after
  the lapse, by another caller, with a change waiting, in a pause, an instant before and after the
  wait after an outage, with the outage unreadable, and with the screen unreadable.

### VLT-645 · never

**Who:** anyone.
**When:** a recovery claim is open.

A claim never runs before its wait has passed, after its lapse, by any caller but the recovery
address that asked, while a change of the address waits, in a pause, or once it was cancelled or
ended. An open claim never holds back, freezes or delays anything on the account.

- **Against:** VLT-T44.
- **Watch:** every run against its claim's record: the asker, still in force, inside its window,
  no change waiting, no pause, and no cancel or end since the request.
- **Tests owed:** the defaults for a never, with each case, and every step of the account taken
  while a claim is open.

### Model: a recovery address

**States:**

- None (start): the account has no recovery address set.
- Waiting: a first setting waits, and no address is in force.
- In force: an address is in force, and no change of it waits.
- Changing: an address is in force, and a change of it waits.
- Gone (end): a first setting was cancelled or ended, or a clear ended the address and what waited.

**Steps:**

| From | Step | Who | Guarded by | To |
| --- | --- | --- | --- | --- |
| None | Set | The owner, with the address's proof | VLT-600, VLT-601, VLT-605 | Waiting |
| Waiting | Set | The owner, with the new address's proof | VLT-600, VLT-601, VLT-603, VLT-605 | Waiting |
| Waiting | Come into force | Nobody: the clock | VLT-600, VLT-603 | In force |
| Waiting | Cancel | The owner or a signer | VLT-602 | Gone |
| Waiting | End with a lock, a replacement or a switch-off | The vault, with the change | VLT-602 | Gone |
| In force | Ask a change | The owner, with the new address's proof | VLT-600, VLT-601, VLT-605 | Changing |
| Changing | Ask a change | The owner, with the new address's proof | VLT-600, VLT-601, VLT-603, VLT-605 | Changing |
| Changing | Come into force | Nobody: the clock | VLT-600, VLT-603 | In force |
| Changing | Cancel | The owner or a signer; on a recovered account also the recovery address | VLT-602 | In force |
| Changing | End with a lock, a replacement, a switch-off or a clawback | The vault, with the change | VLT-602 | In force |
| In force | Clear | The owner | VLT-604, VLT-605 | Gone |
| Waiting | Clear | The owner | VLT-602, VLT-604, VLT-605 | Gone |
| Changing | Clear | The owner | VLT-602, VLT-604, VLT-605 | Gone |

**Refusals out of state:**

| Step | Refused by |
| --- | --- |
| Set | By anyone but the owner, without the proof, an address of another role, locked or paused, VLT-605 |
| Come into force | A setting that was cancelled or ended, VLT-603 |
| Cancel | By anyone but the owner, a signer or, on a recovered account, the recovery address, or with nothing waiting, VLT-602 |
| End with a lock, a replacement or a switch-off | A change applied in part, VLT-184 |
| Ask a change | As for a setting, VLT-605. Open on a recovered account, VLT-630 |
| End with a lock, a replacement, a switch-off or a clawback | A change applied in part, VLT-184 |
| Clear | While protection is on, or on a recovered account, VLT-604, VLT-605 |

**Dimensions:**

| Dimension | Values | Named by |
| --- | --- | --- |
| Protection | Off; on | VLT-600, VLT-604 |
| The account | Open; locked; in a cool-down; recovered | VLT-605, VLT-630 |
| The proof | A call; a signature; none; another network, vault or purpose; expired; used | VLT-600 |
| The address | A wallet; a contract wallet; a protected account | VLT-600, VLT-622 |
| The account's delay | As when asked; raised since; lowered since | VLT-600 |

### Model: a recovery claim

**States:**

- Not open (start): no claim is open.
- Waiting: the recovery address asked, and the wait has not passed.
- Due: the wait has passed, and the claim has not lapsed.
- Run (end): the recovery address ran it, and the account is recovered.
- Cancelled (end): the owner or a signer cancelled it, or a step of VLT-642 ended it.
- Void (end): it lapsed, or its asker is no longer the recovery address in force.

**Steps:**

| From | Step | Who | Guarded by | To |
| --- | --- | --- | --- | --- |
| Not open | Ask | The recovery address in force | VLT-640, VLT-641 | Waiting |
| Waiting | The wait passes | Nobody: the clock | VLT-641 | Due |
| Waiting | Cancel | The owner or a signer | VLT-642 | Cancelled |
| Due | Cancel | The owner or a signer | VLT-642 | Cancelled |
| Waiting | End with a lock, a replacement, a clawback, a switch-off or an owner's call | The vault, with that step | VLT-642, VLT-643 | Cancelled |
| Due | End with a lock, a replacement, a clawback, a switch-off or an owner's call | The vault, with that step | VLT-642, VLT-643 | Cancelled |
| Waiting | A change of the address comes into force | Nobody: the clock | VLT-643 | Void |
| Due | A change of the address comes into force | Nobody: the clock | VLT-643 | Void |
| Due | Run | The recovery address that asked | VLT-644, VLT-645 | Run |
| Due | Lapse | Nobody: the clock | VLT-641, VLT-643 | Void |

**Refusals out of state:**

| Step | Refused by |
| --- | --- |
| Ask | The claim off, a claim open, a change waiting, within the pause after an end, in a pause, a recovered account, or not the address in force, VLT-641 |
| The wait passes | Nothing refuses it: the clock alone, VLT-641 |
| Cancel | By anyone but the owner or a signer, or a signed cancel naming another claim, VLT-642 |
| End with a lock, a replacement, a clawback, a switch-off or an owner's call | A change applied in part, VLT-184 |
| A change of the address comes into force | Nothing refuses it: the claim is void, VLT-643 |
| Run | Before the wait, after the lapse, by another caller, with a change waiting, in a pause, with the screen unreadable, or after an outage, VLT-644 |
| Lapse | Nothing refuses it: the clock alone, VLT-641, VLT-643 |

**Dimensions:**

| Dimension | Values | Named by |
| --- | --- | --- |
| The account | Open; locked; replaced; in a cool-down | VLT-641, VLT-642 |
| The owner's write | Its own call; its signature sent by another | VLT-642, VLT-643 |
| The wait | As asked; changed since | VLT-641 |
| The platform | Running; paused; inside the wait after an outage | VLT-644 |
| The network | Reports its sequencer; does not | VLT-644 |

## Outcome under each condition of the platform (section 7)

A cell names the statement that decides it. "Open" means the condition does not refuse the step.

| Step | Paused | Asset paused | Caller flagged | Payee flagged | Screen cannot be read | Terms not current | Sequencer was down |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Setting, changing or clearing a recovery address | PLT-040 (VLT-605) | Open | Open. The clawback screens (VLT-621) | Never pays | Open | Open (PLT-071) | Open |
| Cancelling a setting or a change | Open (VLT-602) | Open | Open | Never pays | Open | Open (PLT-071) | Open |
| The clawback | Refused until the escape route opens (VLT-621) | Open (PLT-051) | PLT-060, for the owner, the trigger and the caller (VLT-621, PLT-066) | PLT-060 (VLT-621) | Open for a wallet never confirmed flagged (PLT-065, VLT-621) | Open (PLT-071) | Open |
| The sweep | Refused until the escape route opens (VLT-632) | Open (PLT-051) | PLT-060, for the owner and the caller (VLT-632) | PLT-060 (VLT-624, VLT-632) | Refused while the screen cannot be read (VLT-632) | Open (PLT-071) | Open |
| Releasing a recovered account's offers and amounts set aside to lend | PLT-040 | Open | Open: nothing leaves the account (VLT-631) | Never pays a wallet | Open | Open (PLT-071) | Open |
| Switching the claim on, or shortening its wait | PLT-040 (VLT-410) | Open | Open | Never pays | Open | Open (PLT-071) | Open |
| Switching the claim off, lengthening its wait, and a cancel | Open (VLT-640, VLT-642) | Open | Open | Never pays | Open | Open (PLT-071) | Open |
| Asking a claim | PLT-040 (VLT-641) | Open | Open. The run screens (VLT-644) | Never pays | Open | Open (PLT-071) | Open |
| Running a claim | Refused (VLT-644) | Open (PLT-051) | PLT-060 (VLT-621) | PLT-060 (VLT-621) | Refused while the screen cannot be read (VLT-644) | Open (PLT-071) | Refused until the wait after the outage (VLT-644) |

Only the clawback, a claim's run and the sweep move an asset out of a vault in this section.

## Section 8: limits on outflow over time

The platform's rules (PLT) and sections 1 to 7 apply throughout and are cited by id.
Section 1 states the withdrawal limit (VLT-054 to VLT-059) and a vault's own settings of it
(VLT-094 to VLT-098). This section states the rest: the queue a held withdrawal waits in, its
release, its count and its cancel, the lock for every account, the platform's room and what it
counts, the two lines that check the limit, where its settings live, and a change of the unit.

## 8.1 A held withdrawal

### VLT-700 · rule

**Who:** a vault's owner.
**When:** the withdrawal limit holds a withdrawal (VLT-054, VLT-055).

It waits in the vault's one queue, which also holds a protected account's payouts (VLT-510).
Its row names the asset, its token id, the amount, the recipient, why it waits, and the time
from which it may be released. For a protected account that time is the later of the
account's delay and the withdrawal delay.
What the row asks for stays in the vault and is held for it, as a queued payout is.

- **Tests owed:** the defaults for a rule, with each reason it waits, and a protected account
  with each of the two waits the later.

### VLT-701 · refusal

**Who:** a vault's owner.
**When:** the owner asks a withdrawal the limit would hold while the vault's most rows
[PRM-090] already wait.

The withdrawal is refused. Nothing moves, and nothing is queued (VLT-053).
A full queue never refuses or holds back anything paid into the vault, nor anything the
account owes another party.
A protected account's payouts count toward the same most (VLT-530).

- **Refused as:** the queue is full, with its most.
- **Refused for:** owner.
- **Tests owed:** the defaults for a refusal, on an account with protection off and on, the
  same withdrawal after a row is released and after one is cancelled, and a repayment arriving
  while the queue is full.

### VLT-702 · rule

**Who:** anyone.
**When:** a held withdrawal's time has come.

Anyone may release it (KPR owed: the pass that releases payouts and makes scheduled payments).
The release checks again that the price is vouched for where the asset has one (VLT-057), and
that the vault's room and the platform's room allow it; where a room is short it pays what the
rooms allow, and the row keeps the rest with its time (VLT-055). A flagged recipient is refused
and the row stays (PLT-060); a row whose recipient the vault's record no longer allows is
cancelled by its release, as VLT-513 states. In a pause it is released at the later of its time
and the escape route's opening (VLT-091), as the escape withdrawal is: whole, counted, and
waiting for no room and no price (VLT-093). A locked vault releases nothing (VLT-710).

- **Tests owed:** the defaults for a rule, with a flagged recipient, a recipient the vault's
  record no longer allows, a price not vouched for, each room short in turn, a release by a
  stranger, and one in a pause before and after the escape route opens, with a room short and
  no price vouched for.

### VLT-703 · rule

**Who:** the platform and the vault.
**When:** a withdrawal is counted toward the limit's window [PRM-109].

A withdrawal paid at once counts when it pays. A held one counts as waiting while it waits
(VLT-054), and toward the window when it is released, however long it waited.
It counts at the larger of its value when it was held and its value when released, and a part
released counts that share of both. Released with no price vouched for, it counts as VLT-093 states.
A withdrawal stays counted for the whole window and at most one hour longer, never shorter.
A cancel ends what still waits, which then counts for nothing; a part already released stays
counted.

- **Tests owed:** the defaults for a rule, with a large held withdrawal released after the
  window and a small one asked straight after it, a price that rose and one that fell while it
  waited, a release in parts, a cancel, and a withdrawal read at each end of its window.

### VLT-704 · never

**Who:** anyone.
**When:** a withdrawal is held by the limit.

No step releases a held withdrawal before its time, pays it to another recipient, pays more
than its row has left, or pays it twice. No step changes a held row's recipient or asset, or
raises its amount.
A row's time is set when it is held. A later change of a setting (the withdrawal delay, a
protected account's delay) never brings it earlier, though a raise of the account's delay
makes it later (VLT-510). A change of the vault's code keeps every row, its time and recipient.
Nothing waives the wait: not the owner, a signer, governance, the pause wallet, a keeper or a
change of code.

- **Against:** VLT-T49.
- **Watch:** every release is at or after its row's time as set when it was held, to its
  row's recipient, for no more than the row had left.
- **Tests owed:** the defaults for a never, with a release asked by each of those parties
  before the time, each delay shortened after a row is held, the account's delay raised after
  one is held, and a change of the vault's code while rows wait.

### VLT-705 · rule

**Who:** a vault's owner, or any of its signers.
**When:** a held withdrawal waits.

The owner or a signer may cancel it at once, in a pause too.
What it still held is free balance again and counts for nothing. A part already released stays
counted (VLT-703).

- **Tests owed:** the defaults for a rule, with a cancel by a signer, in a pause, and after a
  release in part.

### Model: a withdrawal held by the limit

**States:**

- Not asked (start): no withdrawal of this row waits.
- Held: the row waits, in whole or for what a release in part left.
- Released (end): all of it was paid to its recipient.
- Cancelled (end): by the owner or a signer, by a lock, or by its release to a recipient gone.

**Steps:**

| From | Step | Who | Guarded by | To |
| --- | --- | --- | --- | --- |
| Not asked | Ask a withdrawal the limit holds | The owner | VLT-054, VLT-055, VLT-700, VLT-701 | Held |
| Held | Release in part, a room being short | Anyone | VLT-055, VLT-702, VLT-704 | Held |
| Held | Release the rest | Anyone | VLT-702, VLT-704 | Released |
| Held | Cancel | The owner or a signer | VLT-705 | Cancelled |
| Held | Release, its recipient no longer allowed | Anyone | VLT-513, VLT-702 | Cancelled |
| Held | End with a lock | The platform, with the lock | VLT-710 | Cancelled |

**Refusals out of state:**

| Step | Refused by |
| --- | --- |
| Ask a withdrawal the limit holds | A full queue, VLT-701. A locked vault, VLT-710. More than the free balance, VLT-012. A flagged owner or recipient, PLT-060 for flagged owner; flagged destination |
| Release in part, a room being short | Before its time, VLT-704. A price not vouched for, VLT-057. A flagged recipient, PLT-060 for flagged destination. A locked vault, or a pause before the escape opens, VLT-702 |
| Release the rest | As a release in part, VLT-702, VLT-704 |
| Release, its recipient no longer allowed | Before its time, VLT-704. A locked vault, VLT-702 |
| Cancel | By anyone but the owner or a signer, or once released, VLT-705 |
| End with a lock | A lock applied in part, VLT-184 |

**Dimensions:**

| Dimension | Values | Named by |
| --- | --- | --- |
| Why it waits | The withdrawal delay; a room short; both | VLT-054, VLT-055 |
| The asset | A token with a price; a token with none; an NFT | VLT-057 |
| Protection | Off; on | VLT-700 |
| The platform | Running; paused; paused past the escape period | VLT-702 |

## 8.2 A lock, for every account

### VLT-710 · rule

**Who:** a vault's owner, any of its signers, or a keeper the owner approved for locking only.
**When:** a vault whose protection is off is locked, or asked to unlock.

Every vault may be locked, protection on or off, as VLT-420 states; a keeper's lock counts only
while the owner's approval stands. A lock ends every held withdrawal (VLT-705's cancel, made by
the lock) and every payout that waits (VLT-513). While locked, no withdrawal to a wallet is
asked or released, the escape withdrawal included (VLT-422).
With protection off, an unlock is asked by the owner and applies once the withdrawal delay
[PRM-108] in force when it was asked has passed, never a shorter one set later. The owner or a
signer may cancel it meanwhile, and a lock placed again ends it. The vault takes a signed lock
directly, naming the vault and the chain, so a fault in the platform cannot refuse one.

- **Tests owed:** the defaults for a rule, on an account with protection off: a lock by each of
  the three, a keeper's lock after its approval is withdrawn, a held withdrawal ended by it, an
  unlock applied an instant before and after the delay, the delay shortened after an unlock is
  asked, an unlock cancelled, a lock sent to the vault directly, a signed lock for another vault
  or another chain, a signed lock used again, and the escape withdrawal while locked.

## 8.3 The platform's room

### VLT-720 · rule

**Who:** the platform.
**When:** an asset leaves for a wallet, the treasury or an incentive.

The platform's room for an asset [PRM-112] counts every withdrawal to a wallet, from every
vault, and every treasury and incentive movement. It holds only withdrawals.
A treasury or incentive movement is counted and completes, and never waits for a price: with
none vouched for it empties the room for that asset.
A swap leg, a marketplace leg and a loan for one transaction (VLT-043), each back in the vault
within its transaction as the vault's own records show (VLT-730), are not counted.

- **Tests owed:** the defaults for a rule, with a treasury movement past the room, one with no
  price vouched for, and a liquidation's swap leg larger than the room.

### VLT-721 · rule

**Who:** the platform.
**When:** the platform's room holds a withdrawal.

Each hold is published with the asset, the amount, its row and the room left.
The room never pauses the platform (VLT-058). Holding that lasts is one of the signals the
pause watcher reads, and any pause is the watcher's own bounded step
(KPR owed: the pause watcher).

- **Tests owed:** the defaults for a rule, with a hold read from its record alone.

## 8.4 Two lines

### VLT-730 · rule

**Who:** the platform, then the vault.
**When:** a withdrawal to a wallet is measured against the limit.

The limit is checked twice, as every movement is (VLT-004): by the platform, and by the vault
on its own records. The vault keeps its own window, its own rooms and its own queue, and reads
the limit's settings from their own record (VLT-740), never from the platform's.
The vault decides on its own records whether a movement goes uncounted (VLT-720), and only when
it is back in the vault within the same transaction. The platform's label alone never makes it
uncounted. A fault in either line alone never lets a withdrawal skip its wait, pass more than
the other line's room, or be paid to another recipient.

- **Tests owed:** the defaults for a rule, with each line made to pass alone, a leg the platform
  labels as returning that does not come back within the transaction, and one that comes back
  in a later transaction.

## 8.5 The settings

### VLT-740 · rule

**Who:** governance.
**When:** the limit's settings are read or changed.

The limit's settings are kept in their own record, which only governance changes, within the
bounds of VLT-059. No step of the platform writes them, and both lines read them there.
Governance may add, for one asset, a room counted in that asset's own units beside its room in
the unit of account. It binds whether or not the asset has a price, and it only tightens.
A token with no price and no such room has no room: its liens bound it, and it counts nothing
toward the threshold (VLT-057).

- **Tests owed:** the defaults for a rule, with a room in an asset's own units on a token with
  a price and on one with none, and a step of the platform that tries to write a setting.

## 8.6 A change of the unit

### VLT-750 · rule

**Who:** a vault's owner, and governance.
**When:** the unit of account changes (PRC-402).

The limit's settings convert at the change's rate, as every figure in the unit does: a change
of unit never sets them anew (PRC-404).
Every room in the unit starts again empty at the change and refills from then.
Until the window [PRM-109] and one hour more have passed since the change, and no row valued in
the old unit waits, every withdrawal of an asset that has a price is held, never refused.
A row valued in the old unit is valued again in the new one when it is released.

- **Tests owed:** the defaults for a rule, with a withdrawal asked an instant before and after
  the change, a row of the old unit released after it, a room in an asset's own units and the
  NFT count across the change, and an escape withdrawal across it.

## Outcome under each condition of the platform (section 8)

A cell names the statement that decides it. "Open" means the condition does not refuse the step.

| Step | Paused | Asset paused | Caller flagged | Screen cannot be read | Terms not current |
| --- | --- | --- | --- | --- | --- |
| Cancelling a held withdrawal | Open (VLT-705) | Open | Open | Open | Open (PLT-071) |
| A lock, protection off | Open (VLT-413, VLT-710) | Open | Open | Open | Open (PLT-071) |
| Asking for, cancelling or applying an unlock, protection off | Open (VLT-413, VLT-710) | Open | Open | Open | Open (PLT-071) |

Only the release of a held withdrawal moves an asset out of a vault in this section, and its
outcomes are section 1's for the release of a queued payout.
