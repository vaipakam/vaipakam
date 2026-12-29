# Alerts and Account Preferences

## Channels at launch

In-app notices and free Telegram alerts are available where the deployment
supports them. Push is unavailable at launch on every network, and no wallet
holds the role that can charge notification fees. The Alerts page explains
availability before offering a channel or asking for a signature. Existing
fee consent stays withdrawable. A saved choice never establishes that the
channel is live or that a message was delivered.

Telegram shows the wallet, network and confirmed time of linking. A linked
wallet may send a test alert at any time. The bot answers a plain Start request
with linking help. The visual marker is an emoji. An alert never asks for a
signature, wallet connection or secret, and may contain one configured link to
the relevant view. If Push is enabled later, the alert service sends it for
eligible saved preferences through the same message rules.

## Settings and protection

Preferences are read for the signed wallet on the selected deployment. An
unread setting is shown as unavailable and can be retried. A change becomes
current on service acknowledgement. Approved partner origins may manage their
own preferences within their allowed scope. Platform-owned origins have
access to the settings offered by the platform.

With protected mode on, changes that reduce alerts wait through the protection
delay, and changes that increase coverage take effect immediately. A mixed
change separates those effects. Show the effective settings, pending changes
and expected time. Report an unavailable service or refused change without
pretending it was saved.

The service sends a pre-grace auto-refinance reminder once per borrowing when
its earliest due part is within a day, for recipients whose settings were
successfully read and permit it. The notice identifies the parts and their
actual dates and accounts for omitted parts. A later part entering its
window on a different day may trigger a later reminder. A single-loan
reminder is used when borrowing membership cannot be read. Delivery
records support retry without duplicate reminders.

## Loan watches and goals

A wallet can privately watch a loan it does not hold. One wallet authorization
sets up access to its deployment-scoped watch list. Defaults are ten watches
and twenty changes per day. The service checks watches every ten minutes for
worsening risk, three-day and overdue milestones, and actual close. A loan in
fallback is still open. Position holders keep their own alert settings and
reminders.

Goals are private, deployment-scoped planning records. Creating, editing or
removing one moves no money. The defaults are twenty goals and fifty changes
per day. Authorization follows the selected network's rules for the wallet,
including eligible smart wallets. Each goal change has its own one-use order.

See [Alpha05](Alpha05ConnectedApp.md) and [Alpha06](Alpha06ConnectedApp.md)
for the account and loan screens.
