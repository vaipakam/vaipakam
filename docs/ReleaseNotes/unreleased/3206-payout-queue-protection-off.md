## Thread — The payout queue is on the Protection page with protection on or off (#3206)

A withdrawal over the platform's withdrawal limit waits in the account's payout queue before it is paid, also when vault protection is off. The Protection page now lists that queue in both cases.

Each row shows the amount, the address it pays, its request code and when it can be released. The owner can cancel it, which keeps the asset in the vault. Once it is ready, anyone can release it to the address shown.

With protection off, the page also explains why a withdrawal waits there, and that a release can pay part of it while the limit has little room. When nothing waits, the page shows only the option to turn protection on. When the queue can't be read, it says so.

No contract changes, and no funds move differently.
