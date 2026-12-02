# Standard lending classes and their line — design

**Status:** owner decisions of 2026-12-02. Card #4163. Built before the baseline tag, under its own switch. Design first, no code yet. Reaches a chain by fresh deploy.
**Amended 2026-12-02 (owner decision): the classes are defined on the market link, not on floating rates.** Floating-rate loans are not adopted for now, and their parts on main are removed (#4173, #4174, #4175). A loan from a class is a fixed-rate loan whose rate is set at the fill: the reference's term average plus the class's margin step (4.1, 4.5a). Everything the classes need is on main; they no longer wait for floating loans or for the make-room handover, which is not built.
**Related:** `LendingBalanceDesign.md` (#3811), `InstantMarketDesign.md`, `MarketLinkedRateLimitsDesign.md` section 4 and `TermAverageAndLinkGuardsDesign.md` (the market link and the term average), `OutsideVenueHoldingDesign.md`, `FlashLendingDesign.md`, cards #4160 (the order for slots outside the classes and the fairness report), #4161 (the keeper), #4162 (the holder setup screen).

## 1. The question

Lenders at the same rate should take turns, the money that has waited longest lent first. An order kept only by the platform's own app and keeper is optional for everyone else: any router or keeper may pass a lender over, and a report can only show it afterwards. Can the contract keep the order itself, in bounded work?

For slots in general it cannot. Whether a slot serves a request depends on that slot's own term, loan-to-value limit, rate, smallest fill and room, so proving that no earlier-waiting slot would have served is a walk over every slot at the rate. This design keeps the order on chain for slots that have been made alike.

## 2. The rule

1. **A standard class** is fixed by four things: the lending asset, the collateral asset, the base term (7 or 30 days) and a margin step from a short list. Everything else a slot could vary is fixed by the class (section 4.1). So every member accepts every borrow in the class, and two members differ only in how much money is free and how much room is left.
2. **Each class keeps a line** of its members, in the order they joined.
3. **A fill names the class and an amount, never a lender.** The contract lends from the member at the head, until that member's money or room is used, then from the next.
4. **A member that cannot lend is taken out of the line where it stands**; one that only cannot lend this request, or not yet, is passed over and keeps its place. At most three such looks in one fill.
5. **A member joins at the back** when its slot is set, when its owner adds money, and when money returns to a balance that was out of the line. A member that was taken out and can lend again for any other reason is put at the back by a step anyone may run.
6. **No route that chooses a lender may name a standard slot.** An instant borrow, the keeper's match of a waiting request, a takeover and a loan's continuation with another lender all take the head.
7. **Price is not ordered by the contract.** The borrower pays it, so the borrower takes the cheapest class that has money.
   - **Inside a class the price is one figure for everyone**: the reference's term average for the class's base term plus the class's margin step, read at the fill and fixed for that term. No member can ask more or accept less.
8. **Outside the classes nothing changes.** Slots with their own terms and all offers stay chosen by the router, under the order and the report of #4160. The earlier decision against an on-chain order is set aside for standard classes only (owner, 2026-12-02).

## 3. What exists today that this builds on

| Part | Where | Used for |
| --- | --- | --- |
| One lending balance per lender and lending asset, with one increase writer and one decrease writer | `LibEncumbrance.lienLendingBalance` / `unlienLendingBalance`, `LendingBalanceFacet` | The money a member has free; the place the waiting-since time is written |
| A slot's terms and the one rule for whether a slot is live | `LenderIntentFacet`, `LibIntentFill.requireSlotLive`, `admitFill` | What a class fixes; the head's check |
| Up to 8 slots per owner and pair | `MAX_INTENT_SLOTS` | A standard slot is one of them |
| The instant market's fill executor and its source kinds | `InstantFillFacet.fillInstant`, `InstantSource.kind` | A new source kind, "class" |
| The slot ledger host | `MarketLedgerFacet` | Declared, Available and Lent stay written there, unchanged |
| The roll of a repaid loan and the re-commit of held payments | `LenderIntentFacet.rollIntentLoan`, `recommitHeldToIntent` (keeper-backed) | Two of the routes by which money returns to a balance. The others are the owner's own add, money brought back from an outside venue (`OutsideVenueHoldingDesign.md`, which is the same lending balance and moves nobody) and a released bid of a rate auction; every one passes the balance's increase writer |
| The takeover at face value | `InstantTakeoverFacet` | Its target becomes the head |
| The market link: the linked rate of a slot, the term average, the warning band, the match rate | `RateLinkFacet`, `RateReference` (#3635 part A, #3713) | The class's rate |

## 4. The design

### 4.1 What a class fixes

A slot is a member of a class only if its terms are exactly the class's:

| Slot term | In a standard class |
| --- | --- |
| Rate | fixed at the fill: the reference's term average for the class's base term plus the class's margin step (4.5a). The slot's lowest and highest rate are both that figure, so a match has one rate to land on. No typed rate of the member's own |
| Longest term | the class's base term |
| Loan-to-value limit | the network's limit for the collateral's tier; no own limit |
| Smallest fill | the class minimum (a setting per lending asset) |
| Interest | by time |
| Part repayment | accepted |
| Calm-price check | on |
| Named-keeper restriction | none |
| Instant fills and takeover consents | both given: joining a class includes receiving a loan in a handover at face value (owner, 2026-12-02) |
| Largest exposure | the member's own |
| Lend-until date | the member's own |
| Renewal consent | the member's own (it concerns only that member's own loans) |
| Any other term a slot carries, now or added later | one value held by the class, the same for every member |

**A member cannot differ from the class in anything a request is tested against.** The setter of a standard slot takes the class's four parts and the three settings that are the member's own, and nothing else. A standard slot stores the class it belongs to and those three settings; every other term is **read from the class as it stands at each fill, join and head check**, never from a copy taken when the slot was set. So there is no field through which two members of one class could accept different requests, and a change to a class setting (the class minimum, the tier's loan-to-value limit) reaches every member at once, with nothing to update per member. After the class minimum is raised, a member whose balance or room is below the new figure meets the removal ground of 4.2 where it stands; after it is lowered, every member serves the smaller request. The three own settings decide only whether a member can lend at all (4.2), never which request it accepts. A term added to slots later is fixed by the class unless this table is amended to name it as the member's own. Setting a standard slot's terms to anything else removes it from the class and its line in the same step.

### 4.2 The line

A doubly linked list per class, with a head and a tail, keyed by member (owner). One entry per member and class.

- **Join.** Appended at the tail. A member already in the line is not moved when money returns to its balance (4.3 point 3).
- **Setting the slot again sends the entry to the back.** A standard slot's owner may set it again to change what is the member's own (the largest exposure, the lend-until date, the renewal consent). Every set restarts the slot's minimum age, as it does for any slot, and moves the entry to the tail in the same step. So a member whose terms are young is young at the back, and nobody keeps a place while changing what stands in it.
- **Leave by the owner.** Cancelling the slot or taking it out of the class unlinks the entry, in constant work.
- **Leave at the head.** A fill that reaches a member that cannot lend unlinks it. The grounds for removal are the lasting ones, each a single read: the slot is inactive, its owner may not open a commitment or is flagged, its lending balance is below the class minimum, its room is below the class minimum, or its lend-until date does not fit the term.
- **Passed over, never removed.** Two grounds are passing or belong to one request only, so the member keeps its place and the walk goes to the next: the slot's terms are still inside the minimum age every slot waits before its first fill (a member that has just joined), and the member is the borrower of this very request (the self-trade rule; other borrowers still reach it). `clearClassLine` removes neither.
- **At most three looks past the head** in one fill, removals and members passed over together. A fourth ends the fill with a named refusal that carries the class. A permissionless step, `clearClassLine(class, n)`, removes members that meet a removal ground from the head, up to a bound per call. It is backed by a keeper pass, and the standard classes are not switched on for a network while that pass is unarmed there (a row of the launch check).
- **Leave by the owner's withdrawal.** A withdrawal that takes the lending balance below the class minimum unlinks the member from every line it stands in, in the same step (at most 8). So a member cannot join with money, take the money out and leave an empty entry behind.
- **A fill does not move a member that still has money and room.** The head is served until it is used up, so the member that waited longest is lent in full before the next.
- **A member used up by a fill is unlinked by that fill.**

### 4.3 Joining at the back

A member joins the back of every class it belongs to in the lending asset when:

1. its slot is set as standard, for the first time or again (that class only): a set by the owner always sends the entry to the back (4.2);
2. its owner adds to the lending balance, **whether or not it is in the line**: an owner's own addition always sends the entry to the back, so a small old entry cannot be topped up into an old place;
3. money returns to the balance by any route other than the owner's own addition, **and the member is out of the line**. A member still in the line keeps its place. The routes are the roll of a repaid loan, the re-commit of held payments, the proceeds of a takeover and a released bid of a rate auction. The rule is written against the balance's increase writer, so a route added later is covered without a change here.
   - **Money held in an outside venue counts as the member's money throughout** (`OutsideVenueHoldingDesign.md` 4.6): placing it, bringing it back and a return for a fill move no entry and are not an arrival. The figure a line reads for "free money" is the fillable figure of that design.

4. anyone runs `rejoinClassLine(member, class)` for a member that is out of the line and can lend again. The step makes the test a join makes (the slot is active and standard, its owner may open a commitment, the balance and the room are each at or above the class minimum, the lend-until date fits the base term) and appends the member at the tail. It does nothing for a member already in the line, so it can move nobody, and it is refused by name for one that still meets a removal ground. This is the one route back for a member whose ability to lend returned without money arriving: its room was used up and a loan of the slot was then repaid, taken over or closed, which releases the room and writes nothing to a line; or its owner was flagged or locked and no longer is. It is constant work, has its row in the permissionless-steps ledger, and is run by the same keeper pass that clears lines, which reads the members taken out from the line's events. The owner may run it too.

None of these is a close-out path: a repayment, a default, a liquidation or a claim writes nothing to a line. A lender belongs to at most **8 standard classes per lending asset**, so every join is bounded.

**Stated residual.** A member whose room came back without money arriving is out of the line until the step of point 4 runs, so it rejoins later than the moment it could lend again, by the keeper's cadence at most where the pass is armed. The cost falls on that member only, and the classes are not switched on for a network while the pass is unarmed there (4.2).

**Stated residual.** Money that returns to a balance still in a line shares that balance's place. It did not wait as long as the money beside it. The alternative, moving the entry back on every return, would let a borrower who owes a lender send that lender to the back by repaying a little, and would put a write per class on each return.

### 4.4 One balance behind several lines

One lending balance backs every slot of its owner on the asset. A fill through one class can leave the member short in another class, where it still stands in line. Nothing is written to the other lines at that moment. When another line reaches the member, the head check finds it cannot lend and removes it (4.2). When money returns, it rejoins at the back (4.3 point 3); when only its room returns, the step of 4.3 point 4 puts it there. So the work is always on the fill or the join that needs it, and always bounded.

### 4.5 The routes

- **Instant borrow.** `InstantSource` gains a kind "class", carrying the class's four parts. The executor walks the head of that class for the amount still wanted. A request's source list may mix class sources, custom slots and offers. Naming a standard slot through the slot kind is refused by name.
- **The borrower's own entry.** A borrower who also stands in the class it borrows from is passed over, without being removed, in an instant borrow and in the keeper's match alike (4.2).
- **Sources per request.** Each member lent from is one loan and counts against the request's source bound, as a slot does today. With a bound of 2, a request meets at most two heads, takes what they have and requests the rest again. Small heads clear quickly, because being lent from removes them.
- **The keeper's match of a waiting borrower request** (`matchIntent`) names the class when the lender side is standard, and the contract takes the head.
- **Takeover.** A loan opened from a standard class is handed to the head of that same class, at face value and at the loan's own rate, which does not change. The head is checked as a takeover checks a slot today (it must admit the loan as if opened now), so the loan's rate must be at or above the class's rate of that moment. Where the market has risen since the fill, no head takes the loan, and its lender waits for the due date, at most one base term, or cashes out. A head that meets a removal ground of 4.2 is removed, as in a fill. A head that only cannot take this loan is passed over without being removed, because a member that cannot take one loan may still lend to the next borrower. At most three looks. Where no head can take it, nothing is forced, as today.
- **Continuation with another lender (`InstantMarketDesign.md` 6.1).** The renewal entry takes an optional incoming slot today, chosen by the caller. It may take a class in its place. The class's lending asset, collateral asset and base term are the loan's. Its margin step is the caller's choice, exactly as the choice of a slot is today, and the loan continues at that class's rate of that moment (4.5a), which must be under the ceiling of that moment and the borrower's limit. The contract takes the head: it must pass the as-new test at the class's rate and may not be the borrower. The walk is the handover's, with the same removals, the same passing over and the same three looks. Where no head can take the loan the step is refused by name and the loan keeps its due date, so the caller may name another class or a slot with its own terms. A standard slot named through the slot argument is refused. A loan opened outside the classes may continue into a class where it fits the class's table as a new loan would, because the alternative is that the borrower's loan ends.
  - **The loan's own lender** keeps the first place it has today: its renewal is tried first in the same call. For a loan opened from a class that renewal is the one of 4.5a, at the class's rate of that moment. Beyond that it has no place in a class but its place in the line. Where it is the head of the class named, the loan stays with it at that class's rate and no principal moves.
  - **Stated limit, unchanged from 6.1.** Among the classes under the ceiling the caller chooses, and the keeper's policy is the cheapest class with money. The line removes the choice of lender inside a class; it does not choose the class.
- **Renewal with the same lender** chooses nobody. For a loan opened from a class its rate is set again (4.5a).
- **Flash loans** do not use the line. Which consenting lenders a flash loan draws from stays the borrower's choice, and the fairness report of #4160 covers it (owner, 2026-12-02).

### 4.5a The class's rate, and how it follows the market

A class's rate at a moment is **the reference's term average for the class's base term plus the class's margin step**, floored at zero. It is the linked rate of `MarketLinkedRateLimitsDesign.md` 4.1 with the step as the margin, read through the one host that applies the reference to fixed rates. A loan from a class is an ordinary fixed-rate loan: its rate is written at the fill and does not move during its term.

- **At a fill** the loan opens at the class's rate of that moment. The borrower's request carries the highest rate they accept, as every request does; a class whose rate is above it is refused for that request by name, and no member is looked at.
- **At a renewal with the same lender**, where both renewal consents stand, the loan is extended one base term and its rate is set to the class's rate of that moment, whether that is above or below the rate of the ending term. So a loan with a 7-day base term is priced again every week, and one with a 30-day base term every 30 days. The new rate goes through the interest ledger by the in-place extension, as the continuation with another lender already sets a rate.
  - It is never above the borrower's highest rate. Where the class's rate is above that limit the renewal does not happen, for a reason on the borrower's side, and the loan keeps its due date.
  - Both sides agreed to this when they chose the class: the member by joining it, the borrower by borrowing from it with "no end date". The review and the setup screen say so in words: "the rate is set again at each renewal, at the market average plus this margin".
- **While the reference cannot be used** (`MarketLinkedRateLimitsDesign.md` 4.2) a class opens no loan and takes no loan in a takeover or a continuation; the refusal names the class and the reason, and no member is removed or passed over for it. A same-lender renewal that falls due in that time runs at the loan's unchanged rate for one more base term. The alternative is that a fault in the reference ends a borrower's loan.
- **The warning band** (`TermAverageAndLinkGuardsDesign.md` 6.4) applies to a class's rate as it applies to any fixed rate, on the rate of that moment. A margin is fixed and the average moves, so a step that is inside the band when it is admitted can be outside it later; nothing here relies on a check made when the step was admitted.
  - **An instant borrow** is a taker step: the class fill's actual rate is checked, and where it is outside the band the fill is refused unless the borrower's call carries the acknowledgement it already has for every fill. A class refused for that reason is refused by name, with no member looked at.
  - **Setting a standard slot** is a write of a rate: the class's rate of that moment is checked, and where it is outside the band the set needs the member's acknowledgement.
  - **The keeper's match, a takeover, a continuation and a renewal** ask for no flag, as a third party's match asks for none today: the borrower's side is covered by the highest rate the borrower set, which was checked when it was set, and the member's by the check at the set.
  - **Stated residual.** Between a member's set and a later fill the class's rate can move outside the band without a new prompt to the member, exactly as a linked slot's can. The lender's page shows the class's rate now and marks it when it is outside the band.
- **A loan opened outside the classes** keeps the renewal rule it has today (the same rate, while both sides' limits accept it), unless it continued into a class (4.5), from which point it is a class loan.

**Stated limit.** Between two renewals the rate does not move. A lender in a 30-day class who wants the market's rate sooner is in the wrong class; the 7-day class is the one that follows the market closely. The app shows, beside each class, how often its rate is set again.

### 4.6 The waiting-since time (step 1, built first)

One time per lender and lending asset, stored beside the lending balance and written only by the balance's increase writer:

- money that arrives moves the time forward in proportion to the amount (`new = (old × balanceBefore + now × added) / (balanceBefore + added)`, rounded toward later); into an empty balance it is `now`;
- a draw and a withdrawal do not move it;
- money that left the balance and comes back without having been lent (a released bid of a rate auction) returns with the time it left with, not as money that has just arrived.

It is stated in the balance events and in the fill event of every slot fill, standard or not. For slots outside the classes it is the order the app and the keeper follow and the figure the fairness report measures against (#4160). Inside a class the line decides, and the time is a fact shown to the lender.

### 4.7 Stalling a line

A member must hold the class minimum in free money and in room to join, and a withdrawal below it takes the member out (4.2). A member at the head that can lend is lent from, which is what its owner asked for. So an entry that cannot lend arises in three ways only: the member's money was lent through another class, its owner became unable to lend (flagged, locked), or its lend-until date came near. The first costs real lending; none is free to produce in bulk.

**Stated residual.** There is no bound on how many members of one line can be in that state at once, so the work to clear a line grows with the line: each clearing call removes up to 16, a line with more needs more calls, and a borrower's fill is refused by name until the head can lend. The delay is the keeper's cadence times the calls needed, and whoever clears pays the gas. An attacker who wants to cause it must lend real money through another class for every entry, and gains nothing from the delay. A fill's own gas stays bounded whatever the line holds, by the three looks.

A member passed over for young terms holds a place for one minimum age (seconds) and no longer. The only way to become young again is to set the slot again, and that sends the entry to the back (4.2). So members that set their slots again and again stand behind every member that did not, and a fill reaches those first. A line made only of such members lends nothing, which is what an empty class does, and costs them their own lending. A young member can stand ahead of an older one only where the older one went to the back after it (its owner added money, or its money returned), and then for at most one minimum age. A borrower passed over as its own lender delays only itself.

### 4.8 Switches and limits

| Setting | Default | Range |
| --- | --- | --- |
| Standard classes | their own switch, off in the contract until a deployment's configuration switches it on. A class works only for a lending asset the network's rate reference covers | on or off |
| Margin steps | a list per network, at most 8 | each a margin the market link admits |
| Class minimum | per lending asset | above the asset's dust floor |
| Looks past the head in one fill (removals and members passed over) | 3 | not a setting |
| Standard classes per lender and lending asset | 8 | not a setting |
| Bound of the clearing step per call | 16 | not a setting |

Removing a margin step from the list closes its classes to new members and new fills; members leave by their own action, and their open loans are untouched.

### 4.9 Screens

- **The holder setup (#4162)** sets a standard slot: the holder picks a margin from the steps, the collateral and the base term, with nothing pre-selected, and sees the tier's loan-to-value limit, the class's rate now with its source and time, that the rate of each loan is fixed for its term and set again at each renewal, that joining includes receiving a loan in a takeover at face value, the place in line and the time waited.
- **A lender's page** shows, per class, the place in line and the money ahead of it, as facts with their read time. Before the lender adds money or changes the slot's settings, the page says that either sends the entry to the back of the line. A member that is out of the line is shown as out, with the reason it was taken out, and the page offers the step that puts it back once it can lend again.
- **The depth view (#4147)** shows the money waiting per class.

## 5. Tests the build owes

1. Two members join in order; a fill takes the first in full before the second.
2. A fill larger than the head takes the head and then the next, as two loans, within the source bound.
3. A head with money but no room, a flagged owner, a locked owner, a balance below the class minimum and a lend-until date that does not fit are each removed, and the fill proceeds to the next.
3a. A head whose terms are too young is passed over and keeps its place; `clearClassLine` does not remove it; once its terms have aged it is lent from first. A borrower at the head of the class it borrows from is passed over and keeps its place, in an instant borrow and in the keeper's match, and the next borrower is lent from it.
3b. A withdrawal that takes a balance below the class minimum unlinks the member from every line; one that leaves the minimum does not.
3c. Four members at the head set their slots again, in turn and for several rounds: each goes to the back at its set, a fifth member that never set again is lent from within the three looks every time, and no member is both young and ahead of a member that joined before its last set.
4. Four members in a row that cannot lend or are passed over: the fill is refused by name. Twenty members that meet a removal ground: one `clearClassLine` call removes 16, a second the rest, and the fill then succeeds.
5. A member in two classes is used up through the first; the second line removes it only when it reaches it.
6. Money returning by the roll, by the re-commit, by a takeover's proceeds and by a released auction bid rejoins a member that was out of the line at the back, and does not move one still in it. Placing money in an outside venue, bringing it back and a return for a fill move no entry.
6a. A member taken out for want of room while its balance stays above the class minimum: a takeover of one of its loans, and separately a repayment with "lend again what comes back" off, release the room and write nothing to a line; `rejoinClassLine` then puts the member at the back. The step does nothing for a member in the line, is refused for a member that still meets a removal ground and for a slot that is not standard, and anyone may call it.
7. An owner's own addition sends an entry in the line to the back, and so does setting the slot again.
8. A standard slot named through the slot kind is refused on every route: instant borrow, the keeper's match, a takeover and the continuation with another lender.
9. A standard slot's terms equal the class's in every row of 4.1 whatever the caller passes, apart from the three own settings, and follow a change of a class setting without a call per member: after the class minimum is lowered a member set before the change serves a request at the new minimum, and after it is raised a member below it is removed at the head; changing a standard slot's terms to its own removes it from its line.
10. A takeover goes to the head; a head that cannot take the loan is passed over and keeps its place, and one that meets a removal ground is removed. A class loan whose rate is below the class's rate of that moment is taken by no head.
10a. Continuation with another lender into a class, tested apart from the same-lender renewal and from the takeover: the head takes the loan at the class's rate of that moment; a class whose rate is above the ceiling of that moment or the borrower's limit is refused; a head that fails the as-new test is passed over and keeps its place; a head that is the borrower is passed over; four heads that cannot take it refuse the step by name and the due date is unchanged; the loan's own lender at the head keeps the loan with no principal moved; a loan opened from a slot with its own terms continues into a class it fits and is refused for one it does not; the same-lender renewal still runs first.
10b. The class's rate (4.5a): a fill opens at the term average plus the step, and two fills of one class in one block carry the same rate whoever the member is; a request whose highest rate is below the class's rate is refused by name with no member looked at; a same-lender renewal sets the rate to the class's rate of that moment, once with the market higher and once lower; a renewal whose new rate would pass the borrower's limit does not happen and the due date is unchanged; with the reference unavailable a class fill, a takeover into the class and a continuation into it are refused by name with no removal, and a same-lender renewal runs at the unchanged rate; with the average moved so that the class's rate is outside the warning band, an instant borrow from the class without the acknowledgement is refused by name with no member looked at and one with it fills, setting a standard slot needs the member's acknowledgement, and the keeper's match and a renewal ask for none; a loan opened outside the classes renews at its own rate.
11. A ninth standard class for one lender and asset is refused.
12. The waiting-since time: an arrival into an empty balance, a proportional arrival, a draw, a withdrawal; and its value in the fill event.
13. No repayment, default, liquidation or claim writes to a line (asserted by storage diff on each close-out route).
14. With the classes' switch off, a class source and a standard slot are refused. On a network or for an asset with no rate reference, setting a standard slot is refused by name.
15. Gas, on a fork, against the suite's budgets: a fill at the head, a fill with three removals, a join into eight classes, the clearing step at its bound.

## 6. Alternatives considered

1. **The order kept off chain only, with a report.** Any outside router may pass a lender over. Kept for slots outside the classes, where nothing bounded exists.
2. **A line for every slot.** A head cannot be judged in bounded work when each slot has its own terms. Refused.
3. **A rotation with a pointer and no removal.** No work when money returns, but in a busy market most members are fully lent, so the pointer would pass an unbounded run of empty members.
4. **Check the order only among the sources a call names.** Bounded, but evaded by leaving a lender out.
5. **Order by the waiting-since time inside a class** (a sorted structure). Exact, but a sorted insert is not constant work, and a time that moves on every arrival would re-sort the line.
6. **Move an entry to the back on every return of money.** Exact for returning money, but a borrower could push a lender back with small repayments, and each return would write to every class.
7. **The loan-to-value limit as a fifth part of the class.** More choice for a lender, several times the classes, and thinner lines. The tier's limit is used.
8. **Let a borrower pass a small head to open fewer loans.** The small lender would never get a turn. Refused inside a class; a borrower who wants one large lender can take a custom slot or an offer.
9. **Let a member change its own settings in place.** A lender who only extends its lend-until date would keep its turn. But every set restarts the minimum age, which guards a borrower against terms changed just ahead of a fill, so members at the head could stay young for as long as they liked and use up a fill's three looks. Exempting some settings from the age would need a second rule for which set counts, and raising the largest exposure in place is topping up an old place by another name. Refused: a set goes to the back.
10. **Rejoin by itself when a slot's room is released.** No step to run and no delay. But room is released inside repayments, defaults, liquidations and claims, so the line would be written on every close-out path of a standard loan, and a fault in the line could then stand in the way of a close-out. Refused: close-outs write nothing to a line, and a bounded step anyone may run puts the member back.
11. **Classes of floating-rate loans** (the first form of this design). The rate would follow the reference every second, and a lender could make room or leave on notice. Floating-rate loans are not adopted for now (owner, 2026-12-02): they are the heaviest feature not yet merged and give no exact figure for a future moment. A fixed rate set again at each renewal gives both sides nearly the same from code that is on main.
12. **Classes at fixed rate steps typed in advance** (5.00%, 5.25%, and so on). The market moves, the lines at stale steps go dead, and lenders would have to move by hand.
13. **Keep a class loan's rate at a same-lender renewal**, as loans outside the classes do. Then a rise in the market sends every class loan to another lender at its renewal, paying principal across for nothing, and a fall leaves the borrower to repay and borrow again with a new fee. Setting the rate again in place is what both sides chose the class for.
14. **End the loan where the reference cannot be used at its renewal.** Refused: a fault in the reference would then push a borrower toward default. One more term at the unchanged rate costs the lender at most one base term at a rate they had accepted.

## 7. Recommendation

Build it as designed, in two steps: the waiting-since time first, then the classes and their line on their own host facet, on the market link. Keep it under its own switch.

## 8. Build notes

- **Builder:** the Auto-lend thread. **Order:** (1) the waiting-since time, its events and the fill event field; (2) the class registry and settings; (3) the line host with join, leave and the head walk, tests 1 to 7; (4) the class source kind in the fill executor and the refusals of test 8; (5) the keeper's match, the takeover target and the class as the incoming source of a continuation with another lender (test 10a); (6) the class's rate at a same-lender renewal (test 10b); (7) indexer events and the screens.
- **New facet** for the line, with `address(this)`-gated entries for the head walk, join and leave, and the public `clearClassLine` and `rejoinClassLine`: every registration in the "When you add a facet" list of `CLAUDE.md`, and a row for each in `contracts/permissionless-steps.json`, both backed by the one class-line keeper pass.
- **Hosts that gain a self-call and no logic:** the instant fill executor, the intent match, the takeover, the renewal entry (for the continuation), the slot setter and the lending balance facet. The builder measures the room of all six on the current tree before starting and reports it in the pull request. A host without room takes the call at the library seam it already uses.
- **Storage:** new fields at the tail of `Storage` (the lines, the registry, the waiting-since mapping); the storage-layout golden file is rewritten.
- **Events:** member joined (with how: slot set, owner's addition, money returned, rejoined by the step), member left (with the reason: owner, used up, could not lend), class fill (class, member, amount, waiting-since), settings. The indexer handles or allowlists each.
- **Depends on:** #3811 and the market link of #3635 part A, both on main. Nothing that is not on main.
- **The renewal entry** gains one branch: for a loan opened from, or continued into, a class it reads the class's rate and sets it through the in-place extension. The builder confirms on the current tree that the extension's rate write (used today by the continuation) serves it without a second copy, and raises it if not.
- **Wording:** "line" and "place in line" in the app. Never "pool", "deposit" or "yield".

## 9. What this does not do

- It does not order price. A borrower's router picks the class.
- It does not order slots with their own terms, or offers.
- It does not order flash loans.
- It does not move a lender's money between classes or choose a class for anyone.
- It does not make a loan whose rate moves inside its term. Floating-rate loans are not adopted for now.
- A takeover does not hand a loan opened outside the classes into a class. Such a loan may still go to a slot with its own terms, and it may continue into a class at its due date (4.5).

## 10. Open items for the builder to raise, not decide silently

1. Whether the head walk should count a removed or passed-over member against the request's source bound. Designed: no, only a member lent from counts.
2. Whether a member whose balance is above the class minimum but below the amount wanted should be lent from in part. Designed: yes, always; that is the turn.
3. The gas figures of test 15. If a join into eight classes is too heavy for the re-commit step, lower the cap before changing the rule.
