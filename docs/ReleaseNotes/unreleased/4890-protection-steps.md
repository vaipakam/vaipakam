# Every step of a protected-account change gets an alert (#4890)

A change to a protected account goes through several steps: it is asked for, it may be asked for again, it can be cancelled, another step can drop it, and in time it comes into force. Before this change the in-app bell and the chat only spoke about some of these, and each surface decided for itself which events counted.

There is now one classifier, shared by the indexer and the agent, that names every step of every kind of change and its phase. The indexer writes one inbox row for each step a wallet's own protected account takes, and the app shows it in the bell with the step, the phase, the address it names, who took it and the time it applies no earlier than, in all nine app languages. A role change recorded in the same transaction as a more specific step is not shown twice. Withdrawing an illiquid pair consent is a step row too, where before it wrote nothing. A clawback the owner or a signer makes directly is named as a clawback, kept apart from the recovery address's own claim, and a Ready idle period of zero reads as no expiry rather than as a span.

The agent can now send the same step to Telegram and Push as its own alert, in all ten chat languages, with the same wording rules. A requested step always says the earliest time it can apply and never that it is in force, because a cancel or a lock can still end it first.

The keeper's protected-account pass still sends the alerts it sent before; moving it onto the shared classifier and the new alert is a separate change for the keeper.
