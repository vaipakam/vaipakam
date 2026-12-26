## The review evidence of a launch names its commit

A mainnet launch is refused until the review of the contracts is complete. The coverage report behind that check did not say which code it had counted, so a report made on an older checkout could be given for a newer one. The report now names its commit and a hash of the files it counted, and the check refuses any report whose two values are not those of the commit being launched. The mainnet deploy makes the report itself, from its own checkout, and no longer reads one from outside.

The committed findings report is now tied to everything it shows. Its digest covers the findings with their severity and first line, the launched commit, the coverage figures and the open cards, so an edit to any of them makes the old report stale. Only the time of writing is left out. The report must therefore be made again when the launched commit changes.

The check also reads the figures more strictly. Counts must be whole numbers that agree with each other and with the list of uncovered declarations. An exception counts as accepted only with a reason and a link to the owner's own words, in the printed count as well. A source that could not be read is shown as "not read", never as zero, and a missing file name for the report is an error.
