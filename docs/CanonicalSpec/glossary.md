# Glossary

The words the statements use for who acts, and for the conditions a step may meet.
A word has one meaning here, and a statement uses these words and no others for it.
The three lists below are closed: the folder check refuses a party, a qualifier or a condition
that is not in them. They were drawn from the statements of this folder, and never from code.
The product's own words are in [`wording.json`](wording.json). The other terms of the
specification are entered here as the domains that need them are.

## How the lists are read

**"Refused for:" on a refusal** names the parties the step is refused for.

- An entry is `<short name>` or `<qualifier> <short name>`. Entries are separated by semicolons.
- Each entry owes a test of its own. Its key is the entry with spaces as hyphens, so
  `flagged owner` is `flagged-owner`.
- "anyone" as the sole entry marks a refusal that is the same for every caller. It owes one
  test for each state, with no split by party.
- "anyone but A, B" stands for every party whose "Role on" is that of A, the first party it
  names, with the waiting and former forms its "Used with" allows, and a stranger, less the
  parties it names. A party named after A is only left out: its own "Role on" adds none.
  Other entries may sit beside it. They add parties the list leaves out, in every state or in
  some, such as a pause or a lock.
- A refusal that many steps cite lists the parties of all of them. A lifecycle's refusal row
  scopes it to the parties of its own step by naming them after the id, in the same form:
  "PLT-060 for flagged owner; flagged destination". That step then owes a test for those
  parties alone. A row that names none owes one for each party of the list.
  A party that no citing row names still owes one test, on a step of its own.

**"Each other kind of caller" on an authority statement** is every party with a role on the same
thing ("Role on") as the party its "Held by" names, less that party, and a stranger. When that
party is a lender or a borrower, it is also less the side it holds and less the holder.
A caller and a sender are never other callers of their own.

**"Holds through:" on an always possible statement** names the conditions the statement holds
through.

- An entry is a condition's short name. Each owes one test and one path.
- A condition that the statement's "Except under" names for every step is left out.
- A condition that it names for some steps stays, with the step that holds through it in
  brackets, and its test takes that step.
- A condition that cannot arise for the step is left out.
- A condition here is one of the platform or of another model, and never a state of the
  statement's own model.

**"Where | Cannot be | Ruled out by"** names the places where a party cannot exist.

- A place is a model's state ("a vault: Locked"), a state and one step from it, or the id of a
  refusal that no model cites.
- At that place, each party the row names owes no test of a refusal: one would show the place,
  and not the party.
- Each row owes one test instead: that none of its parties can be brought into being there.
  The statement the row cites first owes it.
- A row cites the statements that rule its parties out. Each party must rule out at least one
  test, or the check refuses the row.

The check also refuses three uses of a word:

- "guardian", unless the same statement has already named the guard's guardian or the
  register's guardian;
- "waiting signer", for which the word is "nominee";
- "caller" with no qualifier, since every wallet that sends a step is one.

## Parties

| Short name | Party | Role on | Means |
| --- | --- | --- | --- |
| owner | a vault's owner | account | The wallet on record as a vault's owner: its first owner, or after a replacement the wallet that replaced it (VLT-452). "Owner wallet in force" and "owner wallet on record" both mean it |
| signer | a signer | account | A wallet that counts as a signer of a protected account (VLT-430) |
| nominee | a nominee | account | A wallet whose addition as a signer waits, before it counts (VLT-430) |
| destination | a destination | account | A wallet in force on a protected account's list of destinations for payouts |
| recovery-address | the recovery address | account | The recovery address in force for a protected account (VLT-600) |
| lock-keeper | a keeper approved for locking | account | A wallet the owner approved to lock the account and to do nothing else (VLT-420) |
| clawback-keeper | a keeper granted the clawback | account | A wallet acting on the owner's linked chat under a grant the owner gave for the clawback alone (VLT-620) |
| holder | a position's holder | position | Whoever holds a position's token |
| lender | the lender | position | Whoever holds a loan's lender position |
| borrower | the borrower | position | Whoever holds a loan's borrower position |
| seller | a seller | position | The wallet that sold a lender's position, as the sale's terms record it (VLT-044). At the moment of the sale it is the leaving holder |
| incoming-lender | an incoming lender | position | The lender a position moves to, a buyer of a lender's position included (VLT-133 to VLT-135, PLT-070) |
| leaving-holder | a leaving holder | position | The holder a position moves away from (VLT-133 to VLT-135) |
| filler | whoever fills a signed offer | position | Whoever fills an owner's signed offer (VLT-322, VLT-333) |
| liquidator | a liquidator | loan | Whoever starts a position's liquidation or buys at it. PLT-003 pays one who is no party to the position |
| matcher | a matcher | loan | Whoever matches two offers. PLT-003 pays one who is no party to the positions |
| inviter | an inviter | loan | The wallet that invited a loan's borrower (PLT-003) |
| integrator | an integrator | loan | The wallet a loan names as its integrator. Its part of the loan's opening fee is paid into a vault (PLT-003) |
| caller | a caller | any | The wallet that sends a step's transaction, whatever else it holds (PLT-060, PLT-066). Used only with a qualifier |
| sender | a sender | any | Whoever sends an asset to the platform's, a vault's or a listing-locker's address (PLT-100, VLT-160, VLT-353) |
| platform | the platform | platform | The platform acting by its own step (VLT-101) |
| genuine-vault | a genuine vault | platform | A vault the platform made, acting as a caller (VLT-101, VLT-133, VLT-161) |
| listing-locker | a listing-locker | platform | A listing's own listing-locker, acting as a caller (VLT-161) |
| backstop | the backstop | platform | The backstop's vault (VLT-143, VLT-144) |
| keeper | the keeper | platform | The wallet governance names as the platform's keeper (PRC-528). A wallet with no role that runs a step anyone may run is a stranger |
| governance | governance | platform | Whoever governs the platform, by its own rules. Who that is, the authority rules state when they are entered |
| pauser | the pauser | platform | The role that may cancel a waiting change of the vault code (VLT-222), revoke a version in a pause (VLT-224), cancel a replacement (PRC-312), cancel a correction (PRC-362) and narrow the lowest tier allowed in a basket (VLT-179) |
| deployer | the deployer | platform | The wallet that wires a deployment, once (PRC-302) |
| guard-owner | the guard's owner | price guard | The owner of the price guard |
| guard-guardian | the guard's guardian | price guard | The guardian of the price guard |
| register-owner | the register's owner | register | The owner of the register of feeds (PRC-220) |
| register-proposer | the register's proposer | register | The register's proposer of entries (PRC-220) |
| register-guardian | the register's guardian | register | The guardian of the register of feeds (PRC-220) |
| record-owner | the record's owner | record | The owner of the record that names the guard in force (PRC-301) |
| stranger | a stranger | any | A wallet that holds none of the roles above but caller and sender for what it acts on |

## Party qualifiers

| Qualifier | Used with | Means |
| --- | --- | --- |
| flagged | any party | The sanctions screen flags it (PLT-060); a flag from a second screen alone counts only as PLT-067 states |
| not-current | any party | It is not current on the Terms |
| waiting | owner, destination, recovery-address | Its role waits and is not yet in force. A waiting signer is a nominee |
| first | owner | It is the account's first owner wallet, whose own vault the account is (VLT-200) |
| former | owner, signer, destination, recovery-address | It held the role once and holds it no more |
| protected | destination, recovery-address | It is itself a protected account |
| other | genuine-vault, listing-locker | One other than the statement's own: another vault, or another vault's listing-locker (VLT-161, VLT-353) |

The states of an account (locked, recovered, in a cool-down) and of the screen (a wallet never
confirmed flagged, PLT-065) are conditions, not qualifiers.

## Conditions

| Short name | Condition | Means |
| --- | --- | --- |
| running | running | The platform runs with no pause of any kind |
| paused | the platform's pause | The platform is paused (PLT-040) |
| asset-paused | an asset's pause | An asset of the step is paused (PLT-050) |
| outage-window | the window after an outage | The window after a sequencer outage, where the network reports one (PLT-090) |
| price-not-vouched | a price not vouched for | The guard gives a price it does not vouch for (PLT-080) |
| no-price | no price | The guard gives no price for an asset of the step (PLT-080) |
| protected | protection | The account is protected (VLT-400) |
| locked | a lock | The account is locked (VLT-420) |
| cool-down | a cool-down | The account is in a replacement's cool-down (VLT-453) |
| recovered | a recovery | The account was recovered (VLT-630) |
| lien-split | a split lien | The loan's lien is split (VLT-155) |
| flagged-party | a flagged party | Another party to the position is flagged (PLT-060) |
| flagged-caller | a flagged caller | The wallet that sends the step is flagged (PLT-060, PLT-066) |
| screen-unreadable | a screen that cannot be read | The network's sanctions screen is set and cannot be read (PLT-065) |
| terms-not-current | Terms not current | The wallet that acts is not current on the Terms (PLT-070, PLT-071) |

"Holds through:" reads only this table, and "Refused for:" reads only the parties. So the
condition "flagged-caller" and the party "flagged caller" are two entries of two lists.

## Where a party cannot exist

| Where | Cannot be | Ruled out by |
| --- | --- | --- |
| a vault: Locked | nominee; waiting destination; waiting recovery-address | A lock refuses adding a signer or a destination, and setting or changing the recovery address, and ends any such change that waits (VLT-410, VLT-412, VLT-414, VLT-605) |
| a vault: Recovered | nominee; waiting destination | A recovered account stays locked for good (VLT-630), with every effect of a lock (VLT-622). A lock refuses adding a signer or a destination, and ends any such change that waits (VLT-410, VLT-412) |
| a recovery address: In force, Clear | signer; nominee; waiting destination | A clear runs only while protection is off (VLT-604). Switching it off leaves no signer and ends every change of a signer or a destination that waits, and only a protected account adds either (VLT-403, VLT-412, VLT-430, VLT-440) |
| a recovery address: In force, Clear | destination; waiting owner | A clear runs only while protection is off (VLT-604). Switching it off leaves no destination and ends a replacement of the owner wallet that waits, and only a protected account adds a destination or has its owner wallet replaced (VLT-403, VLT-440, VLT-450) |
| a recovery address: In force, Clear | waiting recovery-address | While the address is in force, no change of it waits: one that waits is the state Changing (VLT-604, VLT-600) |
| a recovery address: None, Set | recovery-address; waiting recovery-address | No address is set yet, in force or waiting (VLT-600) |
| a recovery address: Waiting, Set | recovery-address | While a first setting waits, no address is in force (VLT-600) |
| a recovery address: In force, Ask a change | waiting recovery-address | While the address is in force, no change of it waits: one that waits is the state Changing (VLT-600) |
| a recovery address: Waiting, Clear | signer; nominee; waiting destination | A clear runs only while protection is off (VLT-604). Switching it off leaves no signer and ends every change of a signer or a destination that waits, and only a protected account adds either (VLT-403, VLT-412, VLT-430, VLT-440) |
| a recovery address: Waiting, Clear | destination; waiting owner | A clear runs only while protection is off (VLT-604). Switching it off leaves no destination and ends a replacement of the owner wallet that waits, and only a protected account adds a destination or has its owner wallet replaced (VLT-403, VLT-440, VLT-450) |
| a recovery address: Waiting, Clear | recovery-address | While a first setting waits, no address is in force (VLT-604, VLT-600) |
| a recovery address: Changing, Clear | signer; nominee; waiting destination | A clear runs only while protection is off (VLT-604). Switching it off leaves no signer and ends every change of a signer or a destination that waits, and only a protected account adds either (VLT-403, VLT-412, VLT-430, VLT-440) |
| a recovery address: Changing, Clear | destination; waiting owner | A clear runs only while protection is off (VLT-604). Switching it off leaves no destination and ends a replacement of the owner wallet that waits, and only a protected account adds a destination or has its owner wallet replaced (VLT-403, VLT-440, VLT-450) |
| VLT-458 | destination; waiting destination | A replacement removes every destination and ends every change that waits, and the account adds none after it (VLT-452, VLT-456). The move is asked only on a replaced account (VLT-457) |

A recovered account is in the state Recovered, not Locked: a change of its recovery address may
wait there (VLT-630).

## What waits

A party that appears only in a line owed to the exit rules enters with those rules, a buyer of
listed collateral among them (PLT-071).
The treasury and the reserve are payees only (VLT-019, VLT-039). Each enters when a refusal
names it.

## Terms

The other terms of the specification, each with the statement that sets its meaning.

| Term | Meaning |
| --- | --- |
| basket | A loan's collateral of two or three assets under one lien (VLT-164) |

## Record

The owner approved the parties, the qualifiers and the conditions on 2026-11-29 at 09:31 UTC,
with the changes of words they brought to statements of this folder. Those changes are listed
in the record of each domain.

The owner approved, on 2026-12-09 at 03:28 UTC, that a place where a party cannot exist is named
in this glossary with the statements that rule it out, and that the catalogue then owes one test
for each row in place of a refusal's test for each such party. The rows were raised by the tests
of the vault's refusals.
The rows for a recovered account, and for a destination and a waiting owner at a clear of the
recovery address, follow from two changes the owner approved on 2026-12-09 at 04:19 UTC: the
clawback from Recovered in the model "a vault", and VLT-403's switch-off that leaves no
destination and ends a waiting replacement.
The rows for a first setting or a change that waits, and for a clear from either, follow from the
two changes to the model "a recovery address" the owner approved on 2026-12-09 at 08:07 UTC: a
clear ends what waits, and a new ask while one waits replaces it.

The owner approved the term "basket", with VLT-164, on 2026-12-14 at 16:15 UTC.
The owner approved that the pauser may narrow the lowest tier allowed in a basket, with VLT-179,
on 2026-12-21 at 00:52 UTC.
