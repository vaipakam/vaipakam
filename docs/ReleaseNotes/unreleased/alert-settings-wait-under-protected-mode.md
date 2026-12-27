## Thread — Alert settings under protected mode

On an account with protected mode on, a settings change that means fewer
alerts takes effect only after the account's own protection delay. That covers
lower risk levels, switching off due-date reminders, and switching off alerts
about value leaving the vault. A change that means more alerts still applies at
once, and so does the rest of a save that mixes both.

The owner is told when the wait starts, through the linked Telegram chat, or
through Push when no chat is linked. The chat can reply CANCEL. When the time
comes the change is applied and the owner is told again. An account with
neither channel cannot be told anything, so its change applies at once, as
before. On an account without protected mode nothing waits; its linked chat is
told once that alerts were lowered.

When the alert service cannot read whether protected mode is on, it saves
nothing and says so, and the owner tries again.

Both apps keep showing the alerts in force while a change waits, say when it
takes effect, and offer one button to keep the alerts as they are. The button
works from any browser: it changes no value, and the page then shows the
settings the alert service has. After that time only the alert service knows whether the change was applied or cancelled,
and the apps say that instead of guessing.
