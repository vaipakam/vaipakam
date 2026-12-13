## Indexer, agent and app — the site states 6 hours of grace for loans under a week

The owner set the grace for loans shorter than 7 days to 6 hours in place of 1 hour, as a setting at every fresh deploy and at launch (the compiled default stays 1 hour and is used only where no schedule is set). The site's FAQ grace table now reads 6 hours in all ten languages, and the whitepaper says the same: its grace table is labelled as the compiled defaults with a line that the launch schedule gives 6 hours to the first row, and the time-based default section names 6 hours.

The connected app had one grace label helper that read only the compiled default and had no caller. It is removed, so every grace label the app shows comes from the network's configured rows first, with the compiled default only when the network has none.

This advances #4423 (its site and app copy part). It lands with the testnet fresh deploy, where the setting is applied.
