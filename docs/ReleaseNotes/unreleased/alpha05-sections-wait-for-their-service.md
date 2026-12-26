## alpha05 — A section waits for the service it rests on (PR #5211)

Three alpha05 sections read or save through a service route: Goals, Watch a loan, and the list of unrecognised items on Vault and Recover. Each is now shown only when that route is part of the same release. Until then the section is not on the page, so nobody is offered a step that cannot work.

There is no separate switch. The repository already keeps one checked list of routes still to come, and the change that adds a route must remove its line. The section comes back with that same change.

While the list of unrecognised items is hidden, the Vault page says that assets transferred directly to the vault are not listed there, and that Recover can look one up by its address. Recover works as before.
