## alpha05: the runner line names the network scan, not the loan (PR #4798)

The line under a borrowing's standing and exit instructions that says when the platform's automatic runner last reported now reads "Last scan of this network". The keeper reports each pass once per network, not per loan, so the old wording could be read as saying this loan was looked at, which the report does not show.
