## Keeper — the decision record: why the keeper did or did not act (#3920)

The keeper now keeps a record that answers "why did the keeper not act on this loan at that time" from records alone. Every run of every pass writes one row: the pass, the networks it served, whether its switch was on (and which flag held it when off, never a value), how the run ended, what it read and which build ran it. A pass that is switched off writes such a row at most once an hour, so a dark pass is a stated fact rather than a silence.

Decisions are kept by change. For each pass, step and subject, the keeper records whether it acted (with the transaction), skipped by its own rule, was refused by the contract (with the decoded error, its selector and its values), could not read what it needed, or sent and failed. The same decision seen again only adds to a count, so a pass that looks at a thousand healthy loans every minute writes nothing new. Every transaction the keeper broadcasts is recorded with the pass and, where the pass names one, the subject; a send without a named subject is marked unattributed rather than guessed. The arming switches are recorded by name, on or off, when the keeper starts and whenever one changes.

No wallet is stored. Subjects are ids, and any address inside a reason is written as "withheld" unless it is one of the network's own contracts. Runs, decisions and sends are kept for 180 days; the switch history is kept for the life of the deployment, and a redeploy does not erase the retired deployment's rows before then. The records live in the keeper's private database, and the restore runbook clears them with the rest of the keeper's state.

What is covered now: every decision of the passes that use the shared step sender, every send of every pass, and the reads of the passes that walk the active-loan window. The per-subject skip decisions of the other passes (the liquidator, the matcher, grace defaults, periodic settlement and the reward passes that send directly) are a follow-up, as is "what it read" for their feeds. Design: TroubleshootingPictureDesign §4.4.

Closes #3920

> Caveat: per-subject decisions are recorded for the shared step sender's passes only; other passes record their runs and sends, not yet each subject's skip reason.
