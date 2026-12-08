## Indexer, agent and app fixes — the NFT checker takes a link or a wallet (PR #4363)

The NFT verifier no longer has a token-number box. Token numbers repeat on every network and on every NFT contract, so a number alone could not say which token someone was offered. The page now has one paste box that takes either a token link from a marketplace or block explorer (OpenSea, Magic Eden, Rarible, the Etherscan family and Blockscout), read into network, contract and token number, or a wallet address, checked against its EIP-55 checksum when it carries one. A link to any contract that is not the Vaipakam position contract gets a red "Not a Vaipakam position" verdict that names the contract it points to beside ours.

A pasted wallet lists only the Vaipakam positions it holds, on every network this site serves (mainnets on the live site, testnets on the test site), one card each with the side, status, loan and lock. Candidates come from the indexer's holder records, and each is checked on chain before it is shown, in one Multicall3 aggregate per network through the app's read transport, never the visitor's wallet. Each network gets one line: a count, "none", or "Couldn't check <network> right now". A network that could not be read is never shown as empty, and "This wallet holds no Vaipakam positions on any of our networks" appears only when every network answered. The page states that the indexer can trail the chain by a few minutes, with each network's current lag when it can read it, and that a token not listed is not a Vaipakam position.

The full check of one token now lives at /nft/<network>/<id>, which the position page links to, and shows the holder's full address with its start and end marked. The old /nft/<id> lands on the network reads target. The page also carries one plain line: Vaipakam's verifier never asks you to connect a wallet or sign anything, and a verify page that does is fake.

Because the wallet check makes the two indexer holder routes callable by anyone, both now carry a per-IP budget of 60 a minute that fails closed like the other limiters, and a 200 answer is kept at the edge for 30 seconds per address, network and page. Pages are bounded (200 rows each, three pages per route per network on the app side, 100 tokens checked per network). When the budget is spent the page says "Too many checks, try again in a minute".

> Caveat: a position received in the last few minutes, or one that changed hands within the 30-second edge cache, can be missing from a wallet's list until the indexer catches up; the page says so.

Closes #4358
