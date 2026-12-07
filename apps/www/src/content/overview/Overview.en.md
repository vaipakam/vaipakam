# Welcome to Vaipakam

Vaipakam is a vault-to-vault lending platform. You lend assets and earn
interest. You borrow assets and post collateral. You rent NFTs and the
owner gets daily fees. Everything happens directly between two
wallets, with the smart contracts holding the assets in the vault until
the loan or rental ends.

This page is the **friendly tour**. If you want technical depth, use
the **User Guide** tab for per-screen help, or the **Technical** tab
for the full whitepaper. If you just want to know "what is this and
how do I use it" — keep reading.

---

## What you can do

Vaipakam is for four kinds of people:

- **Lenders** — you have an asset (USDC, ETH, USDT, etc.) sitting
  idle. You'd like it to earn interest on terms you set. You post a
  lender offer; a borrower accepts; you earn interest on your terms.
- **Borrowers** — you need cash for a few days, weeks, or months and
  you don't want to sell your collateral (because you think it'll go
  up, or because it's an NFT you can't part with). You post your
  collateral; you get the loan; you pay it back at the agreed rate.
- **NFT owners** — you have a valuable NFT that grants in-game or
  in-app utility. Selling it would mean losing the utility forever.
  Renting it out lets someone else use it for a few days while you
  keep ownership and collect daily rent.
- **NFT renters** — you want temporary access to an NFT (a game asset,
  a membership pass, a domain) without paying full price. You rent it,
  use it during the rental window, and the owner keeps the asset.

You don't sign up. You don't fill in a profile. You connect a wallet
and you can lend, borrow, or rent.

---

## How a loan works (concrete example)

Say you have **1,000 USDC** sitting in your wallet on Base. You'd
like to earn interest. Here's the full lifecycle.

### Step 1 — Create an offer

You open the Vaipakam app, connect your wallet, and click **Create
Offer**. You're a lender, so you fill in:

- I'm lending **1,000 USDC**
- I want **8% APR**
- Acceptable collateral: **WETH**, with **maximum 70% LTV**
- Loan duration: **30 days**

You sign one transaction. Your 1,000 USDC moves from your wallet into
your **Vaipakam Vault** (a private vault that only you control). It
stays there until a borrower accepts your offer.

### Step 2 — A borrower accepts

Maybe an hour later, someone else sees your offer in the **Offer
Book**. They have WETH and want to borrow USDC against it for a
month. They click **Accept** and post WETH worth, say, $1,500
(an LTV of about 67% — under your 70% cap, so the offer accepts).

The instant they accept:

- Your 1,000 USDC moves from your vault to theirs
- Their WETH is locked in their vault as collateral
- Both of you receive a position NFT — yours says "I'm owed 1,000 USDC
  - interest"; theirs says "I'm owed my WETH back when I repay"
- The loan clock starts ticking

A small **Loan Initiation Fee** (set by the loan's term; see the fees below) is taken from the loaned
amount and routed to the protocol treasury. So the borrower receives
`{liveValue:exampleBorrowerReceives}` USDC, not 1,000. (Holding **VPFI** reduces this fee — provided
the borrower has turned on the fee-discount setting and the lent asset is
liquid — so they keep more of the 1,000. The discount comes off the fee
itself rather than being paid back later. More on VPFI below.)

### Step 3 — Time passes; the borrower repays

After 30 days, the borrower owes you the principal plus interest:

```
Interest = 1,000 USDC × 8% × (30 / 365) = ~6.58 USDC
```

They click **Repay**, sign a transaction, and 1,006.58 USDC moves
into the loan settlement. From this:

- You receive **`{liveValue:exampleLenderNet}` USDC** (principal + interest minus a `{liveValue:treasuryFeeBps}`%
  Interest Fee, the platform's share of the interest a lender receives, taken on the interest portion only)
- The treasury receives **`{liveValue:exampleTreasuryYieldFee}` USDC** as the Interest Fee
- The borrower's WETH is unlocked

Those figures are rounded to the cent. The exact interest is
6.575342 USDC and the exact Interest Fee `{liveValue:exampleTreasuryYieldFeeExact}` USDC, so subtracting
one rounded number from another leaves you a cent off — the protocol
settles on the unrounded amounts.

You see a **Claim** button on your dashboard. You click it and the
`{liveValue:exampleLenderNet}` USDC moves from settlement into your wallet. The borrower
clicks claim and their WETH moves back to their wallet. The loan is
closed.

### Step 4 — What if the borrower doesn't repay?

Two things can go wrong, and the protocol handles each automatically.

**The collateral price crashes mid-loan.** Vaipakam tracks every
loan's **Health Factor** (a single number that compares collateral
value to debt). If it dips below 1.0, anyone — yes, anyone, including
a passing bot — can call **Liquidate**. The protocol routes the
collateral through up to four DEX aggregators (0x, 1inch, Uniswap,
Balancer), takes the best fill, pays you back what you're owed, gives
the liquidator a small bonus, and returns any leftover to the
borrower.

**The borrower disappears past the due date.** After a configurable
**grace period** (an hour for short loans, two weeks for year-long
ones), anyone can call **Default**. Same liquidation path runs.

In rare cases — every aggregator returns a bad price, or the
collateral has crashed badly — the protocol _refuses to dump_ into a
bad market. Instead, you receive the collateral itself plus a small
premium, and you can hold or sell it whenever you choose. This
**fallback path** is documented up front and you accept it as part of
the loan terms.

### Step 5 — Anyone can repay

If a friend or a delegated keeper wants to pay off your borrower's
loan, they can. The collateral still goes back to the borrower (not
to the helpful third party). It's a one-way door: paying for someone
else's loan doesn't get you their collateral.

---

## How NFT rentals work

Same flow as a loan, with two differences:

- **The NFT stays in the vault**; the renter never holds it directly.
  Instead, the protocol uses **ERC-4907** to give the renter "user
  rights" on the NFT for the rental window. Compatible games and apps
  read user rights, so the renter can play, log in, or use the NFT's
  utility without owning it.
- **Daily fees auto-deduct** from a prepaid balance. The renter prepays
  the entire rental upfront plus a 5% buffer. Each day the protocol
  releases that day's fee to the owner. If the renter wants to end
  early, the unused days refund.

When the rental ends (by expiry or by default), the NFT returns to
the owner's vault. The owner can then re-list it or claim it back to
their wallet.

---

## What the protocol does, and what risk remains

Lending and borrowing on Vaipakam carries risk: smart-contract bugs,
price moves and thin markets can all cost you money. The protocol has
several layers built in, and each one has limits:

- **Per-user vault.** Your assets sit in your own vault, a smart
  contract that belongs to your wallet, and they are never mixed with
  other users' funds. Only you can withdraw from it. The platform moves
  what it holds only under the loans and offers you agree to, and any
  change to the vault's code is announced at least 7 days before it
  applies. A pause, account protection or the withdrawal limit can
  delay a withdrawal.
- **Health Factor enforcement.** A loan can only start if collateral
  is at least 1.5× the loan value at origination. If the price moves
  against the borrower mid-loan, anyone can liquidate before the
  collateral is worth less than the debt — protecting the lender.
- **Multi-source price oracle.** Prices come from Chainlink first,
  then cross-checked against Tellor, API3, and DIA. If they disagree
  by more than a configured threshold, the loan can't open and an
  ongoing position can't be liquidated unfairly. An attacker would
  need to corrupt **multiple independent oracles in the same block**
  to fake a price.
- **Slippage cap.** Liquidations refuse to dump collateral at worse
  than 6% slippage. If the market is too thin, the protocol falls
  back to giving you the collateral directly.
- **L2 sequencer awareness.** On L2 chains, liquidation pauses
  briefly when the chain's sequencer just came back from downtime, so
  attackers can't use the stale-price window to grief you.
- **Pause switches.** Every contract has emergency pause levers so
  the operator can stop new business in seconds if something looks
  wrong, while existing users can still wind down their positions.
- **Audit pending before mainnet.** Mainnet deployment requires third-party security review before launch. Audit reports will be published when available. No bug bounty programme is offered.

You should still understand what you're signing up for. Read the
combined **risk consent** that appears before every loan — it
explains the abnormal-market fallback path and the in-kind settlement
path for illiquid collateral. The app won't let you accept until you
tick the consent box.

---

## What does it cost?

Two fees, both tiny:

- **Interest Fee — `{liveValue:treasuryFeeBps}`%**, the platform's share of the interest a lender receives. It is
  taken from the **interest and late fees** you receive as a lender,
  never from the principal. On a 30-day 8% APR
  loan of 1,000 USDC, the lender receives ~6.58 USDC of interest, of
  which ~0.132 USDC is the Interest Fee at the default rate.
- **Loan Initiation Fee** — a share of the lending amount set by
  the loan's term, paid by the borrower at origination:
  `{liveValue:loanInitiationFeeBps}`% for a term of up to `{liveValue:lifBaseTermDays}` days, rising
  evenly to `{liveValue:lifYearlyBps}`% at `{liveValue:lifYearDays}` days, and beyond that
  `{liveValue:lifYearlyBps}`% for every `{liveValue:lifYearDays}` days of term, pro rata.
  On the 30-day 1,000 USDC loan above, that's `{liveValue:exampleInitiationFee}` USDC.

Both fees can be **discounted up to `{liveValue:tier4DiscountBps}`%** by holding VPFI in the vault
(see below). On default or liquidation, recovered funds go toward
the lender's principal first; the **Interest Fee** applies only to the
interest / late-fee portion of what is actually recovered above
that principal. If the recovery doesn't even cover the principal,
no **Interest Fee** is taken at all. One separate charge does apply in
that scenario: when collateral is sold on a market to cover the
debt, a small **liquidation handling charge** (2% of the sale
proceeds by default) is deducted before the proceeds are applied to
the debt — it covers the cost of running the forced sale, and it
applies whether or not the sale fully covers the principal.

There are no withdrawal fees, no idle fees, no streaming fees, no
"performance" fees on principal. In normal use — lend, borrow,
repay, withdraw — the only money the protocol takes is the two
numbers above; the liquidation handling charge only ever arises on
a forced collateral sale after a default or liquidation.

> **Note on blockchain network gas.** When you create an offer,
> accept a loan, repay, claim, or do any other on-chain action, you
> also pay a small **network gas fee** to the blockchain validators
> who include your transaction in a block. That gas fee goes to the
> network, **not to Vaipakam** — it's the same fee you'd pay sending
> any token on the same chain. The amount depends on the chain and
> on network congestion at the moment, not on the size of your loan.
> The platform fees above (Interest Fee `{liveValue:treasuryFeeBps}`%
> and the Loan Initiation Fee) are
> entirely separate from network gas and are the only charges the
> protocol itself collects.

---

## What's VPFI?

**VPFI** is Vaipakam's protocol token. It does two things:

### 1. Fee discounts

If you hold VPFI in your vault on a chain, it discounts your
protocol fees on loans you participate in on that chain:

| VPFI in the vault                                              | Fee discount                    |
| ----------------------------------------------------------- | ------------------------------- |
| `{liveValue:tier1Min}` – `{liveValue:tier2Min}` (exclusive) | `{liveValue:tier1DiscountBps}`% |
| `{liveValue:tier2Min}` – `{liveValue:tier3Min}` (exclusive) | `{liveValue:tier2DiscountBps}`% |
| `{liveValue:tier3Min}` – `{liveValue:tier4Min}`             | `{liveValue:tier3DiscountBps}`% |
| Above `{liveValue:tier4Min}`                                | `{liveValue:tier4DiscountBps}`% |

Discounts apply to both lender and borrower fees. Your tier is a
**time-weighted average of what you have held over a recent window
of up to 30 days**, counted from when your current holding began.
It is then **held down to the lowest tier you fell to at any point
since that holding began**, looking back up to 30 days — a dip
counts even if you top up again the same day, and that look-back is
its own history, not the averaging window above. No discount is
earned at all until you have held a non-zero balance **continuously**
for a minimum number of days; letting it reach zero restarts that
clock. Both the window and that minimum are protocol settings.

So topping up just before a loan ends doesn't help. Note which rule
does the work: if you have been holding for a while, the minimum
period is already satisfied and does not stand in the way — it is
the lowest-tier rule that keeps your rate at what you actually
sustained.

### 2. Platform interaction rewards

Every day, a fixed allocation of VPFI is shared among lenders and
borrowers in proportion to the **interest** on their own loans. You earn a share if you earned interest as a lender, or
if you paid interest cleanly as a borrower (no late fees, no
default).

The daily allocation is largest in the first six months and tapers
over seven years. These rewards are usage rebates sized by your own
activity, not a return on holding VPFI.

### How to get VPFI

Two paths:

- **Earn it** — by participating (interaction rewards above).
- **Bridge it** — VPFI is a Chainlink CCIP CCT token, so it moves
  between supported chains using the official bridge. You can also
  acquire VPFI on the open market wherever it trades.

---

## Which chains?

Vaipakam runs as an independent deployment on each supported chain:
**Ethereum**, **Base**, **Arbitrum**, **Optimism**, **Polygon**.

A loan opened on Base settles on Base. A loan opened on Arbitrum
settles on Arbitrum. There's no cross-chain debt. The only thing that
crosses chains is the VPFI token and the daily reward denominator
(which makes sure rewards are fair across busy and quiet chains).

---

## Where to start

If you want to **lend**:

1. Open the Vaipakam app, connect your wallet.
2. Go to **Create Offer**, pick "Lender".
3. Set your asset, amount, APR, accepted collateral, and duration.
4. Sign two transactions (one approval, one create) and your offer is
   live.
5. Wait for a borrower to accept. The dashboard shows your active
   loans.

If you want to **borrow**:

1. Open the app, connect your wallet.
2. Browse the **Offer Book** for an offer that matches your
   collateral and the APR you can pay.
3. Click **Accept**, sign two transactions, and you receive the loan
   amount in your wallet (minus the Loan Initiation Fee).
4. Repay before the due date plus grace period. Your collateral
   unlocks back to your wallet.

If you want to **rent or list an NFT**:

Same flow, but on the **Create Offer** page you pick "NFT rental"
instead of ERC-20 lending. The form will guide you.

If you just want to **lower your protocol fees**, add VPFI to your
vault on the **Dashboard** page. Your fee-discount tier starts to count
after a short minimum holding period (three days by default).

---

## A note on what we _don't_ do

A few things that other DeFi platforms do that we deliberately
**don't**:

- **No pooled lending.** Every loan is between two specific wallets
  with terms they both signed up for. No shared liquidity pool, no
  utilization curve, no surprise rate spikes.
- **No shared vault.** Your assets sit in your own vault, not in a
  shared one. The platform moves them only under the loans and offers
  you agree to.
- **No unannounced upgrades.** Any change to the vault's code is
  announced at least 7 days before it applies.

---

## Need more?

- The **User Guide** tab walks through every screen of the app one
  card at a time. Good for "what does this button do?" questions.
- The **Technical** tab is the full whitepaper. Good for "how does
  the liquidation engine actually work?" questions.
- The **FAQ** page handles the most common one-liners.
- The Discord and the GitHub repo are both linked from the app
  footer.

That's Vaipakam. Connect a wallet and you're in.
