## Site — the NFT verifier in the top menu, and how to tell a fake one (PR #4364)

The public site now names the one test that separates the real position
verifier from a fake one. A line under the Security section's cards reads:
"Vaipakam's verifier never asks you to connect a wallet or sign anything.
If a verify page does, it is fake." It links straight to the real verifier
in the app. The line is translated into every language the site ships.

The NFT verifier also moves out of the "Verify" dropdown and becomes a
top-level link of its own, beside "Learn" and "Verify" on desktop and as
its own row in the phone menu. Someone sent a "verify your position" link
can find the real page in one look, without opening a menu. The link goes
to the same app page as before, through the same app-address helper, so it
still follows the app host switch.

This comes from the work against fake NFT pages. It changes only the public
site: nothing in the app or the contracts.
