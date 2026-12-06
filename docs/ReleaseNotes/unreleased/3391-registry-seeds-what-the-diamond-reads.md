## The protocol registry holds only what the Diamond reads (#3391)

A fresh deploy no longer has to wait out a three-day delayed change before it is usable. The protocol registry is built with every entry the Diamond reads already set: the price guard, and the rate reference on a chain that has one. The deploy checks each reads back, and the deploy test now checks the rate reference too.

The three entries that were meant for the vault (the backstop, the swap adapters and the marketplace conduits) are retired. Since the vault was changed to check outcomes rather than trust addresses, nothing reads them: the backstop, the order protocol and the default conduit are fixed in the vault's code, and the Diamond keeps its swap adapters itself. An entry nothing reads would only invite a setting nobody checks, so the names are gone and the deploy's description no longer promises a readiness check that does not exist.

Closes #3391.
