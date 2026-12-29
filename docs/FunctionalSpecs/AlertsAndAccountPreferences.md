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

With protected mode on and Telegram or Push linked, changes that reduce
alerts wait through the account's protection delay. Increases take effect
immediately. A mixed change separates those effects. The service tells
the owner when the wait starts and when the change applies. The app
shows the effective settings and scheduled change, and offers cancellation.
When neither channel is linked, reductions take effect immediately.
With protection off, changes take effect immediately and a linked chat
is told once when alerts are lowered. An unread protection setting
refuses the save. After the delay, read the outcome from the alert service.

The service sends a pre-grace auto-refinance reminder once per borrowing when
its earliest due part is within a day, for recipients whose settings were
successfully read and permit it. The notice identifies the parts and their
actual dates and accounts for omitted parts. A later part entering its
window on a different day may trigger a later reminder. A single-loan
reminder is used when borrowing membership cannot be read. Delivery
records support retry without duplicate reminders.

## Loan watches and goals

A wallet can privately watch an active loan it does not hold. Watching,
stopping and listing each require their own one-use wallet authorization
for the deployment. An earlier change for a loan cannot undo a later one.
Defaults are ten watches and twenty changes per day. The service checks watches every ten minutes for
worsening risk, three-day and overdue milestones, and actual close. A loan in
fallback is still open. A loan without readable health gets only the due
and closure alerts. A watch needs a linked Telegram chat for delivery.
Position holders keep their own alert settings and reminders.

Goals are private, deployment-scoped planning records. A goal names one
asset target and date for an owned lending slot or loans the wallet made.
Creating, editing or removing one moves no money. The defaults are twenty goals and fifty changes
per day. Authorization follows the selected network's rules for the wallet,
including eligible smart wallets. Each goal change has its own one-use order.

See [Alpha05](Alpha05ConnectedApp.md) and [Alpha06](Alpha06ConnectedApp.md)
for the account and loan screens.
