## Thread — One rule for a forced sale that fails (keeper and both apps)

When every route of a forced sale fails, the protocol undoes the sale and records the attempt. After a second recorded failure at least ten minutes later, the loan can close in kind instead, which hands over the collateral rather than the sale's proceeds. The keeper used to decide in several places whether such a sale was worth sending, and the answers differed. A default was held back forever when every exchange said it had no route, so the in-kind close could never open; a liquidation could be sent and recorded as a failure although one exchange had simply not answered.

There is now one rule, used by the default and liquidation steps for loans with one collateral asset and with several. A sale that works in the dry run is sent. A sale that would fail is sent only when every exchange the network lists was asked in that run, every one answered, and no earlier failure is still inside its ten-minute wait. Otherwise nothing is sent, and the next run asks again.

The wait for a silent exchange has a stated end. While another exchange answered, it is six hours for an overdue loan and one hour for a loan under its liquidation line, both adjustable up to a ceiling. While none answered, it is twenty-four hours and six hours. Only time in which the keeper could read the network counts, and the count goes on after a restart or on the standby machine. The sale is then sent as the same real call it would have been. A list of exchanges that could not be read in full does not end the wait.

An exchange now counts as having answered only when it clearly says it has no route. A refusal the keeper or the apps do not recognise, such as a bad request or a rate limit, counts as no answer. The keeper logs what the exchange said, so a new kind of refusal can be recognised later. When every exchange declines, the keeper sends one real route on an enabled exchange, because the protocol does not accept an empty list.

A close in kind also needs the protocol to have a failed sale on record already and its wait to be over, and no accepted sale of the lender's position to stand in the way. While one failure is on record and its wait still runs, a second failing sale is not sent.

A sale held back this way is logged as `sale-held` with its reason and raises an urgent operator alert: one for each silent exchange and network, with the number of loans waiting and the time left, again halfway and in the last hour. The skip count in the keeper's log is now `loan-skips` instead of `basket-skips`.

Both apps read the same dry-run ending. When a close-out would sell nothing and only record a failed attempt, they now say so and send nothing. Closes #4960.

> Caveat: a network whose exchanges all need a quote has no route to send when every one of them declines, so its loans stay held, with an alert, until an exchange gives a route.
> Caveat: when the node cannot run the dry run and an exchange did not answer, the sale is held for the same stated time.
