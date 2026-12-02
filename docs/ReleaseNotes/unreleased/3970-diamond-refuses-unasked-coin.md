## Secured vault — the platform refuses the network's coin nobody asked for

The platform's main address used to take any plain transfer of the
network's own coin from anyone. Coin sent that way had no owner on the
platform's books and no way back to its sender. It is now refused: a plain
transfer reverts with the sender and the amount, and the sender keeps the
coin.

A step that asks for coin still takes it. Every payable step takes coin with
its own call and is unchanged. Only one step takes a plain transfer: the tier
push, whose cross-chain messenger returns the unspent fee to the platform.
That step names the messenger for the length of the call, and coin from
anyone else is still refused during it. The survey that found it covered
every place the platform sends coin out and every refund that could come back.

Coin forced in without a call, which no contract can refuse, is outside this
rule. No figure on the platform reads the raw balance except the tier push's
own before-and-after measure of its fee.

Closes #3970
