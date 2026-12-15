## Offer and slot edits name their own assets and term (PR #4409)

An offer edit's event now states the offer's subject next to the new figures: its lending asset, its collateral asset and its term in days. These three travel together as one group in the event. A lending slot's rate-terms event now also states the slot's longest term, which is the term its rate warnings are judged at. With these fields, the platform's own alert for an edit can name what was edited from the event alone. It no longer has to rebuild that from earlier records, which go wrong whenever the index is behind.

The alert rows and the app's notification detail read the new fields. The notice "this edit does not name the assets or the term" now shows only for an edit recorded before this change.

Advances #3719
