## A close costs the same whoever holds the position

A liquidation, a default or any other step that moves a position to its holder's vault lists the loan for that holder. The step now looks at one flag to see whether the loan is already listed, so its cost doesn't depend on how many loans the holder has.

A new pre-deploy check reads every list the platform keeps per wallet and refuses a step that walks one, unless the check names what bounds that list.
