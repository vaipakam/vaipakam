## alpha05 — contract ABIs written once, pages load with their route (PR #4485)

Every facet's exported ABI used to carry the platform's whole shared list of
errors and events, so the same 2,075 entries were copied into 162 files. A
facet's file now holds only its own functions, and the shared errors and
events are written once, in one shared list beside them. The package composes
each facet's ABI from its own entries and that list, so every app, worker and
script reads the same entries it did before, and a facet ABI still decodes a
revert another facet raises through a self-call. The combined Diamond ABI
holds the same set of entries as before, in a different order. Standalone
contracts and the Diamond proxy keep their whole ABI in their own file. On
disk the facet files go from about 10.4 MB to 2.4 MB.

The ABI export writes the split itself, and the pre-deploy gate checks it
both ways: each facet's functions against the compiled facet, every compiled
error and event against the shared list, and nothing in the shared list that
no compiled contract declares. The keeper bot's own export is unchanged.

Each facet's composed ABI is its own small module, so a bundler puts it with
the page that reads it. In alpha05 every page except Home now loads with its
route, and the reads that only decode a revert or an event use the shared
list instead of the whole Diamond ABI. Measured on a production build of
alpha05, the first screen goes from 1,954 kB to 1,432 kB gzip (1,133 kB to
949 kB brotli), and the contract ABIs on it from 370 kB to 187 kB gzip.

> Caveat: under brotli the ABIs on the first screen grow from 85 kB to 144 kB, because brotli had already squeezed out the copies and the ABIs now travel in three files. The total first screen still falls, by about 184 kB brotli.
> Caveat: the Diamond's whole ABI still loads on the first screen, because the passkey confirmation decodes each call before signing and is mounted in the shell. Moving it off the first screen is a change to that confirmation, left for its own review.

Advances #4443 (part 2, speed budgets with a check, follows on top of this).
