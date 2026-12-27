# Account controls

## Root check

Settings, Portfolio and account notices share ProtectionCenter. The current wallet and the original account may be different. Build the screen from one block of vault reads, never from an alert or a locally remembered toggle. Keep the existing transaction workflow, wallet guards, simulation and receipt refresh. Loading, no vault and a failed read are distinct.

## Alternatives considered

A single switch collapses several independent permissions. A mandatory wizard would hide emergency actions and prevent a user returning halfway through a delayed change.

## Recommendation

Show the network, original account, vault, snapshot time and active state first. Keep emergency lock and open claim cancellation accessible without expanding setup. Show pending changes separately with dates and the difference between automatic activation and a required transaction. Group other actions by purpose. On small screens addresses wrap and actions stack. Never rely on color alone.

1. **Owner** opens Account controls. Creating a vault is a separate review. Under recovery address, the backup signs a short-lived proof for this original account and network. The owner verifies and reviews the address. A pending address can support enabling protection but cannot receive recovery funds yet.
2. **Withdrawal delay** uses the network bounds. Show the Ready balance consequence before review. Raising the delay is immediate. Lowering it waits the current delay and requires application. A lock leaves debts running. Unlock also waits and needs application. A queue can hold up disabling protection even if another change applies.
3. **Lost wallet** is a separate permission, initially off. The backup can request recovery only when eligible. Display the request and execution window. A pause or other chain condition can still prevent execution. The owner can cancel before execution.
4. **Permanent recovery** stays separate. Show the active destination, supported assets and current amounts. A later sweep has the same destination. Never infer zero from a failed read. The type-to-confirm step stays in place.
5. **Backup** enters the original address. Pending, unrelated and active wallets see different actions. A proof alone moves no funds. Switching accounts clears form state.

## Contract references and boundaries

See CanonicalSpec/vault.md sections 5 and 6 and rules VLT-600 and VLT-632. VaipakamVaultImplementation supplies the effective address and claim window. VaultProtection.finalizeSettings considers all mature changes in one call. VaultRecovery controls proof, claim and clawback. RecoveryClawbackFacet reports movable amounts. Changes can mature between reading and mining. Alert scans cannot confirm receipt. Signer administration, destination lists, replacement proposals and NFT recovery require separate workflows. This screen covers original accounts and the existing fungible asset inventory.

## Follow-ups

Track protocol issues [5088](https://github.com/vaipakam/vaipakam/issues/5088) for pending times, [5089](https://github.com/vaipakam/vaipakam/issues/5089) for locks and [5090](https://github.com/vaipakam/vaipakam/issues/5090) for replacement. Recheck the final interfaces and reads before expanding these flows. The screen uses the vault's reported timestamps and leaves final eligibility to simulation and execution. Signers and destinations are read-only. A failed role read must not hide the lock.

## Verification

Use the focused protection tests in TESTING.md. Recheck access on a replaced account and all four combinations of desktop, mobile, dark and light themes. Live notification receipt, genuine wallet pairing and network readiness need separate evidence.
