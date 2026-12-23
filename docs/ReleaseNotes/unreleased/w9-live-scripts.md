## Thread — Live test scripts match what the app now shows and sends

The borrower's automatic-extension limits now name the loan's borrowing whenever the loan is in one, also when it is the only loan there. They already did so for a borrowing of several loans, and the reserve's deposits did so for both. The app and the live script take that choice from one function.

The live script for automatic extension follows the same rule. A loan that is in no borrowing yet gets one when its limits are saved, so the script reads the borrowing again after that step and holds every later deposit, withdrawal and event to it. It also checks the borrower's limit on the added opening fee.

A live run reports how many transactions each wallet sent. That number now comes from the script's own plan of allowed steps, counting transactions and leaving signatures out.

The script that watches overdue-loan cards on the deployed site now knows every text the card can show and all four confirmation receipts, from one table checked against the app. A sale the card offers is judged by the chain facts at the block the card names. A trial run without exchange routes describes a different transaction, so it no longer counts for or against a sale.

In the refinance script, the request a borrower sends must carry exactly the terms that borrower signed, the expiry included.

None of these scripts has been run on a live network with this change.
