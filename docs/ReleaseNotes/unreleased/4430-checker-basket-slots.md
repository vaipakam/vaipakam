## Thread — The chain checker compares every lending pair beside basket slots (advances #4430, #4537)

The independent checker compares what lenders can lend on each pair, as the chain holds it, with what the index shows. An Auto-lend slot that accepts a basket of collateral assets belongs to no pair, and the index's lend book answers pairs only.

The checker now leaves basket slots out of the pairs it asks for. When there are any, its status line counts them among what was not compared, so it never reads as agreement.

Each pair is also asked on its own. If the index refuses to answer for one, that pair is reported as not checked, a difference found there earlier stays open, and every other pair is still compared.
