## Thread — Adding to a basket top-up reserve signs the vault commitment in alpha05

On wave 9, a borrowing's reserve is funded only with the owner's own signature, made in the owner's own vault over exactly the token and the amount (#3379 B3 part 2c-3a). The basket loan top-up screen in alpha05 was written before that rule, so its "Add to the top-up reserve" step would have been refused. It now asks for the signature between the approval and the transaction.

The signature names the top-up token the owner chose for the basket. What is signed and what is sent come from one shared value, so the two cannot differ. The review counts the extra free signature among its prompts, and its dry run assumes the signature, so every other check runs before anything is signed. The signature moves nothing, is good once and lapses at its deadline. If the step stops after an approval, the approval is put back as before.

When a top-up step is refused or stopped, the message now speaks of the step; it used to speak of a repayment.

Advances #3379 and #4537.

The activity page in alpha05 now also has words for the record made when a loan's term is worked out from its offer's due-by date.
