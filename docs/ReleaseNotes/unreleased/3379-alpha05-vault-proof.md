## alpha05 — posting signs the vault commitment (PR #4558)

Posting now asks the creator's own vault for consent, as the protocol requires since the vault commitment's second part: the post names exactly what it sets aside in the vault, and the vault checks the owner's signature before anything is put under a lien. alpha05's three posting flows (an offer or request on Lend and Borrow, an NFT listing for rent, and a rental request) now ask the wallet for one signature, in the vault's own domain, after any approval and before the post. The signature is free: it is not a transaction. Each flow's step counter counts it.

What is signed is built from the compiled offer layout, so a change to the offer's fields reaches the signature with the contract interface. What is set aside follows the protocol's one rule: a lender's largest amount or the NFT it lends, a rental request's rent for the whole term plus the buffer, or a borrower's collateral. A unit test holds the field list to the protocol's own type statement and the digest to the protocol's way of computing it.

The review before posting still runs the post as a dry run, but signs nothing: it runs with the signature assumed valid for this wallet only, so every other check the protocol makes (the open-offer limit, the value floor, the Terms) still answers in the review. The dry run just before the post carries the real signature and is the full verdict. When the vault's address cannot be read, the flow stops before asking for the signature and says so; a refused signature stops the flow and returns any approval it set, as a refused post always has.

The shared test harness posts the same way, so every scenario that posts an offer signs the commitment as a wallet does.

Advances #3379.

> Caveat: The connected app (apps/app) posts offers in several places and is not changed here; it fails closed on posting until it signs the commitment too.
