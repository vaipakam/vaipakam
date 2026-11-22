## Deploy step 4: the collateral listing executor and the sanctions list at handover

The collateral listing executor is the Seaport zone that the prepay
collateral sale trusts. Until now no deploy script created it. The Diamond
deploy now creates it on every chain, with these properties:

- It is built and initialized in one step, so nobody can initialize it
  first.
- It is bound to the Diamond, and the admin owns it.
- It approves exactly one conduit, the one the vault code fixes, on the
  vault code's Seaport.

Ownership is now two-step, so the handover to the timelock completes only
when the timelock accepts it.

The Diamond's executor setter now refuses an address that is zero, has no
code, or is bound to another Diamond. Unsetting the executor is no longer a
way to stop the listing path, because the pause does that.

The handover now also treats the executor as required on every chain. The
handover gate refuses any chain that does not record one, testnets
included. It also refuses a chain whose Diamond trusts a different
executor, or whose executor is bound elsewhere.

For the sanctions list, the handover first makes the governance Safe its
direct remover. It then removes the admin's adder and remover roles, and
moves ownership to the timelock. The gate checks all three. A production
chain must record a sanctions list before its handover passes.
