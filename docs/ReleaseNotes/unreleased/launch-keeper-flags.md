## One list of keeper flags a main network needs

Some steps that keep loans moving are run by our keeper, and each is switched on by its own setting. There is now one list of the settings a main network must have on, each with its reason: a loan could otherwise stay open, a close-out would cost more, a user was promised it, sanctions screening runs on it, or a feature needs it. A promise covers what a user set in advance (an exit, a top-up, a payment from their reserve), what is due to them on a date, the market rate a linked Auto-lend slot follows, and the warnings about their protected vault; the plan says whether the apps offer the lock by chat, and then its step is required too. The list lives with the record of every step anyone may take, so no second list has to be kept in step.

The deploy plan refuses a main network that leaves one out. It also refuses, on any network, a setting for a step whose own pass is off, because that step would never run. It refuses the asset rankings without a market-data source they read, because they would then write nothing. The check of a step's own pass found one case in the test networks' plan: the reward close-out step was listed without the pass it belongs to. The pass is now listed too. The test networks' plan also gains four settings from the list that it lacked, so the rehearsal runs those steps, and drops the asset rankings, which cover main networks only.

Every setting the keeper reads is now either on the list or has a written reason for not being on it, so a new one can't be forgotten. And no network can turn on a feature while a step it needs has no keeper to run it: today that holds basket loans, rate auctions and lender advances. A test network may differ only where its plan states the missing step and why that is safe to rehearse, as it does for lender advances; a main network may not.

The mainnet operations checklist has a line to compare the list with what the keeper reports after a start, and one for the keeper's own alerts. Nothing changes on a running network until its next planned deploy.

Advances #3824
