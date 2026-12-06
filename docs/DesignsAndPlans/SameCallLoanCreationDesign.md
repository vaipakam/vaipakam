# A loan agreed inside one call is created from its terms, not from two stored offers

**Status:** design, 2026-12-02. It carries out the ruling on #3851 (2026-11-20) and moves it before the tag. The security review approved it with conditions, which are written into sections 3, 4, 5 and 7 and listed in section 12. Stage 0 is in progress; nothing else here is built.

**In one paragraph.** A fill that is agreed and completed inside one call (an instant borrow from an Auto-lend slot, a keeper's slot match, a signed offer, a collection fill) today writes two complete offers, matches them, and retires both before the call ends. About 2.2 million gas of each fill pays for records that no longer exist when the call returns. This design keeps the one creation rule and the one match core, and changes only what they are handed: the offer as a **value** in memory. An offer resting on the book is loaded into that same value. A same-call fill builds the value and never stores it.

## 1. Why now

Measured on main after the price read change (#3987), one transaction alone:

| | Gas |
| --- | --- |
| One source, inside the borrow | 7.0 million (8.72 million on a fork) |
| Two sources, with the held read margin | 16.2 million |
| What one transaction may use on the tightest networks (80% of 16,777,216) | 13.42 million |

By frame, one source: the two throwaway offers 2.19 million; loan creation 2.08 million (two position tokens in it); the fee charge and delivery 0.54 million; the vault deposit 0.34 million; the match checks about 0.6 million; routing through the main address 0.24 million over 167 calls; every price read together about 0.45 million.

So two sources no longer fit on Ethereum, Base and OP Mainnet, and the contract's lowest settable bound is two. The price work still open on #3987 saves at most about 0.25 million a fill and about 1.2 million of held margin. It cannot close a gap of 2.8 million. The throwaway offers can.

**Why before the tag.** The 2026-12-02 sweep left #3851 in the refactor as structure. That was a wrong classing, and it is corrected here. The change alters what a fill writes and emits (no offer id on a loan whose accepted side was built in the call, no offer events for the fill, a different bound), so it is behaviour. The owner's rule is that behaviour is built before the tag, so the refactor can be proved unchanged against it. Left in the refactor, the most delicate path on the platform would be the one place the comparison could not cover. It also comes first on the fill path: standard class fills (#4163), a return from an outside venue at a fill (#4168), the rate auction (#4132) and borrowing in parts all add to this path, and each is measured against its shape.

## 2. What stays exactly as it is

1. **One creation rule and one match core.** Every check a loan gets today runs, unchanged, on the value: the creation rule's validation, the value floor, cadence admission, the opening rule (network open, Terms current), the sanctions screens, the protected-account screens, the match checks (assets, amounts, rates, the market link, terms, lifecycle terms, self-trade, age, expiry), the risk bounds and the health factor, the concentration cap, the maker's price-move guard, the risk-access gate, the fee split and the tariff.
2. **No second path.** There is no shorter creation path for an instant fill. The same functions serve a resting offer and a same-call fill.
3. **An offer resting on the book** is unchanged for its creator and for every reader: its record, its position token, its lien, its book entry, its events, its edit and its cancel.
4. **The loan's two position tokens.** They are minted as today, with the tier record and the lender's entry standing. The holder of a position token is who is paid, so no token is implied or deferred.
5. **The ledgers.** The slot's origin on the loan, the list of slot loans, the market ledger's figures (Declared, Available, the slot's live principal, lent from slots, lent through the instant market), the interest ledger, the pledged total and the loan metrics are written as today.
6. **One price read per asset in a transaction** (#3987) and the order it is taken in.

## 3. The value

**The carrier is the offer itself, as a value.** It is the same record an on-book offer stores, held in memory, with id zero meaning "not resting on the book". No new terms type is introduced: a second type would need a second set of checks or a mapping between the two, and either is where two rules begin.

**The fill is a value too.** Today a match writes its agreed figures (amount, rate, whether the rate came from the link, collateral, counterparty, matcher, the lender's tariff authority) into a stored record and deletes it before returning. Those figures travel as a value beside the two offers.

**Each rule is split along one line: check, then write.**

| Rule today | Becomes |
| --- | --- |
| Create an offer: validate, build the record, store it, mint its token, lien its funds, put it on the book | **Check and build** the value (no write) and **rest it** (store, token, lien, book entry). An on-book offer runs both. A same-call fill runs the first only |
| Match core: read two stored offers, check them | The same checks on two values. A stored offer is loaded first |
| Apply a fill: reduce the offer's remaining amount and lien, close it when used up | Runs only for a side that rests on the book |
| Create the loan from a stored offer and the stored match figures | Create the loan from the values |

**Who may build a value.** A value that never rested on the book has passed no creator's own transaction, so the only code that may build one is:

- the slot rule (`LibIntentFill`), from a live slot and its owner's lending balance;
- the instant borrow, from the borrower's own request in that call;
- the signed-offer check, from a maker's verified signature;
- the collection draw, from a live parent offer.

The list is closed. A fifth builder is a design change with its own security review.

**What a builder may put in a value.** The party, the amount, the rate and the term of a value come from storage or from a checked signature, never from the caller's calldata. The one exception is a field the user chooses within a bound the builder itself checks, such as the amount within the slot's limit.

**Who may pass a value.** Every entry that accepts a value is callable only by the platform's main address on itself, with no exception. No entry open to a user takes one. A check in the pre-deploy gate lists those entries from the compiler's output and fails when a value-typed parameter appears on any external function that lacks the gate, so a later entry cannot join the set unnoticed.

**How the value crosses a call between hosts (ruled 2026-12-02).** The value is passed as an argument. It is never left in a shared slot, stored or transient, for a later step to pick up.

- **The whole offer value crosses only where the callee runs a rule on the whole offer:** the builder to the match core or the accept, and the accept to loan creation. A stored offer is loaded into the value once, at the entry, and is not read from storage again in that fill.
- **Every other callee takes only the figures it reads** (the fee charge and delivery, the tariff, the rate link, the refund rule), as a named struct. The caller holds the value and reads them out. A callee is never handed the whole offer for convenience: the record has 47 fields, and each host that decodes it pays for that in code size and in gas.
- **The fill's figures are one struct** (amount, rate, whether the rate came from the link, collateral, counterparty, matcher, the lender's tariff authority). "This is a match" is a parameter. No step may ask a shared flag whether a fill is in progress.
- **The carried types are declared in one file.** The offer value as a parameter, the fill's figures and each named struct of figures drawn from them are the "value types" of the pre-deploy check above. A figure a user must not be able to supply (a party, an amount, a rate, a term) does not cross a call as a loose argument on an entry that lacks the gate.
- **The stored match figures are retired in stage 1,** with their last reader. Two carriers never exist together.
- **Room.** Reads move from storage to memory, which frees code in the hosts that read the most. Each host is measured after the change, and only a host still over the limit is split, on a seam, as a pure move in its own pull request ahead of the carrier.

_Alternatives considered._ (a) A transient slot written by the builders and read through one accessor: refused. It is the stored match figures again under another keyword. Any step in the same transaction can read it, an instant borrow runs several fills in one transaction and each must see only its own, and the rule on who may pass a value would have to be proved over every writer of a slot instead of over a list of entries. (b) Pass an offer id for a stored side and a value for a built side, and let each callee branch: refused, two read paths in every callee. (c) The whole offer value on every call: refused for size and gas, as above. (d) Arguments, the whole value only where a rule runs on it (this ruling).

## 4. What a same-call fill writes, and what it no longer writes

**Writes (all of it outlives the call):**

- the loan record;
- the loan's two position tokens;
- the loan's collateral lien and the pledged total;
- the draw from the lender's lending balance, and the slot's ledger entries;
- the fee charge, its shares and the delivery of the net amount, measured as today;
- the loan metrics and the parties' loan lists;
- the loan's events (5).

**No longer writes:** an offer record for either side, an offer position token for either side, an offer lien for either side, a book entry, the stored match figures, and the retirement of all of these.

**Funds are never loose between the steps.** Today the lender's slice holds the principal under an offer lien and the borrower's slice holds the collateral under one, until the loan's own lien exists. Without the slices the rule is stated outright and tested:

- The principal leaves the lending balance's lien only in the step that delivers it. It is not free in the lender's vault at any point of the call.
- The collateral is under the loan's own lien from the moment it is funded, before any fee is charged. The case that matters is a collateral asset that is also an asset a fee is drawn in: the fee must never be paid from the collateral. The fee draw must not be able to spend collateral under a lien at all, so the test uses a vault that holds exactly the collateral plus the fee, with a token that takes a fee on transfer and with one that does not.
- A refusal after the principal is delivered unwinds the whole call. There is no state in which the lien is gone and no loan exists.
- A signed offer's replay protection is kept exactly as it is, in the same call. The fill ledger, kept by the offer's hash, is written with the amount filled, and it is what stops a signature being filled past its stated amount. The maker's cancellation state (a burned nonce, the nonce floor) is checked and is not written by a fill, so a fill in part leaves the rest fillable and leaves the other offers signed under the same nonce standing. The taker's own accept nonce and any permit nonce are consumed as today. With no offer resting on the book, these are the only things that stop a replay.

**One effect on parties, intended.** A slice's position token could not be moved in practice, but it existed. With no slice token, the parties to a same-call loan are the slot's owner (or the signer, or the parent's holder) and the taker, as checked in that call. The open-offer limit is not affected: it already counts only offers a user posts to the book, and the value floor applies to a fill as it does today.

## 5. Events and what readers see

- **The loan's events stay** (`LoanInitiated` and its details). The details gain two fields, written on every loan: the **source kind** (an offer on the book, a slot, a signed offer, a collection parent) and the **source reference** (the offer's id, the slot's key, the signed offer's hash, the parent's id). They already carry the rate, whether it came from the link, the term, the collateral, the lifecycle terms, the fee rates and the holders on both sides.
- **What the source names.** A side built in the call from a slot, a signature or a collection parent is always the source. Where the only side built in the call is the taker's own request (an instant borrow that fills from a lender's offer on the book), the source is that stored offer. A stored offer on the other side of a match is also named by the match event, as today. So a loan can be traced to where each side came from without its offer id.
- **The instant market's events stay** as they are (one for each loan opened, one for the borrow).
- **Gone for a same-call fill:** the creation, match and close events of the two slices, and the mint and retirement of their tokens. Each fact a reader needs from them is on the loan's event already or is added there, so one fact has one event.
- **A slot matched against a borrower's offer on the book** (the keeper's match): the borrower's offer keeps all of its events. The match event names lender offer zero and the slot as the source.
- **The loan record's offer id** is the stored offer that loan creation accepted, as today. In a match that is the borrower's offer. It is zero only when that side was built in the call. _Corrected 2026-12-02 from stage 0: the first text said zero for every same-call loan, which was too wide._ So:

  | Fill | The loan's offer id | The source |
  | --- | --- | --- |
  | Instant borrow from a slot | Zero | The slot |
  | Instant borrow from a lender's offer on the book | Zero (the borrower's side is the request in that call) | That offer |
  | The keeper's slot match against a borrower's offer on the book | The borrower's offer, and the offer-to-loan entry for it is still written | The slot |
  | A signed offer or a collection draw taken directly | Zero | The signature or the parent |
  | A signed offer or a collection draw matched against a borrower's offer on the book | The borrower's offer | The signature or the parent |

  Keeping the borrower offer's id is what lets a refinance request, a collateral sale listing or any other link kept on a stored offer still find its loan.
- **Offer id zero never names a loan.** Offer ids start at 1. Loan creation skips the offer-to-loan entry when the id is zero, so that entry stays empty for good, and a test asserts it after a same-call fill.
- **Every reader of a loan's offer id is listed.** Stage 0 produces the list of every place that reads a loan's offer id, the offer-to-loan entry or an offer reached from a loan or a position token, with what each does at zero. Stage 0's pull request adds it beside this design, as `SameCallLoanCreationOfferIdReads.md`. The checks it must cover: the refinance target, the offset and listing links, the sale vehicle checks, the collection's parent and draw bookkeeping, the claim paths, the position token's transfer checks, the self-trade and same-party checks that read an offer's creator, and the protected-account screens that read an offer token's holder. One reader changes: a position token's summary takes its creation time from the loan's start when the token's offer id is zero.

## 6. Stages

Each stage is one pull request, leaves one rule in force, and is measured before and after.

| Stage | What | Behaviour |
| --- | --- | --- |
| 0 | The lowest settable bound becomes 1, and the bound is set to 1 where two no longer fit | A larger borrow there is two transactions until stage 2 |
| 1 | The carrier: the creation rule split into "check and build" and "rest"; the match core and loan creation take values; the match figures travel as a value. All four users still rest their slices | None. Events and records identical, shown by the differential test |
| 2 | Slot fills stop resting slices: the instant borrow and the keeper's slot match | Section 4 and 5 for those two |
| 3 | Signed offers (accept and match) and collection fills stop resting theirs | The same for those |
| 4 | A position token's four words on the main address (status, offer, loan, side) are packed into one | None for readers; about 66 thousand gas a token |

Stage 1 changes no behaviour, so it can be reviewed as a pure move, and stages 2 and 3 are then small. Stage 3 may follow later before the tag; stage 2 is the one the bound waits for.

**Expected after stage 2 (an estimate until measured).** One source about 6.8 million on a fork. Two sources about 12.3 million with today's held margin, and about 10.6 million once the open price work on #3987 lands. Two fit on the tightest networks with about 2.8 million to spare for what the fill path gains before the tag. Three do not fit there. On the 32 million networks the bound rises, by the measured figure. The gas suite's two constants and the per-network bound are restated from the measured figures, as the source rule of 2026-11-22 requires.

**What is left in a fill after this.** Loan creation at about 2.1 million is the largest frame. The loan record is 27 storage words and is not fully packed (_corrected 2026-12-02; the first text said it was_). Packing it, the running totals and lists, and the fee and delivery legs are weighed in `FillGasTighteningDesign.md` on a finer measurement (#4186), with the tier record, which is the largest step this design does not touch (#4184).

## 7. Acceptance

1. A same-call fill writes no offer record, no offer token, no offer lien and no book entry, shown by a storage-write assertion in the gas test.
2. Every refusal a fill through rested slices raises today is raised by the same fill after the change: one test for each refusal, on each of the four users.
3. After stage 1 the events and stored records of every fill are identical to before.
4. No point in a fill leaves the principal or the collateral free of a lien (4), tested with a collateral asset that a fee is also drawn in.
5. Every entry that takes a value refuses any caller but the main address: a test calls each one directly from an outside wallet and each call reverts. The pre-deploy check of section 3 is in the gate, and the list of builders is the four of section 3.
6. An on-book offer's create, accept, match, edit and cancel are unchanged.
7. The gas of one fill by frame is recorded before and after each stage, and the bound follows the measured figure.
8. The indexer shows a same-call loan with its source and terms, and no slice offer. Two loans with offer id zero are never merged into one row or joined to one offer.
9. The offer-to-loan entry for id zero is empty after every kind of same-call fill, and the list of readers (5) has a test or a stated reason for each row.
10. A refusal after delivery leaves no partial state, and a signed offer filled without resting cannot be filled again past its stated amount (4).

## 8. Who is touched

- **Contracts.** The creation rule (`LibOfferCreate`), the match core (`LibOfferMatch`, `LibOfferMatchExecute`), the accept path and its fee host, loan creation (`LoanFacet`), the slot rule (`LibIntentFill`), the four users' facets, and the stored match figures (retired, so the storage record is acknowledged as a break; every chain is deployed fresh). Several of these facets are close to the code size limit: the value-taking core stays on the host that already carries the match core, and each stage states the room it used.
- **Indexer.** A loan whose offer id may be zero, which must never be used as a join key; the two new fields; slice offers no longer appear, so any row derived from a slice's events moves to the loan's event.
- **Keeper.** The slot match is cheaper and its gas ceilings are measured again. The match preview's result is unchanged.
- **Apps.** They read the bound from the contract. A same-call loan's "from" line comes from the source fields.
- **Shared packages.** The ABI exports, the error catalogue if a refusal gains a name, the event coverage check.

The downstream checks run on the branch before each contract pull request opens.

## 9. Order and owner

The Auto-lend builder owns the instant market and the slot rule, and owns stages 0 to 2, ahead of the class fills (#4163). Stage 1 is in the shared core, so it gets an adversarial review of its own before the automated review, and the security review of this design comes before the build. Stages 3 and 4 follow from the same builder unless another is free. The price work still open on #3987 continues beside it and is not blocked.

**Effect on dates (estimate).** Stages 0 to 2 are about two to three weeks of one builder with review; stage 3 about one more. The refactor loses its first item, which was this, so the review start does not move. The tag moves later by about the same two to three weeks unless a second builder takes the class cards meanwhile.

## 10. Alternatives considered

1. **Leave it in the refactor and set the bound to 1 until then.** Refused: the change is behaviour, so the comparison against the tag could not cover it; and every feature that joins the fill path before the tag would be measured on a shape about to change.
2. **A direct slot-to-loan path for the instant market.** Refused: a second creation rule. Two rules drift, and the keeper's slot match, signed offers and collection fills would keep paying.
3. **Lighter slices** (a stored offer with no token and no book entry). Refused: a third kind of offer, about 1.1 million saved a fill, and two sources still at about 14 million.
4. **One slice, taken directly by the borrower.** Refused alone: it removes the borrower's slice only, still writes a throwaway record, and fits two sources only once the margin work lands, with nothing to spare.
5. **The price work alone.** Refused as the fix: at most about 0.25 million a fill and the held margin.
6. **Implied or deferred position tokens on the loan.** Refused: the token decides who is paid.
7. **Clear the temporary records for the refund.** Refused: the limit counts gas before refunds.
8. **The offer as a value, in stages (this design).**

## 11. Recommendation

Alternative 8, started now with stage 0, and stage 1 as the next change on the fill path. One creation rule and one match core remain throughout, a fill writes only what outlives its call, and the bound of two sources holds on every network with room for the features that join the path before the tag.

## 12. Conditions from the security review

The review approved the design with conditions on three points. Each is part of the definition of done, and #3851 carries the full list.

| Point | Condition | Where it is written |
| --- | --- | --- |
| Who may build a value | A closed list of builders; a value's party, amount, rate and term from storage or a checked signature; every value-taking entry closed to all but the main address; a pre-deploy check that lists those entries; a direct-call test | Section 3; acceptance 5 |
| Funding and liens without the slices | Collateral under the loan's lien before any fee draw, tested with one asset as both and a vault holding exactly both; a refusal after delivery unwinds the call; a signed offer's fill ledger still written, its cancellation state still checked, and the taker's nonces still consumed | Section 4; acceptance 4 and 10 |
| Readers of an offer id or an offer token | The list of readers as stage 0 output; id zero never names a loan; the indexer never joins on zero; the details event carries the source | Section 5; acceptance 8 and 9 |

Stage 1 still gets its own adversarial review on the code, as section 9 says.
