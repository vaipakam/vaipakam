## alpha05: change your vault's change delay, and the guardian's emergency path (#3281)

The vault code section on the Vault page now lets the owner set their own
change delay, the wait every later version change they ask for must pass. A
longer delay takes effect in the same transaction. A shorter one waits the
delay it replaces, then anyone may apply it; until then the section shows it
with its time, offers to apply it once due, and offers to keep the current
delay instead. Switching protected mode on, a lock or a new controller cancels
a shorter delay still waiting, and the review says so.

Every change is signed by the owner and sent to the vault code registry. The
finish card reads the registry back at the transaction's block, because a
withdrawn shorter delay leaves no event of its own.

The section also names the guardian's withdrawal of a version as the emergency
path: it is open only while the protocol is paused, and the section shows who
the guardian is, or says it could not be read.
