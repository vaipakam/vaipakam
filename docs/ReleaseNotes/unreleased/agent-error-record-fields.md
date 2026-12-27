## Error records are cleaned on every field

The error-record endpoint now applies the shared address shortening to every
free-text field before capping it, derives the shortened wallet from the
checked address itself, refuses a wallet that is not an address, and keeps
loan, offer and error-code fields only in their exact formats. Records already
stored expire under the existing retention rule.
