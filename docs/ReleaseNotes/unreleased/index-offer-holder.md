## An offer's holder is read again until the chain answers

When the indexer completes an offer's details but cannot read who holds its
position, it now keeps the row queued instead of treating it as finished. Once
the read answers, the holder is written on the offer and on any loan opened
from the same position.
