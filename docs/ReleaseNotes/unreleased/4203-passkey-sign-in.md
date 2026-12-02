## alpha05 — sign in with a passkey (#4203)

A person without a wallet can now sign in with a passkey. The passkey is the only key to a published, reviewed open-source smart account that owns the person's vault. Vaipakam writes no wallet code and holds nothing for it, and offers no recovery. The account is created from the key-safety page, or from Connect after the Terms. Setup offers three ways to control it, with none pre-selected: the passkey alone, the passkey plus protected mode (recommended for a new account), or the passkey plus a second signer, where every step needs both. The weak points are stated before the passkey is made and again in Settings, including that the passkey's own prompt does not show what is being signed.

The account pays its own fees, so setup shows its address and the most its creation can cost. It waits for that coin, then deploys the account with its first operation before any message is signed. The app treats the account as a passkey account only when the chain itself shows it was built as the app would build it: the pinned contracts and their code, the one module, the fallback handler, no guard, the owners and threshold, and the passkey's key with the pinned verifiers. That check runs again on every network before the first step there. A synced passkey finds its account on a new device the same way, from the chain, never from the app's own record.

Every step is shown in the app before the passkey is asked: each call decoded, the most it can cost, and when it expires. The account never delegatecalls anything but the pinned call-only batcher, and the app never signs a change to the account's signer, modules, guard, fallback handler, owners or threshold. Signatures last minutes. Relays are configured per build, behind the RPC proxy. With none, or when every relay refuses, the signed step is shown so any ordinary wallet can send it. The step is followed by the EntryPoint's own log, whoever sends it, and read as ended once its window has passed.

Closes #4203.

> Caveat: no relay is configured in any build yet; until the owner picks the services, every passkey step is sent from an ordinary wallet, and the RPC proxy's relay route is a follow-up.
> Caveat: adding an ordinary wallet as an owner from Settings is not built; the stated way out is to withdraw to an ordinary wallet.
