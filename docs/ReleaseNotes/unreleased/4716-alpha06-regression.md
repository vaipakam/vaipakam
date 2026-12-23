## Alpha06 — Repeatable wallet and browser checks (PR #4953)

The regression suite runs lender and borrower journeys with disposable accounts on isolated chain snapshots. Browser tests exercise the built site through a wallet provider, check receipts and restore state between cases. They also cover closing a wallet dialog, retaining a refinance tab and recovering from a failed funding-window read without submitting a transaction (#4716, #4718, #4727).

Fast checks run on proposed changes. A separate release rehearsal exercises the browser journeys, and changes to user flows require corresponding tests and testing notes. Pinned archive reads can be reused by network and block identity. Recent-state checks refresh the selected block every six hours. The cache never preserves an account’s test transactions between runs (#4720, #4832).
