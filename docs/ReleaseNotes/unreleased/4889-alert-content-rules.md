## Alerts — one set of content rules for every alert channel

Every alert the platform sends now follows one set of content rules, written once in the shared library and checked by tests. An alert never asks for a signature, a key or recovery words, and never tells the reader to connect a wallet or to approve or sign anything from the alert. It carries at most one view link, and only to the app's own address taken from the deployment's configuration, never from event data. There are no connect, approve or sign links, no short links and no tracking parameters. Names and labels a user or a token chose are shown as plain text with links removed. Most alert phishing copies the look of a real alert and adds a "sign here" link, so a message that breaks these rules is easy to spot.

Chat alerts and Push alerts come from one renderer, and every link it writes goes through one builder that refuses anything else. A test renders every alert kind and every change kind for both channels, in every language, and checks the rules. The Push alerts about vault movements, vault code and wallet delegation now take their title, body and link from that renderer, where the agent had written its own. The periodic-interest reminder builds its link the same way, and a test checks its wording.

Copy now says only what the platform knows: the alert service accepted a message. The test alert no longer says "your alerts are working". The app's linked-by-test line and its alerts help answer no longer say the alert "reached your chat" or "confirms the channel works", and the help names the Push Protocol channel instead of "browser push", which the platform does not have. alpha05's alert lines say the same. Changed app lines are translated in all nine checked locales, and a test checks the app's notification rows and alert copy against the rules.

The unused HF alert wording in the agent's own catalogue is removed. The keeper's HF alert wording still uses its own copy, and a follow-up moves it to the shared renderer.

Closes #4889

The link check now also reads bare domains, such as a name followed by a dot and a web ending, which chat apps turn into links without a scheme: one off the app's own address is refused like any other outside link, and one on it is held to the same page rules. The checks now run over the Push notice as well as the chat text, in every language, and the agent's Push sender for vault alerts is its own small module whose test shows it sends exactly the notice the shared renderer wrote, with no link when the configured address cannot be linked.
