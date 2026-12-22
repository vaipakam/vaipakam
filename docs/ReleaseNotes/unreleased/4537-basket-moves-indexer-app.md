## Indexer, agent and app fixes — Basket collateral added or released shows in the app (#4537)

The holder of a basket loan can add to one of its collateral assets or release part of one. The indexer now follows both steps. It does not take the new amount from the event: the step marks the loan as changed, and the indexer reads the loan's collateral from the chain again at a settled block. Until it has, the loan's collateral is served as not read, never as the old figure.

Both steps appear in the connected app's activity history, in every language, with the asset and the amount that moved. The collateral normally sits in the holder's own vault. When it sits in another wallet's vault, the row names that wallet, for an addition as the vault that received it and for a release as the vault that held it.

A lender selling their side of a basket loan lists it as an offer that names the loan's assets with no amounts, because the loan holds them. The indexer now serves such a listing with the loan's own collateral, so no surface shows it as backed by nothing. When the loan is not known or its collateral is not read yet, the listing says so.

Advances #4537. Basket loans stay switched off on every network.
