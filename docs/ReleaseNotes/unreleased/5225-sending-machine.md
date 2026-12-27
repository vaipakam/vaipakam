## Thread — A machine that sends only a signed deploy, and goes on after a stop (PR #5245)

A testnet deploy can now be sent by a separate small machine that sends only what GitHub has built, rehearsed and signed. This change holds its programs and its setup; the machine itself and its keys do not exist yet, and each waits for the owner's yes.

One program runs the plan. The rehearsal uses the same program, line by line, so the rehearsal tests what is later used on the real networks. The machine compiles nothing, holds no GitHub access, refuses every main network and every tag that is not signed or not on the main branch.

A deploy that is cut off in the middle can now go on. The program writes down every step before and after it runs. It never repeats a finished step, and after a power cut it waits until a person has looked at the network and said whether the open step should be repeated. A repeated step sends only the transactions that are not on the network yet, in the same order.

It also refuses to begin when one of the deploy wallets has sent anything since the rehearsal, because the new contracts would then get other addresses than the rehearsed ones. That is found before anything is sent.

At the end the code of every contract on every network is compared with the code that was rehearsed.

> Caveat: a hand step that sends a single transaction has no such memory. There a person has to look at the network before answering.

The programs a deploy calls no longer force their own exit. With the newer Node that GitHub's machines carry, a forced exit sometimes froze for good, which stopped one of our own checks and could have held a deploy.
