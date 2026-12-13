# Certificate watch

An always-on process that reads every Certificate Transparency log the
browsers accept and tells the operators when a certificate is issued for a
name that looks like ours (#4460 part 3). A copy of the app on a look-alike
domain needs a certificate before a browser will show it without a warning,
and every publicly trusted certificate is published in these logs, usually
before the copy goes live. The watch is the early signal; what to do about a
finding is the look-alike routine in the incident runbook (#4324).

It sends nothing on chain and holds no key. Its one credential is the ops
bot token (`TG_OPS_BOT_TOKEN`, never the user-facing bot).

## 1. What it reads

- **Which logs.** The browsers' published log list (format version 3),
  refreshed every 6 hours: every log marked `usable` or `qualified`, of
  either interface, whose accepting window has not closed. A `readonly`,
  `retired` or `rejected` log takes no new certificates. A log that leaves
  the list while the watch is behind on it is still read, up to its size,
  and forgotten only then; one that cannot be read to its end within 7 days
  is reported to the ops chat, with its position, and dropped.
- **One operator left out.** The logs of ONE operator are skipped
  (`CERT_WATCH_SKIP_OPERATOR`): the one whose logs took the most new entries
  over the last 7 days. Nothing is lost by it. The Chrome, Apple and Firefox
  Certificate Transparency policies each require a certificate to carry
  proof of logging (SCTs) from logs of at least **two distinct operators**,
  so every certificate a browser accepts is also in a log the watch reads.
  The settings check refuses a value naming more than one operator, since
  skipping two could leave a certificate in neither. If the named operator
  is no longer in the list the watch reads everything and tells the ops
  chat once a day. Re-measure (§4) when the list changes much.
- **Both interfaces.** RFC 6962 logs through `get-sth` and `get-entries`;
  static (tiled) logs through their checkpoint and data tiles.
- **Where it starts.** A log seen for the first time is read from its size
  at that moment: the watch reports certificates logged after it starts. The
  time before is the backtest's (§4).
- **Each entry.** A final certificate or a precertificate. The watch reads
  the DNS names (subject alternative names and the common name), the issuer
  and the start of validity. An entry it cannot read is counted as skipped
  and named in the journal, never guessed at.

## 2. The rule

For every DNS name on a certificate:

1. lower-case it and decode an internationalized label (`xn--`);
2. map each character to its Latin look-alike from Unicode's confusables
   table (only non-ASCII characters whose look-alike is ASCII letters or
   digits), then the common look-alike sequences (`rn` to m, `vv` to w, 0 to
   o, 1 to l, 3 to e, 4 to a, 5 to s), and remove hyphens;
3. it matches when any label then **contains** the name, or when the
   **registrable label** (the one before the public suffix, by the public
   suffix list including its private section) is within **one edit** of it
   (one letter added, removed or changed, or two neighbours swapped);
4. our own names never match: the official domains, every name under them,
   and the look-alikes the owner registered in advance
   (`CERT_WATCH_OWN_DOMAINS`; an internationalized one may be listed in its
   `xn--` form, and is decoded before it is compared).

A finding is keyed by its **registrable domain** and reported the first time
any certificate names it. The final certificate after its precertificate,
the same certificate in another log, and a renewal are counted as repeats
and written to the journal only.

A finding names the domain, which step matched, every name on the
certificate, the issuer, when it is valid from, when it was logged and which
log entry holds it.

## 3. Install and cutover

On **its own small machine**, never the keeper's: it downloads several
hundred GB a day (§4), which a keeper machine should not carry. Providing that
machine, or room in the cloud allowance, is an owner step. It needs systemd
247+ and Node 22.18+ at `/usr/local/bin/node`. Then:

```bash
C=<full commit sha on main>
curl -fsSL -o install.sh "https://raw.githubusercontent.com/vaipakam/vaipakam/$C/ops/cert-watch/install.sh"
sudo bash install.sh "$C"
```

The installer builds a release of that commit (only `ops/cert-watch`; the
watch has no dependencies), checks it the way the unit runs it, installs the
two units and creates `/etc/vaipakam/cert-watch.env` from the template. It
never starts the watch: **it ships disarmed.** Then, once:

```bash
sudoedit /etc/vaipakam/cert-watch.env   # own domains, skipped operator, search URL, ops bot token and chat; CERT_WATCH_MODE=silent
systemctl enable --now vaipakam-cert-watch.service
```

How it is held apart from anything else on the machine:

- its own unit and a dynamic user; the env file reaches it alone, through
  `LoadCredential`, and it starts with an empty environment, so no other
  service's keys or settings are readable;
- it writes only its state folder (`/var/lib/vaipakam-cert-watch`):
  positions, reported domains, daily counts and the last good copy of each
  list;
- the lowest priority (Nice 19, the smallest CPU and IO weights) under hard
  caps (three quarters of one core, 256 MB);
- sandboxed: read-only system, no home folders, no devices, internet
  sockets only, no new privileges.

## 4. Before arming

1. **Backtest.** `node ops/cert-watch/src/backtest.mjs --search-url '<template>'`
   asks a public certificate search for the name and every spelling one edit
   away (about 650 searches, 5 seconds apart), runs every name found through
   the rule and prints the look-alike domains first seen in the last 90 days
   and the rate a day. The search matches letters as written, so it is blind
   to look-alikes in other alphabets; step 2 covers those.
2. **14-day silent run.** With `CERT_WATCH_MODE=silent` the watch sends no
   finding, only health alerts; findings go to the journal and the daily
   counts. `node /opt/vaipakam-cert-watch/current/ops/cert-watch/src/main.mjs --report 14`
   (with the service's state folder as `STATE_DIRECTORY`; no other setting
   is needed) prints them.
3. **The narrowing rule.** If either count is over 1 a day, the one-edit
   step is narrowed to registrable labels of 8 letters or more before
   arming.
4. **Which operator to skip.** `node ops/cert-watch/src/measure.mjs`
   reads each accepted log's size now and 7 days ago (a binary search over
   its entries' timestamps), counts only logs currently taking entries, and
   prints the entries a second per operator, the busiest one, and the rate
   left to read without it. Put that name in `CERT_WATCH_SKIP_OPERATOR`.
   `--skip '<operator>'` re-measures with it left out.

   What to expect, measured on 2026-12-13 over the 80 accepted logs: they
   grow by about **3,800 entries a second** together (about 330 million a
   day), an entry is about 2.5 KB, so reading all of them is about **9 MB a
   second, roughly 800 GB a day** before compression, and reading the
   entries alone costs about 15% of one core. The 7-day measurement the
   same day put the busiest operator at about 800 of 3,600 entries a
   second, so skipping it leaves about 2,800 (about 600 GB a day). A log
   that asks the reader to slow down is asked again after the wait it
   names, up to three times; a watch that still cannot keep up says so
   through the 2-hour alert. Each log is read for at most 5 minutes a pass
   (`CERT_WATCH_MAX_SECONDS_PER_LOG`), so one slow log cannot hold back the
   health check, the record or the alerts of the others; it goes on from
   its position next pass. A stop or restart ends the pass after the
   request in hand (at most 30 seconds), well inside the unit's 60-second
   stop limit: the record is saved and alerts not yet delivered stay in
   it for the next start.

Both counts go on the card. Then set `CERT_WATCH_MODE=armed` and restart.

## 5. Failing loudly

In both modes the ops chat is told when:

- a log has not been read up to date for **2 hours** (unreachable, refusing,
  or the watch has fallen behind), and again when it recovers;
- the lists have not been refreshed for **1 day** (a log added since is not
  being read), at most once a day;
- the watch has stopped and systemd gave up restarting it (the
  `vaipakam-cert-watch-failed` unit sends this, since a stopped watch cannot);
- the named skipped operator is not in the list, at most once a day.

Every alert is written to the watch's record first and removed only once the
chat has accepted all of it. If the chat refuses it or cannot be reached, it
stays and is tried again after each pass, oldest first, and survives a
restart. A long alert goes as several messages; a finding lists at most 25 of
the certificate's names (the journal has them all). Past 500 untold alerts the
oldest are dropped and a note at the head says how many.

**The daily cross-check.** Once a day the watch asks the public certificate
search (`CERT_WATCH_SEARCH_URL`) for the name and every spelling one edit
away over the last 2 days, runs what it finds through the rule, and compares
it with what the watch itself reported. A look-alike the search found and the
watch did not (certificates logged since the watch started, and old enough
for the watch to have read them) is sent as **"watch missed"**, in both
modes, once per domain. A run in which searches failed says how many. Only
the search's logging time dates a result, never the certificate's start of
validity: a look-alike the search gives no logging time for is named as
"not known" rather than judged missed or not. The
search shares the backtest's blind spot (letters as written only), so the
check proves the reading, not the rule's reach. No third-party CT feed, free
or paid, is used.

A settings error stops the watch at once (exit 2) instead of restarting it.

## 6. Settings

`cert-watch.env.example` lists them: `CERT_WATCH_OWN_DOMAINS` (required),
`CERT_WATCH_SKIP_OPERATOR` (one operator, or empty to read every log),
`CERT_WATCH_SEARCH_URL` (required, an https template with `{q}`),
`CERT_WATCH_MODE` (`silent` or `armed`), `TG_OPS_BOT_TOKEN` and
`TG_OPS_CHAT_ID`, and optional tuning and list sources.

## 7. Limits

- It sees a look-alike only once a certificate for it is logged. A copy
  served over plain HTTP, or behind a certificate for an unrelated name,
  needs no new certificate; the phishing-list submissions and the
  look-alike routine cover those.
- The log list is fetched over HTTPS; its detached signature is not checked.
- Logs are read from the day the watch starts; nothing earlier is replayed.
