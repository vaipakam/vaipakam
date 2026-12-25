## Thread — The launch check no longer depends on where a tree was built

The daily launch check compares the code of the contracts that sit at one
address on every network with the code this repository builds. On the test
networks it reported all of them as different, although the code is the same.

The compiler writes a fingerprint of its settings at the end of each contract,
and those settings name the folder the tree was built in. The same source built
on two machines therefore carries two fingerprints. The check now leaves out
exactly those bytes and still compares every other one, so changed code is
found as before.
