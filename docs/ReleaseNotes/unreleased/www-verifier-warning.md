## Site — how to check a position, without a wallet (PR #4364)

The Security section of the public site now says how to check a position:
"To check a position, open it in the Vaipakam app at app.vaipakam.com.
Viewing a position never needs a wallet connection or signature." The
address is a link to the app. It is read from the same app-address helper
the rest of the site uses, so the text and the link follow the app host
together. The line is in every language the site ships.

The line comes from the work against fake NFT pages. A fake "verify your
position" page needs a wallet connection or a signature to do harm. Opening
a position in the app never asks for either, so the line gives readers a
test they can apply. There is no separate verifier page to point to, by
owner decision, and the top menu is unchanged.

Only the public site changes. Nothing in the app or the contracts changes.
