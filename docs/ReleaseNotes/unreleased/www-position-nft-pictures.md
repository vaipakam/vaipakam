## Website — our own copy of the position NFT pictures

The 17 approved position NFT pictures now ship with the website under its
`nft` folder: the collection picture, the default picture for each side, and
one picture per side and status (offer open, active, repaid, defaulted,
liquidated, closed, settlement pending). Each is 1000 by 1000 and shows the
side and status only, with no amount, id or link.

They are the website's own copy. The contract's picture links will point at
the IPFS copies of the same files, set during deploy, so wallets and
marketplaces do not depend on the website. The existing default picture and
its cache rule are unchanged.
