## Thread — The index's market figures refresh again (PR #5222)

The list of markets shows, for each pair of tokens and each term, how many offers are open and the best rates. The index refreshes those figures after each reading of the chain. The refresh had grown to one statement joining eight lists, and the hosted database joins at most five, so it refused the statement and the figures stood still. The refresh now joins two shorter lists and gives the same answer.

The tests did not notice, because the database they run on allows far more lists in one statement. The test databases of the index, the keeper, the alert service and the network watcher now refuse what the hosted database refuses, so such a statement fails before it is published.

The index also notes which build of each site is live again. It asked for each site's build file with a setting the hosted service does not support, so every request failed and nothing was noted. A redirect is still not followed.
