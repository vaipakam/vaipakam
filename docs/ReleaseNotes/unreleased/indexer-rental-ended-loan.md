## The rental feeds follow the loan's status

The two public rental feeds now leave out a rental once the indexer knows its
loan has ended, including an ending found by the reconciliation check rather
than by an event. A rental with no stored loan record is shown as before.
