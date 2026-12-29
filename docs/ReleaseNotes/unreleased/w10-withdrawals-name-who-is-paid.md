## Withdrawals and recovery steps name who is paid (PR pending)

Every way of taking money out of a vault now names the address it pays, and pays only that one. During a long platform pause an account's recovery address, where one is in force, is the one paid; otherwise it is the owner's own wallet. The step works out which applies when it runs. If that is not the address the owner named, it refuses, shows both, and changes nothing. This holds for the withdrawal during a long pause, the ordinary withdrawal, and taking money out of the lending balance.

Moving a locked account's assets to its recovery address, and clearing a recovery address, name the address in the same way, and the owner's signature covers it.

Apps read who will be paid just before signing and show it to the owner.
