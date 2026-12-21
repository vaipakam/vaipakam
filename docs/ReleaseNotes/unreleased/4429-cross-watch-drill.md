## Keeper — machine cross-watch drill recorded (PR #4852)

The machine cross-watch now runs on the testnet third machine, armed on the owner's word, and watches the keeper primary, the services machine and the keeper standby every five minutes.

A drill with a fake machine that cannot answer sent exactly one silent message to the operators' chat after five minutes of silence, and the owner confirmed it arrived. Removing the fake machine sent no recovery message. The keeper runbook records the drill.

Advances #4429.
