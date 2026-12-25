## Thread — The launch check reads the vault proxy's code hash

Every user's vault address comes from the hash of the vault proxy's creation
code. A user has the same vault address on every network only if that hash is
the same on all of them. The address plan now records the hash for the test
networks, and the launch check compares each network with it. For the main
networks nothing is recorded yet, so the check reports it as unknown until the
first of them is deployed.

The check also reads that the position token and the vault beacon name the
network's own Diamond. Both are values fixed at deployment, which the comparison
of the code leaves out.
