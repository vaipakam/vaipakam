## Thread — A new test network admin takes over the carried sanctions contracts inside the deploy plan

A fresh test network deploy carries on two contracts from the deployment before
it: the sanctions list the listing services work on, and the stand-in for the
second screen. The admin has to own both alone, or the later sanctions steps
refuse to run.

When the admin wallet changes, the admin before it starts the two transfers by
hand. The deploy plan now completes them: right after the preflight checks and
before anything is deployed, the admin accepts what is waiting for it, and the
plan reads back that it owns both with no transfer open. If the admin owns them
already, the step sends nothing. A contract that belongs to somebody else, with
no transfer to this admin, stops the deploy by name before anything is sent.

This changes no contract and only concerns test networks. No behaviour of the
platform changes.
