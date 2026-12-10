## Secured vault — the guardian's emergency revoke ends a waiting code change that names the revoked version (PR #4345)

When the guardian revokes a vault code version during a pause, a waiting code change can no longer apply if it names that version, either as the version it changes or as the successor it would run. The same goes for a waiting change that would make current the successor the guardian just made current. Before this change such a proposal stayed in its slot and blocked every new proposal until someone cancelled it by hand.

The revoke now ends that waiting change in the same call and states it with the existing cancellation event, naming the guardian. A waiting change that names neither version stays. This follows vault statement VLT-224.
