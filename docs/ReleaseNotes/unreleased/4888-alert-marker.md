## Indexer, agent and app fixes — a marker beside the alert phrase (PR #4908)

The alert phrase can now carry a marker: one emoji the owner picks from a
fixed list of sixteen (an owl, a fox, a turtle and so on), shown before the
phrase on every Telegram message that leads with it. It helps the owner spot
our messages at a glance. The app and alpha06 both say it is a recognition
aid only, never proof that a message is ours. The marker is optional, and
"no marker" behaves exactly as before.

The phrase and the marker travel together as one value. The agent stores the
marker in the same rows as the phrase, so the told-first rule covers it: a
chat starts seeing a new marker only after Telegram has accepted the notice
that names it. That holds even when only the marker changes. The marker
follows the phrase's scope, every network for a key-signed request and one
network for a contract wallet's approval, and a group chat never sees either.
Push notices take no mark at all.

The signed request names one fingerprint over both. The signed text has a
new version tag and a reworded body, and it never shows the phrase or the
marker. The status read says only whether a marker is set, never which one,
so the picker starts at "no marker". Setting the phrase sets the marker too,
and the card says so. A request kept in the browser for a multi-signature
approval holds neither, and finishing it needs the same pair again.

alpha05 has no phrase card, so it has no marker either. Telegram users of
alpha05 keep the phrase they set elsewhere, and its marker if one was set.

Closes #4888
