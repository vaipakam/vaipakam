## Thread — No leverage wording in user copy (PR #4215)

Closes #4214.

The owner set a wording rule: the app, the website, the agent and the guides never mention leverage, loops or "multiply", and the platform builds no leverage button. Showing a way to borrow against borrowed money reads as guidance from the platform, which the "no guiding" principle rules out. A user who does it anyway, after the initiation fee, does it on their own judgement.

The website overview carried a bullet saying leveraged loops are off by default. It is removed from all ten editions. The whitepaper and the admin runbook used "loop" and "multiplied by" in unrelated senses (a three-loan match cycle, the swap failover order, two fee formulas); those now read "cycle", "sequence", "scaled by" and "times", so the check below can stay strict. The runbook change was made in its canonical copy and synced to the website mirror.

A new check, run in the app and website typechecks, refuses any of those words in the English source copy: the app's and website's English locale files, the app's copy module and the website's English content pages. Translations are made from that source, so the English check covers them going forward.

Two uses are allowed by name: React's own "infinite render loop" message quoted on the support page, and the rewards recycling metric "Loop closure", which is about the reward cycle rather than borrowing. That metric's name is kept as it is and held for the owner's word. The agent sends no copy with these words.
