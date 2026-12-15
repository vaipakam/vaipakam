## alpha05 speed budgets (#4443 part 2, PR #4487)

The alpha05 app now has written speed budgets, and CI checks them on every
change. The budgets and their history live in one committed file,
`apps/alpha05/perf/budgets.json`.

Two checks read it. The first measures what a visitor's browser downloads
before the first screen can act, compressed two ways, and the part of that
which is contract interface data. Its budgets are set at the figures after
part 1 of this work, with the figures from before part 1 kept beside them as
a record.

The second is a new speed tier in the alpha05 end-to-end workflow. It runs a
production build of the app, served compressed, on a phone-sized device under
a slow processor and slow mobile network profile. For borrowing, setting up
Auto-lend, repaying, claiming and withdrawing, it counts wallet prompts
(signatures and transactions apart) and chain reads. It also times how long
a figure-bearing review takes to appear and how long the screen takes to show
the new state after the transaction's receipt. It times a cold first load
too.

A change that makes a figure exceed its budget fails, unless the same change
raises the budget and gives a reason in the file's history. A budget that
rises without a reason also fails, even when the figures fit. The figures
are measurements of a test chain on an emulated phone, not claims about any
user's device.
