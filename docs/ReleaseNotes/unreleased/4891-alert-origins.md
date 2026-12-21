## Thread — Which pages may call the agent (PR #4899)

The agent now answers every browser origin question through one rule.
Our own apps, listed in FRONTEND_ORIGIN, may call every route as before.
A new list, PARTNER_ORIGINS, names another team's app (today the alpha06
test app), and those pages may call only the wallet's own alert settings:
linking and unlinking the chat, the test alert, the alert phrase, the link
status, the alert thresholds and the Push readiness read.

Each route either belongs to a named class or has none, and a route with
no class is open to our own apps only, so a new route never reaches a
partner by accident. The preflight answer, the gate and the origin the
agent echoes all read the same table, so they cannot disagree.

The partner list is honoured only while every chain in the build's
deployments bundle is a known test network. A build carrying any other
chain, including one the rule does not know, ignores the list whatever the
dashboard says, so on mainnet only apps we deploy may call the agent. A
config test also refuses a committed setting of the list on such a build,
or inside a named environment.

An origin is not authentication: every write behind the gate is still
wallet-signed and used once, and the per-caller limits stay. The agent's
README now states the rule and the existing checks that stop repeated or
outdated alerts.

Closes #4891
