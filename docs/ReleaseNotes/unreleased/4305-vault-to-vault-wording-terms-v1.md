## Vault-to-vault wording, and the Terms start again at version 1 (#4305)

The app, the website, the share images, the public data API's description, the
icons' descriptions and the repository's own descriptions no longer call
Vaipakam a "peer-to-peer" or "P2P" lending platform, and no longer say
"person-to-person". They describe it as non-custodial, vault-to-vault lending
and borrowing at a fixed rate and term that the lender and borrower agree, with
no pool and no middleman. The app's ten editions say the same thing in their
own words. The website's search no longer matches "p2p".

A new check in the app, website, alpha05, agent and indexer typechecks refuses
those words, including the translated forms the editions used, so they cannot
return.

Because the platform is prelive, the Terms of Service start again at version 1
with the fresh deploys. Version 1 is the last test edition's text with one
change: its opening line now reads "a non-custodial, on-chain protocol for
vault-to-vault lending, borrowing and NFT rental". The test editions 1 to 4 are
no longer served; git keeps their texts. The rules that keep a published
version frozen are still tested, against sample versions. The testnet deploy
plan now names version 1, and the governance runbook states the order for a
fresh deploy: the website serves version 1 first, then the chain publishes it,
then the chain's record is read back.
