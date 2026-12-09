## Vault code — security versions, patch successors and a bounded emergency switch (W6)

Every vault code version now records its class when it is registered: a
feature version, or a security version that names the version it patches and
the hash of its review note. Both are readable on the vault code registry and
are carried in the registration and proposal events, so an alert can tell a
vault owner exactly what their vault would run.

A revoked version can now name a successor whether or not it is the current
version. A vault pinned to a revoked version runs the security patch named for
it, following a chain of patches at most eight steps long, and keeps the
features its owner chose; it falls back to the current version only when no
patch is named. A feature version can never be named as the successor of a
version that is not current, so a feature version never overrides a pin.
Every named successor must have been registered for the full code delay
(seven days), on every path.

The guardian's emergency revoke, which works only while the platform is
paused, may now move vaults only onto a security version that patches the
version it revokes. It can no longer move vaults onto a feature version, or
send the vaults pinned to a version back to the current one. These are the
owner's decisions of 2026-11-09 on the vault code registry.

The registry is not upgradeable, so this reaches a chain by fresh deploy.

Closes #3536.
