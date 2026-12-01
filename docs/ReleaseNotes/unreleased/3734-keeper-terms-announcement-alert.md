# #3734 — the keeper tells committed wallets about a new Terms version

When a new version of the Terms of use is announced, a wallet that has not
accepted it will find, on the date it comes into force, that its open offers
and its Auto-lend stop filling and that a loan set to extend or roll no
longer starts a new term. Until now nothing told it so ahead of time.

A new keeper pass, the Terms announcement alert, looks at each network every
hour (and again the next minute while wallets are still waiting) while an
announcement is in its notice period. The networks share each run's time in
fair parts and take turns going first, so a slow network cannot hold the
others back for an hour. It looks at the wallets subscribed to
alerts on each network, and tells those that hold something the change
affects (an open offer, on the book or signed off it, an active Auto-lend
slot, standing instructions on a borrowing it owns, the exit instruction
among them, or a loan whose position it holds that is set to extend or
to refinance at its due date on its side, extension limits still waiting
out a protected account's delay included) and have not yet accepted a version that will count. The
message names the version, the date it comes into force (UTC), what stops
until the wallet accepts, and what does not, each only for what the wallet
holds: a loan set to extend or roll runs to its agreed end, and a standing instruction keeps running as set,
though setting or changing one waits until the wallet accepts and switching
one off is always open. Accepting is the wallet's own
small transaction; the keeper accepts nothing for anyone and writes nothing
on-chain.

Every source of a wallet's commitments is read in full. A wallet whose
commitments could not all be read is named in the run's report and read again
on a later run; it is never taken to have none.

Each wallet is told once per announcement. An announcement is its version
and its date, so a version withdrawn and announced again with a new date is
told again. A delivery that may succeed later
is tried again on the next run. A run looks at no more than 60 wallets, and
a daily limit per network (500 delivered alerts by default) bounds the whole
pass; a run that reaches it says how many wallets wait for the next day. The
pass ships switched off, behind its own switch.
