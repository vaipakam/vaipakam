## Thread — GitHub prepares and signs a deploy (PR #5242)

A deploy of the contracts can now be built, checked and rehearsed on GitHub. It starts when the owner puts a deploy tag on a commit of the main branch, and the rehearsal waits for the owner's approval. GitHub sends nothing and holds no wallet key; a separate machine sends later.

When every part passed, GitHub publishes the result under the tag: the verdict, the plan, the report, the settings, the compiled contracts and a signature over all of them. The deploy scripts accept it only when the signature comes from this one workflow, for that tag and that commit, and the commit is on the main branch. They then deploy exactly the compiled contracts that were checked and rehearsed.

A main network now takes only a signed result, with the full test suite in it. The option to deploy without a rehearsal is gone there; the test networks keep it, with a written reason.

The rehearsal is never given the address of a network provider. It reads through a small forwarder that refuses every call that would send a transaction. It answers one kind of read itself: storage of an account that was empty at the starting block, which a continued rehearsal asks for thousands of times. A second provider must agree on the starting point of each network, so one wrong provider stops the run. Before anything is uploaded, it is searched for secrets.

> Caveat: the workflow can run only after the owner has created the tag rule, the protected environment and its read-only provider addresses on GitHub.
