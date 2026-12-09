## Secured vault — a paused protocol says when the escape opens

When the protocol is paused by hand, a vault owner's own withdrawal stays
closed until the escape window opens, a set time after the pause began. The
refusals said only that the step was closed. Both now carry the time the
escape opens: the escape withdrawal's refusal, and a new refusal raised by
the steps that stay open during the escape and are refused before it. A zero
time means no escape applies (the pause was not a manual one, or the
platform never launched), so the app can tell "wait until this time" from
"this pause has no escape".

Nothing about who may withdraw, or when, has changed; only what the refusal
tells the owner.

Closes #3976
