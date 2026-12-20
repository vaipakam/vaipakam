## App — "not on this network" read only from the revert itself (PR #4773)

The app hides a feature when a read shows the Diamond has no route for it.
That check looks at the revert's structure first (the Diamond's own
`FunctionDoesNotExist`), then fell back to matching the error's message text
for every error. For an error the viem library produced, the structural check
is already the answer, and its message can carry text a node wrote: a phrase
there could make a working feature look absent and hide it.

The text fallback now runs only for errors viem did not produce. A viem error
whose message merely quotes the phrase or the selector reads as "could not
read this now", never as "not on this network". The real revert, decoded or
not, is still recognised.

Closes #4645.
