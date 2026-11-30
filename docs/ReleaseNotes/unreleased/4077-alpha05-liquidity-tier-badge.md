## Asset trust badge from the protocol's own liquidity tier (alpha05) (PR #4082)

Advances #4077.

When a borrower or lender picks a token in alpha05, the trust badge now shows the tier the protocol itself measures on chain, not a label taken from an outside list. The badge names the liquidity tier (0 to 3) and the measurement behind it: the largest configured sale size a simulated sell absorbs within the configured slippage. Where the keeper's confidence check has confirmed less so far, the badge says that a new loan uses the lower tier. A token at tier 0 is stated plainly as having no depth tier, and the badge says separately whether the platform still prices it (it is then counted at its value under the terms set for tier 0) does not count it as liquid (it is then worth nothing for a loan), or finds its price sources disagreeing (it then states no value until they agree). A tier the app could not read is said to be unread rather than guessed.

Outside market-size rankings are now an optional extra line. A rank shows only where the index holds a source's list that is at most two days old, and it names that source. With no fresh list nothing is said about rank at all, so a token is never marked "unranked" as a warning. The possible-copy and lists-disagree warnings now rest only on fresh lists.
