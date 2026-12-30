## Keeper: silent price sources are recorded, and last sales are started (#3640)

A loan whose price source has ended can close through a last sale. That takes three open steps: someone records that the source is silent, someone confirms it once the whole waiting time has passed, and someone starts the sale. Until now nobody was sure to send them.

The keeper does it with a new pass, `priceSilence`. Four times a day it looks at every asset in use and records a silence the price guard can prove. A silence without a date is recorded only for an asset a loan is waiting on. It confirms a record on the hour its wait is complete, and starts a last sale as soon as the platform would accept one. It also ends a record whose price has come back.

None of these steps moves funds. The keeper pays the network fee and receives nothing. The operators are told when a source is recorded as silent, how long is left to give the asset a new source, and when a sale starts.

Overdue loans are also read better. A loan that waits for a price is now reported as waiting, with the reason and the date, instead of as a failed read. After a last sale that nobody bought, the keeper's default pass now closes the loan; before, it would have waited for ever.

The pass ships switched off behind `PRICE_SILENCE_ENABLED`.

Advances #3640.
