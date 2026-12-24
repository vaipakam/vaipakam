## Thread — The deploy readback accounts for what a recorded contract was made with

After a deploy, the readback compares every contract the run created with the address records. Some contracts are made on the way to a recorded one and had no rule: the one-use step of a same-address deploy, the vault code set with its three parts, and the launch gate with its two companions. The readback reported them as unaccounted for.

It now accepts such a contract only when that can be proven. The first contract a one-use step made must be a recorded one. The vault code set must name the same three parts as the recorded vault code. The launch gate must sit at the address this build gives it, and it names its companions itself. A name alone is never enough, and a read that fails or an answer that differs leaves the contract reported as before.

The deploy's input fingerprint also no longer counts the desktop login session's own socket address. That name only shared an ending with the role addresses, and it made the same settings give one fingerprint in a login shell and another in a service.
