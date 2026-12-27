## Keeper: counts its network requests, and asks for less

The keeper now writes, once an hour and per network, how many requests it
sent, to which of its providers, and which job and which kind of request they
came from. Providers are named by their place in the settings, never by
address. Until now the only figure was the provider's own total.

It also asks the networks for less:

- Jobs that start together and look through the open loans share one reading
  of the list, taken at one block, instead of each taking its own. The list
  only says which loans to look at: every job still checks a loan again, at
  that moment, before it sends anything. The jobs that act for a borrower
  before a liquidation, and the liquidation job itself, keep their own reading.
- The two jobs for a loan's grace period, and automatic extension, stop at
  once on a network with no open loan.
- Automatic extension asks about many loans in one request, and looks closer
  only at those where both sides agreed and the time has come.
- The confidence check reads an asset's price and the prices it is compared
  with in one request, so they are from the same moment.
- Which network a provider serves is asked every ten minutes, not by every
  job every minute, and again after that provider failed. A provider that
  names another network is still set aside before anything it says is used.
- A token's number of decimals is kept for one hour.
- The matcher asks about up to 25 possible pairs in one request. It still looks
  at every pair every minute, in the same order. After it sends anything it
  asks again, and a pair the request gave no answer for is read alone, so no
  match is missed.
- Jobs whose deadlines are hours or days away look less often. Automatic
  extension, the two grace-period listings and the rate reference update run
  every five minutes instead of every minute. Closing reward days, their three
  clean-up jobs and the warning before a grace period ends run every half hour.
  Automatic extension now takes the loan whose window closes first, and does as
  many in a run as it did in five before.
- The jobs that report reward days, confirm reward deliveries and send reward
  budgets keep their pace while anything waits, and look every half hour while
  nothing does.

Nothing that protects a loan is slower: liquidations, a borrower's own
instructions, health warnings, confidence ratings, protected accounts and the
matcher still run every minute.
