## alpha05 — accepting is proven to your own vault (PR #4944)

When you accept an offer, take a rental or take a rental request in alpha05, your wallet now signs the acceptance to your own vault rather than to the platform's main contract. The prompt shows the vault's name ("Vaipakam Vault") and your vault's address. It no longer shows "Vaipakam AcceptOffer" and the platform contract's address.

What you sign is the same set of terms as before, taken from the offer as stored on chain. It also names what the acceptance sets aside in your vault, so the vault will hold nothing for terms you did not sign. If you have no vault yet, the prompt names the address where the acceptance will create it.

Advances #3379.
