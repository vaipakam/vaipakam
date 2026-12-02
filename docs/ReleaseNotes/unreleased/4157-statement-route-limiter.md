## Indexer — per-caller limit on the wallet statement reads (PR #4177)

The indexer's two wallet statement reads, the activity statement and the lender's own share shown beside it, now take a per-caller budget before they do any work. Every other public read already took one. Each statement read runs several bounded queries, so a single request is cheap, but until now nothing limited how many requests one caller could send.

The two reads share one budget of 120 requests a minute per address, with its own namespace. The app's JSON download walks at most 40 pages of one statement, so the budget covers a whole download with the page's own reads beside it. Like every limiter here it fails closed: a caller over the budget is told so (429), and a deployment missing the limiter, or one whose limiter cannot answer, refuses with a named 503 rather than serving without a limit.

A new structural test checks every caller budget the indexer takes. Each must be declared in the Worker configuration under its own namespace, and must be carried into the environment the routes receive. A budget left out of either would make its route refuse every request, and the routes' own tests could not see that, because they build their environment by hand.

> Caveat: a statement page that runs out of budget mid-download reads as "could not be read" in the app, which does not yet name the limit.

Closes #4157
