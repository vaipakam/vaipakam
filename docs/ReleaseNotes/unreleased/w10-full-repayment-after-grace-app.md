## Main app: repaying in full after the grace period

After its grace period a loan of tokens can still be repaid in full, until its
default or another close goes through. The loan page in the main app now follows
that rule from the contract's own answer. It keeps the repayment on offer and
says that a default can happen at any moment.

A part of the debt is taken after the grace period only while the loan waits
for a price. Otherwise the page says that only the whole debt is taken, before
anything is signed.

No funds move differently. A test compares the app's list of repayment states
with the contract's list, so both stay the same.
