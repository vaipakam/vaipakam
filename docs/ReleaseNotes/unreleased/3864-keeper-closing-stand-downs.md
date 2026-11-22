## Keeper — opening passes stand down on a closing network (#3864)

A network that is winding down refuses every step that would open a position. The keeper's passes that open positions now read the closing switch once per network per run and stand down while it is on: the matcher (offer matches, standing-intent fills, rolls and held-payment re-commits), the backstop fill and the in-place auto-extension. The run log says the network is closing and since when.

The passes that help a loan end keep running on a closing network: liquidation, the time-based default, the periodic settlement, the standing-instruction runs, the price checkpoints and the rest of position upkeep, including the rental deductions.

If the switch cannot be read, the opening steps wait for a run where it can, and the log says so. The contract would refuse those sends on a closing network anyway, and none of them is a step that must not wait. If the switch is turned on during a run, the matcher stops at the first preview that answers that the network is closing, and skips the intent fill and roll steps for that run.

No new arming flag is added. The stand-downs apply inside passes that are already armed or disarmed by their own flags.

Advances #3864.
