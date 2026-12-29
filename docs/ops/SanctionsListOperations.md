# Sanctions list operations

Operator detail for the sanctions screening the Diamond does. The public
admin settings page (`docs/ops/AdminConfigurableKnobsAndSwitches.md`,
mirrored on the website) carries only the setting itself:
`ProfileFacet.setSanctionsOracle`, who holds it, and what a flag blocks.
This file is not mirrored to the website.

## List source and composition

Any `IPlatformSanctionsList`; never Chainalysis's retired on-chain oracle.
It answers for the whole screen, which only opening steps ask, and for its own
record alone, which every other step asks (PLT-067). Only a flag in its own
record is ever recorded as confirmed.
Mainnets are meant to use Vaipakam's own `SanctionsList` — the OFAC SDN
digital-currency addresses kept on-chain under split roles (an automated adder may only list; the
multisig remover alone may delist, decided 2026-10-18), with the
source file's hash and publication date recorded per update, OR-composed
with RedStone's Sanctions Oracle where it is deployed (owner decision on
#2443, 2026-10-17). Where the adder runs is still open, and no
script configures a mainnet yet; testnets use the admin's
`TestnetSanctionsOverlay`. Zero leaves the
sanctions check fail-open during the deploy window (intentional);
non-zero enables Tier-1 sanctions screening on protocol entrypoints.
See CLAUDE.md "Retail-deploy policy" — sanctions ON, KYC + country-
pair OFF on the retail deploy.

## Services

The list is kept current by the two sanctions services in
`ops/sanctions/`: the adder lists new addresses and the delister proposes
delistings through `SanctionsDelistingTimelock`, which the Safe may veto.
Each runs with its own key and units beside the keeper. The update is
computed offline by `packages/contracts/scripts/ofac-sanctions-diff.mjs`.
See `ops/sanctions/` for setup, and `ConfigureSanctionsOracle.s.sol` for
pointing a Diamond at a list.

## Stopping an adder

When an adder lists addresses that OFAC's publication does not hold, or
its key may be exposed:

1. From a remover (the governance Safe), call
   `SanctionsList.stopAdder(<adder>)`. It acts at once, with no delay. The
   owner may call it too, but on a mainnet the owner is the Timelock, so
   only the remover is quick. Operators get an alert (`AdderStopped`).
2. Stop the adder service on its host.
3. Compare the list with the current publication
   (`packages/contracts/scripts/ofac-sanctions-diff.mjs`). The remover
   delists wrongly listed addresses, and applies new publications itself
   until an adder is appointed again.
4. Appointing an adder again (`setAdder(<adder>, true)`) is the owner's
   alone, so on a mainnet it waits out the Timelock.

Screening goes on throughout. `SanctionsDelistingTimelock` is a remover
too, but it can't stop an adder: the only change it makes on the list is a
delisting.
