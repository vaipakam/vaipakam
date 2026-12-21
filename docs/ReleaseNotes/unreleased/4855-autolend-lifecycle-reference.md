### Auto-lend lifecycle recorded as the network readiness reference (#4855)

The keeper machine runbook now describes the Auto-lend lifecycle a network must pass before it is called ready for automatic lending: a keeper match, a partial repayment recommitted to the lender's slot, a full repayment rolled back into the slot, and a second keeper match funded by the rolled proceeds, all without manual steps.

It records the receipts of the two runs that passed on 21 December 2026, on Arbitrum Sepolia and BNB testnet, as the reference for later networks. Documentation only; no behaviour changes.

Advances #4855
