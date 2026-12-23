## Thread — The keeper counts every send once, and says plainly whether each pass is on

The matcher sends at most a set number of transactions per network each run. That number now covers every stage of the run together: the fresh lane, the ordinary walk, bundles, basket matches, Auto-lend fills and rolls. It counts what was sent, whether or not it landed, because a transaction that reverts costs the same as one that does not. A place comes back only when it is known that nothing reached the network.

A bundled match is measured against the configured gas ceiling at the moment it is sent, a bundle of one pair included. The ceiling is on the gas limit actually sent, and is never above what a network takes in one transaction. Past the ceiling the later pairs wait for the next run, and a single pair that does not fit alone is not sent.

Listing the offer book now leaves time for the reads that follow it. An offer that may pledge several assets, but whose kind could not be read, is walked by no step that run, and the log says how many there were. The lane for new offers takes its share of the time in which pairs can really be queued.

A match run stops at the first answer that holds for every pair: the platform is paused, matching is switched off, or the sanctions screen refuses the keeper or cannot be read.

The keeper reads each wallet's notice choices in one way. If they cannot be read, it sends nothing on that network in that run.

The public keeper health page states each pass's own reported switch, on or off, with when it was reported and by which build. What a pass's steps then did stays on the separate steps page.

A message about a loan's due date is put together from one block, so the plan, the due date and the wallet it names agree with each other. Just before it goes, the loan is read once more. If the position moved, the loan was extended or closed, or a setting changed, the message is not sent and not recorded, and the next run starts afresh.

The notice that an automatic step has not run now says where a refinance stands: no request was posted, the request is no longer open, it cannot be accepted as things stand, or it is open and no lender offer has filled it. Setting refinance limits alone is no longer described as a request waiting for a lender.
