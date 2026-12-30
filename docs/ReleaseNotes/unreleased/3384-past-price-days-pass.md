## Keeper: a new asset's past price days are filled in (#3384)

The platform keeps 30 days of an asset's prices before a new loan may count on more than the lowest liquidity tier for it. A newly listed asset therefore waited a month, although its price source still knows what the price was on those days. The platform can take those days from the source itself, when someone names the source's answers. Until now nobody was sure to do that.

The keeper does it with a new pass, `priceDayFill`. Each hour it looks for assets with fewer than 30 days on record. It finds which answers of the price source were in force at each full hour of the missing days and sends the newest days first, at most ten an hour on each network. The platform reads every answer from the source and refuses a day that is not covered, so the keeper cannot influence a price.

A filled day never replaces a day the platform recorded itself. Until an asset has 30 days of its own it can reach the second tier at most, as before.

The step moves no funds. The keeper pays the network fee, once per asset, and receives nothing. A source that keeps no past answers, or answered too rarely, is named in the log and the asset waits for its own days.

The pass ships switched off behind `PRICE_DAY_FILL_ENABLED`.

Advances #3384.
