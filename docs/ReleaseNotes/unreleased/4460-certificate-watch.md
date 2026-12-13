## Governance — certificate watch for look-alike domains

A new always-on process, `ops/cert-watch`, reads every Certificate
Transparency log the browsers accept, through both the older entry-by-entry
interface and the newer tiled one, and tells the operators' chat when a
certificate is issued for a name that looks like ours. A copy of the app on a
look-alike domain needs such a certificate before a browser shows it without
a warning, so this is usually the earliest sign of one.

The rule is the card's: names are lower-cased and decoded, characters from
other alphabets are mapped to their Latin look-alikes along with the common
look-alike sequences, and a name matches when any label contains our name or
its registrable label is one edit away from it. Our own domains and the
look-alikes registered in advance never match. Each look-alike domain is
reported once, whichever log and whether precertificate or final; later
certificates for it are counted, not sent.

It skips the logs of one operator, the busiest over the last week, named in
its settings. The browsers' Certificate Transparency policies require every
certificate to be logged with at least two distinct operators, so every
certificate a browser accepts is still in a log the watch reads; the settings
check refuses skipping more than one operator. A measuring tool names the
busiest operator. Once a day the watch also asks a public certificate search
for the name and its one-edit spellings over the last two days, and tells the
ops chat if that search found a look-alike the watch did not report.

It runs on its own small machine, not beside the keeper, as a sandboxed unit
at the lowest priority under CPU and memory caps, with no access to any other
service's keys or settings; its only credential is the ops bot token. It
fails loudly: a log not read up to date for two hours, lists not refreshed
for a day, a missed look-alike, or the watch stopped are each told to the ops
chat. An alert the chat does not accept is kept and sent again after the next
pass, so a finding is never counted as told because a send was tried.

It ships disarmed. The installer never starts it, and once started it runs
silent (findings to the journal only) until the owner arms it after the
90-day backtest and a 14-day silent run.

Advances #4460 (part 3).

> Caveat: the accepted logs grow by about 3,800 entries a second together (about 800 GB a day to download before skipping one operator), measured while building; the machine for the watch is an owner step.
