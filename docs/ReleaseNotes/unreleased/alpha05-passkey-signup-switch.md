## A switch for new passkey accounts (alpha05 and the agent)

The operator can now stop alpha05 from offering new passkey accounts without rebuilding anything. The switch is one setting on the agent service, read by the app each time the passkey dialog opens. Unset, it stays as before: new accounts are offered.

When the switch is off, the dialog no longer shows "Create a new passkey account" and says that new accounts are not offered here for now, as a setting of this service. If the app cannot read the switch, it offers no new account and says it could not check. A misspelt setting also reads as off.

The switch never touches an existing passkey account. Continuing with a known account, finding one with a passkey, resuming one that was set up and funded, signing, relays, the any-wallet route and the way out all stay as they are. The relayer keeps its own separate switch.
