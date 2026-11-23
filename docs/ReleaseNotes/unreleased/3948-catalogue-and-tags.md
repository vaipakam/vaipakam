## Thread — The test catalogue and the specification tags (PR #TBD)

Every statement of the canonical specification now has a generated list of the tests it owes. The catalogue, one page per domain under the specification folder, is made from the statements and the lifecycle models alone. Each owed test is an obligation with an id built from the specification's content: the statement, the kind of test and a key naming the model step, bound or threat it covers. A model also owes the path runner every step from every state, every refused step, every pair of steps, every route to an end state and its dimension values. Today the platform, vault and price domains owe 3,821 obligations between them. A check refuses a catalogue that no longer matches the specification.

Tests now name the obligation they satisfy. A contract test carries a documentation tag, read from the compiler's syntax tree by a parse-only run; any other test puts the obligation first in its title. Contract code may carry the statement id it implements. A tag naming a statement that does not exist, is retired or is held, or a kind and key the catalogue does not list, is refused, and so is a tag the readers cannot attach to a test, a function or an error. A tag with no key counts only where that kind owes a single test, so several tests of one case never stand in for a case nobody wrote.

CI writes the gap report from the catalogue and the tags on every run and keeps it with the run. It lists, for each obligation, the tests that carry it and every obligation with none. It is never committed, since it changes with every test.

Advances #3948. The per-statement pages, the pull-request check on tagged functions and the mapping of the existing tests follow.
