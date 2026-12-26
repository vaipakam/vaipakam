## Thread — A deploy rehearsal can be saved and carried on (PR #5240)

A deploy rehearsal can now stop between two of its later steps and continue later, in a new process or on another machine. GitHub ends every job after six hours, so this is what lets a complete rehearsal run there.

The save holds the state of every rehearsed network, the records made so far and a digest of every file. Carrying on refuses when a file changed, or when the plan, the code, the compiled contracts or the settings are not the ones the run started with. A refusal changes nothing, so the save can be used again once the cause is fixed.

A saved run is never accepted as a finished rehearsal. The final result names every save it went through, and the 24 hours a result stays valid still count from the moment the networks were first copied.

The rehearsal's report now also shows how long each kind of step took.

> Caveat: after a run is carried on, the rehearsed networks can no longer answer questions about their state at blocks from before the save; they answer with an error, never wrongly. The check of the off-chain services asks such questions, so a run is saved only after that check has ended.
