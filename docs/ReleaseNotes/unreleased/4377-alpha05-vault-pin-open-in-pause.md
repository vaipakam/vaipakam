## alpha05 — keeping or changing your vault's code version stays open in a pause (PR #4415)

Closes #4377

The vault code panel in alpha05 used to refuse a request to keep, update or
stop keeping a code version while the platform was paused. The platform's
rule says the opposite: a version choice is a safety setting, so it stays
open during a pause, and the vault code registry does not check the pause
for these steps.

The panel now offers the choice during a pause as it does at any other time.
Its review says the platform is paused and that the change stays open. The
other refusals (a locked account, a cool-down, a change already waiting) are
unchanged, and the protocol's own dry run still checks the signed call before
it is sent.
