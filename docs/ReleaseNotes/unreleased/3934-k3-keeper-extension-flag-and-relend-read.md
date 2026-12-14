## Keeper — the open extension gets its own switch, and rolls follow the slot's setting (#3934 K3)

The keeper's loan-extension pass now has its own arming flag, `AUTO_EXTEND_ENABLED`, on top of the keeper's main switch, and it ships unset. The extension became a step anyone may run, at a rate and term the rule sets, so running it for every borrower who turned on automatic extension is its own owner decision rather than something that comes with running the keeper at all. Before each extension the pass still asks the preview for the rule's rate, term and any refusal, and it still reads the admin's automatic-extension switch, which refuses automated runs on-chain while it is off. The pass does not read the keeper pause, because the open extension is not a delegated keeper action.

The matcher's roll pass, which re-lends a repaid Auto-lend loan and re-commits payments held on an open one, no longer looks for a lender's keeper delegation. It reads each slot's "lend again what comes back" setting once per run and runs the step only for slots where it is on; the loans of any other slot are left to their owners. A slot the chain still refuses during the run (its setting changed, or its owner's account is locked or retired) is skipped for the rest of the run. The roll pass no longer reads the keeper pause either, since the step is open while the slot allows it. The value-to-gas floor and the held-payment re-commit flag are unchanged.

The public keeper bot's ABI sync for these contract changes follows after the batch merges, together with the removal of the old automatic-lending consent read.

Advances #3934.
