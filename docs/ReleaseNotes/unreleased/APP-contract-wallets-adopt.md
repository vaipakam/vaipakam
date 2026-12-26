## Smart-contract wallets can add tokens that arrived outside the app

The page that adds tokens which reached a vault outside the app now serves every kind of wallet. A smart-contract wallet, such as a Safe, signs the declaration in its own way, and the network asks that wallet whether the signature is its own. The notice that such wallets can't use the page is gone.

After the signature and before anything is sent, the page now asks the network whether the step would go through. If the wallet did not confirm the signature, or the time limit on the declaration passed while approvals were collected, the page says so and returns to the review, and nothing is sent. If the network can't be reached for that question, the step goes on to the wallet as before.

The two refusals now have plain words of their own in the shared list of error messages.
