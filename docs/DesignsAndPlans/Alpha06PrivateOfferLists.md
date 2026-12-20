# Phase 5 · One lending offer for selected wallets

Proposed integration requirements for the protocol team. Waiting for deployment. See [Phase 6](Alpha06PrivateOfferStages.md) for time-based access.

## Why

Today, signing five independent offers of 100 tokens can commit the lender to five loans totalling 500. A lender who wants to lend 100 to whichever eligible recipient acts first needs one signed amount and a single fill limit. Hiding extra links after a fill cannot enforce this across devices.

## Experience

Under **Who can take this offer?**, choose a saved list. Show its owner address, name, version and selected wallets for explicit review. Show one principal amount, collateral, APR, duration or due date, estimated fees and net proceeds, acceptance expiry, risks and the funding vault. State that signing reserves nothing. Each recipient gets a different link. Anyone with a link can read its terms. Only the intended wallet can use its proof during restricted access. An accepted loan and its transaction are public.

The lender signs once. Every link refers to that exact offer. A successful acceptance opens one ordinary loan between two wallets with independent vaults. All remaining links become unusable. A failed transaction consumes nothing. A confirmed cancellation stops every unfilled copy. A local deletion has no effect on-chain. If a fill wins a race with cancellation, show the resulting position.

## Interface and acceptance criteria

- Bind the accepted snapshot of 1–256 unique, nonzero addresses. Resolve names locally. Show the full selection before signing. No automatic changes when a saved list changes. Cancel and replace to change recipients.
- Use the exported signed-offer type and deployment domain. The proposed additions in order are `dueBy`, `takerRoot`, `listOpenAt`, `openToAllAt`. The list commitment is a bytes32 standard OpenZeppelin tree root using an ABI-encoded address leaf with the standard double hash. Require published fixtures for one, two, odd-count and 256 recipients. Agree on sorting, duplicate policy and the one-leaf empty proof.
- For immediate list access set only the root among the taker restrictions. Pass the individual path in `FillAuth.takerProof` outside the signature. Bind verification to the actual taker. Never attach the address file, other proofs or contact names. A separately named recipient uses no proof and is excluded from the tree.
- Use the same signed order hash and fill ledger across all recipients, funding paths and stages. Start with exact-size, single-fill loans. Apply eligibility, sanctions, fee caps, collateral, funding, consent, nonce and expiry checks at execution. Previews must agree with the execution refusal reason.
- Keep restricted offers out of public reads and automated matching. Test public search, activity, depth and caches before opening. Do not send private contacts or proofs to analytics. A wallet or its RPC can see preview requests. Provide local recovery of links and a cancellation path independent of a current list.
- Require exported ABIs, deployment addresses, signing fixtures, compatible preview, accept and cancellation selectors, error catalogue and a verified network capability before showing the option. A mismatch disables creation and acceptance. Document how outstanding earlier signatures can be checked and cancelled through migration. Never silently translate a signed offer.

## Release evidence

On a fork test bad proof, wrong wallet, duplicate/replayed use, frozen recipient snapshot, expired and cancelled offers, inadequate funds, unauthorized list updates, and two eligible takers competing in the same block. Exactly one can succeed. On testnet demonstrate one real acceptance, a refused second fill and a separate cancellation. Verify the lender and borrower positions, repayment and claims. Keep disabled until evidence is available.
