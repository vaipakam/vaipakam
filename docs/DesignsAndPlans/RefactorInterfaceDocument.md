# The refactor's interface: every event, error and stored list that changes (#3925)

Status: **frame.** The rules that decide each line are set here. The lines themselves are
filled from the reports run on the tagged commit (section 2).
Design of record: [`RefactorRulesDesign.md`](RefactorRulesDesign.md), section 8 (rule 4:
events and errors change once). Event model and categories:
[`EventSourcingAudit.md`](EventSourcingAudit.md). Reports:
`contracts/refactor-reports/` (#3914), the gas suite (#3915) and the error catalogue (#3916).

## 1. What this document is

The refactor pass changes every event and error the platform's consumers read. This document
settles each change before the pass, so that each consumer changes once. The pass implements
this document and nothing else; a change found necessary during the pass is added here first.
It is also what auditors read as the final interface, before the freeze of section 8.2 of the
design records it.

Every entry of each report gets exactly one decision: it is changed by a line of this document,
or it is kept with its reason. No old shape is kept beside a new one: the platform is not live,
and every network gets a fresh deploy.

## 2. When the lines are written

The reports were first run on 2026-11-22. They listed 62 silent functions, 149 swallowed
failures, 1,763 pairs of an entry function and an error raised from more than one place (over
98 errors), 19 text reverts, 159 stored fields that only views read, and 459 events without a
category tag (of 467).

Since then the owner moved every planned feature before the tag (2026-12-02), so the tree keeps
changing until the tag in February 2027. A line decided today would be decided again for most
areas. So the work is split:

- **Now:** the rules (sections 4 to 7), the format of a line (section 3), the consumers
  (section 8) and the procedure (section 9). These do not move with the code.
- **At the tag:** the reports are run on the tagged commit, and every entry is decided by the
  rules, by hand only where no rule decides it.
- **Until the tag:** a pull request that adds a report finding says in its description which
  rule of sections 4 to 7 decides it (section 10), so no line waits to be understood twice.

## 3. A line, and where the lines are kept

The decisions are kept in one file beside the reports, `contracts/refactor-reports/interface.json`
(#4275), in two parts. The tables of this document's line sections are rendered from that file,
so the document and the reports cannot drift apart.

- **Report lines**, keyed by the entry exactly as its report prints it, like the reports'
  ledger. The check refuses a report entry with no decision, and a decision whose entry no
  report lists.
- **Found lines**, for a change no report lists: the reports find violations, not the whole
  interface, so a second emit site for one change (V6), a settings event missing a value (V4),
  or a change found necessary during the pass has no report entry. Each is keyed by the event,
  error or stored field it changes, as the compiled interface names it, and says how it was
  found. The check refuses a found line whose subject the compiled interface does not have, and
  one whose subject a report line already decides, so no item gets two decisions.

A decision records:

| Field | What it holds |
| --- | --- |
| Rule | The rule of sections 4 to 7 that decides it |
| Change | Renamed, added, split, removed, gains values, becomes an event, removed by the structure, or kept |
| Old shape | The signature today, or the stored field |
| New shape | The signature after the pass, with its values named |
| Category | For an event, its category tag from the closed list |
| Gas | For a stored field that becomes an event, the gas a write saves, from the gas suite |
| Consumers | Every consumer whose code reads it (section 8) |
| Reason | For a kept entry, why, in at least twenty characters |
| Read by | Each consumer that has read the line, with the date |

"Removed by the structure" is for code the new structure does not carry: a self-call host that
call-path facets no longer need, or a retired feature (the backstop, #4137). The line names
where the fact's event sits in the new structure, or that no fact remains.

## 4. Errors (report 4)

Rule 3 of the design: an error names its reason and carries the values that explain it, and
within the code one entry function reaches, a parameterless error is raised from one place.

- **E1. Status and identity.** An error about a loan, an offer, a position or a vault carries
  its identifier and the state found: a status error carries the loan and the status.
- **E2. A guard checked once.** The pause, the caller gates and the self-call gates are checked
  once per entry, at its boundary, in the new structure. The pause refusal of a movement out of
  a vault carries the time the escape route opens (VLT-090). A gate that only a misrouted call
  inside the platform can trip is marked internal in the catalogue and kept: no caller can act
  on more than "this should not happen", and the trace names the function.
- **E3. A failed inner call.** The inner error passes on unchanged (design section 7.3). An
  outer "the call failed" error is retired wherever the inner call carries a reason. Where the
  inner call returns none, one typed error carries the selector that was called.
- **E4. Amounts, prices and limits.** An error about an amount, a price, a room or a bound
  carries the asset where there is one, what was needed and what was found.
- **E5. Split.** Where two raises mean different things to the caller, the error is split into
  errors named for what is wrong. A value never stands in for a different meaning.
- **E6. Text reverts.** Each becomes a custom error with a catalogue entry, in every contract
  the platform ships, the standalone ones included.
- **E7. Never location text.** No error gains a value that only identifies a place in the code.

Worked on the 2026-11-22 run, to show the rules decide most lines: `EnforcedPause` (209 pairs)
and `OnlyDiamondInternal` (125) are E2; `VaultOutflowFailed` (127) is E3; `PriceReadOutOfGas`
(133) is E4, carrying the asset and the read's budget (PRC-041); `InvalidLoan` (47) is E1.

## 5. Events (report 2 and the category lint)

Rule 2 of the design: one fact, one event, at its one writer; every skip and fallback emits its
reason; a setting's change carries every value it wrote.

- **V1. The writer emits.** A function that writes a fact an outside reader needs emits it, from
  the library that is that fact's only writer, so no route changes the fact without the event.
- **V2. A step's part.** A host that only carries out part of a larger step, whose own event
  already states the fact, is kept, and its reason names that event.
- **V3. Value received.** A hook that receives value (the network's coin, a token) emits the
  receipt, unless the receipt is part of a step whose event states it, in which case it names
  that event. A receipt that no step expects is refused, not kept silently.
- **V4. Settings.** A settings event holds every value the change wrote, so the settings in
  force before any transaction can be rebuilt from the events in order.
- **V5. Categories.** Every event carries its tag from the closed list. Skip and fallback events
  take the two categories the design adds, `informational/skipped` and `informational/fallback`.
- **V6. Two emit sites for one change are a defect.** Where the reports or review find one, the
  line names the site that stays.

## 6. Swallowed failures (report 3)

- **F1. In a step that changes state.** The caught failure reverts, or emits a skip or fallback
  event whose reason is the inner error, encoded exactly as it would have been raised.
- **F2. In a read.** Kept where the answer states the failure: as unknown, or as the encoded
  refusal. Changed where it turns a failure into a figure (a zero, a default): the answer then
  states unknown, because a figure it cannot substantiate is a defect.
- **F3. Readiness reads.** The launch check's reads are kept: a failure is the verdict "not
  ready", and the verdict names what failed.
- **F4. Handed back.** A failure returned to the caller (`return false`) is decided at the
  caller, by F1 or F2.

## 7. Stored lists and figures (report 5)

The report lists candidates; each is judged by hand against these rules.

- **S1. Becomes an event** when only readers outside the contracts need it. The line gives the
  gas a write saves. For a list the public keeper bot reads today, the line also states how the
  bot rebuilds it from events: from which block, from which events.
- **S2. Kept** when a contract reads it on chain, when a preview or a step's own check reads
  it, or when the launch check reads it. The reason names the reader.
- **S3. Kept as the setting in force.** A setting stays readable by a view, even though its
  history is rebuilt from events (V4).
- **S4. Removed** when nothing reads it and nothing should.

## 8. Consumers

Each line names every consumer whose code reads the event, the error or the field. Each consumer
reads its lines before the pass, and the line records when.

| Consumer | What it reads | How a change reaches it |
| --- | --- | --- |
| The indexer (`apps/indexer`) | Events, decoded from the combined interface | Its event-coverage check refuses an unhandled state-change event |
| The agent (`apps/agent`) | Some events and views, and the keeper's alerts | Its typecheck against the shared interface |
| The connected app (`apps/app`) | Views, errors through the shared decoder, events through the indexer | Its typecheck; error copy keyed by error name |
| The second app (`apps/alpha05`) | As the connected app | As the connected app |
| The keeper (`apps/keeper`) | Views, events, errors of the steps it sends | Its typecheck against the shared interface |
| The public keeper bot | A narrow set of facets, and every error of the whole interface | Its typed copies of those interfaces, regenerated by the export |
| The shared library (`packages/lib`) | The error catalogue, the decoder, the transaction explainer | The catalogue's own check |

## 9. The procedure at the tag

1. The reports are run on the tagged commit, whose build the baseline record names.
2. The decisions file is filled: each entry by its rule, by hand where no rule decides it. The
   coverage check passes.
3. The lines are rendered into this document, and each consumer reads its lines.
4. The pass implements them. A change found necessary during the pass is added to the decisions
   file first, as a found line.
5. At the end of the pass the interface is frozen (design section 8.2), and the reports become
   blocking checks.

## 10. Until the tag

The reports already warn on a pull request that adds a finding. Such a pull request should say
which rule of sections 4 to 7 decides the new finding, or fix it. New code that already follows
rules 2 and 3 adds no line at all, and that is the cheaper path.

## 11. Alternatives considered

- **Write every line now, from the 2026-11-22 reports.** Rejected: every feature until the tag
  changes the reports, so most lines would be decided twice, and the stale ones would mislead.
- **Decide shapes during the pass.** Rejected by the design: consumers would learn of each change
  by breaking.
- **Hand-written tables in this document, checked by reading.** Not recommended: about a
  thousand decisions, and nothing would show an entry that was missed. A coverage check over a
  decisions file shows it.
- **One document per area.** Rejected by the card: an event and the error it carries as a reason
  are designed together, and areas share both.

## 12. Recommendation

Set the rules now, as above. Build the decisions file and its coverage check before the tag,
beside the reports. At the tag, run the reports, fill the decisions by these rules, and have each
consumer read its lines before the pass begins.

## 13. Build split

| Part | Needs a contract change | When |
| --- | --- | --- |
| This frame | No | Now |
| The decisions file, its coverage check and the rendering of the line tables (#4275) | No | Before the tag |
| Filling the decisions from the reports on the tagged commit | No | At the tag |
| Each consumer's read of its lines | No | At the tag, before the pass |
| The pass | Yes | After the tag |
