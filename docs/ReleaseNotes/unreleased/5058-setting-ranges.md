## Thread — Fixed ranges for three settings, and an unused role removed (#5058)

Three admin settings accepted any number. Each now has a range that no change can leave without new code: the lowest health factor for a repay-with-collateral order (1.0 to 2.0), the trade sizes used to judge how easily a token sells (1,000 to 100,000,000 PAD, still rising from the smallest to the largest), and when the treasury may convert a fee token (a value of 100 to 10,000,000 and a longest wait of 1 to 365 days). A value outside the range is refused, and the refusal names the setting and both ends. Zero still means the default. No default changed.

A few settings have no fixed range for a stated reason, such as limits counted in a token's own units. The settings guide now names each of them and says why.

The oracle-admin role is removed. It controlled nothing: price settings live on the price guard and change only through its own delayed changes. The handover, its checks, the shared queue reader, the watcher and the operations guides no longer mention it.

The treasury conversion settings now sit with the treasury's other functions in the code. Their names and behaviour are otherwise unchanged.

Closes #5058
