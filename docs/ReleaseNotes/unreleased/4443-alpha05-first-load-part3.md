## alpha05 first screen loads half as much (#4443 part 3) (PR #4944)

A first visit to alpha05 now downloads about 694 kB of compressed scripts
and styles before the first screen can act, down from about 1,437 kB. The
speed checks from part 2 found that the first screen took about 11.7 seconds
on the slow phone profile with nothing cached, nearly all of it spent
downloading.

Three things the first screen did not need now load when they are used. The
wallet picker and its libraries load when the reader presses Connect, and
the app starts fetching them at that press. The passkey confirmation loads
when a passkey step waits for an answer. The whole contract interface, about
82 kB compressed, loads only with the pages that read it (the governance and
console pages, and the passkey confirmation).

The build also stopped forcing two vendor groups onto the first screen. They
had pulled in code that only those on-demand parts use, including a second
copy of the chain library.

If the wallet picker cannot load, the Connect area says so and asks the
reader to check their connection and reload. If the passkey confirmation
cannot load, the step is declined and the reader is told why: the passkey
never signs what it has not shown.

The first-load budgets are lowered to the new figures. The contract
interface budget now also counts the interface data that travels inside
other first-screen files, which it missed before.

Advances #4443.
