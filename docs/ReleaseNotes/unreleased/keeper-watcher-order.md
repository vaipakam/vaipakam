## The auto-pause watcher reads each kind of signal on its own

The watcher reads the platform's code, prices, and the vaults' own records. It used to read them all in one run and act at the end, so a run with many vaults to look at answered late for everything else. It now runs three passes side by side: one for the code and who owns it, one for prices and withdraw room, and one for the vault records. None waits for another, and each signal is acted on as soon as it is read.

The vault pass has a time limit for each run and a limit for each vault. It keeps its place, so the next run goes on from where the last one stopped. In each vault it reads only the assets that vault's own account has used in a loan, an offer or Auto-lend, plus the few assets the operators list.

A vault or treasury record that reads short can pause the platform only in an asset the price guard has a price source for, in VPFI, or in an asset the operators list. A shortfall in any other asset is told to the operators in one notice a run. Assets that can pause are read first, together with the ones the operators marked as alert only, and each of those has a notice of its own. The others use the time left. The rent a rental holds is now read too.

A step that fails is posted to the operators, and the steps after it still run. Two passes that both find a fault send one pause, not two.

No setting changes. The watcher is not installed yet.
