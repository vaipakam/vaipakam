# Certificate watch

A scheduled job that, once a day, asks a public certificate search for
certificates naming our name or a spelling one edit away, and tells the
operators' chat when one is for a look-alike domain (#4460 part 3). A copy of
the app on a look-alike domain needs a certificate before a browser will show
it without a warning, and every publicly trusted certificate is published, so
this is an early signal. What to do about a finding is the look-alike routine
in the incident runbook (#4324).

It runs as a GitHub Actions workflow (`.github/workflows/cert-watch.yml`), so
there is no machine to keep. It sends nothing on chain and holds no key. Its
one credential is the ops bot token (`TG_OPS_BOT_TOKEN`, never the
user-facing bot). **It ships off.**

The repository and its Actions logs are public. A look-alike domain is
therefore never written to the run's log, its summary or an issue: it goes
to the ops chat only. The log carries counts; failures name no domain.

## 1. What it reads

The search's URL template (`CERT_WATCH_SEARCH_URL`, with `{q}` for the
pattern) is a setting, not code. Its answer must be a JSON list of rows with
`name_value` (the names, one per line), `entry_timestamp` (when the entry was
logged) and `serial_number`.

- **The patterns.** 23 searches cover the name and every spelling one edit
  away, using the search's `%` wildcard: the name anywhere; per letter, that
  letter replaced by a wildcard (dropped or changed); per gap, a wildcard put
  in (a letter added); and each pair of neighbours swapped. The tests check
  that every one-edit spelling matches at least one. The wildcards also let
  through other names, which the rule then drops.
- **The window.** The last 2 days, or back to 2 days before the last complete
  run when that is older (at most 30 days), so a run after a gap looks at the
  days missed with the same 2-day overlap: a certificate can reach the search
  a while after it was logged.
  Only the logging time dates a row, never the certificate's validity; a
  look-alike with no logging time is told, marked as such.
- **Retries.** Each search is tried up to 3 times, 30 seconds apart, and the
  searches are 5 seconds apart. A search that still fails is a failure,
  never an empty answer. The searches have 40 minutes in all, inside the
  workflow's 60-minute limit; a search not finished by then is a failure,
  and what the others found is still judged and the state is still saved.
- **The lists.** Unicode's confusables table and the public suffix list are
  fetched fresh each run. If either cannot be had, the run fails.
- **Blind spot.** The search matches letters as written, so a look-alike
  spelled in another alphabet is found only if its name also contains a
  one-edit Latin spelling. The rule itself handles other alphabets.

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

A finding is keyed by its **registrable domain** and told once: a later
certificate for the same domain is not sent again.

With `CERT_WATCH_NARROW=1` the one-edit step keeps only registrable labels at
least as long as the name (8 letters), which drops the deletions. It is
applied only if the backtest (§4) finds more than one new domain a day.

## 3. Failing loudly

Each of these makes the run fail and opens (or updates) an issue through the
shared alert path (`alert-issue.yml`), which also posts to the ops chat. The
issue closes itself on the first run with nothing wrong.

- **search**: a search failed after its retries; the run is incomplete.
- **lists**: the confusables table or the public suffix list could not be
  fetched; the run is incomplete.
- **empty**: every search answered nothing. Our own site's certificates
  should always show, so this means the search is broken.
- **behind**: the official site's live certificate (read over TLS from the
  first entry of `CERT_WATCH_OWN_DOMAINS`) is more than 2 days old and its
  serial is not in the search's answer. The search is behind or incomplete,
  so its silence proves nothing; the run is incomplete.
- **blind**: a day since the first run with no complete run. Each such day
  is named once, by date.
- **delivery**: the ops chat did not take an alert, or the run's 50 minutes
  for sending ran out first (no message is started after that, so there is
  always time left to save the state). Findings go one message
  at a time, paced under the chat's rate limit (a rate-limit answer is
  waited out once, up to a minute), and each message the chat takes is
  recorded as told at once. The findings not yet told are kept in the state
  and sent first on the next run, even once they are older than the window,
  so a backlog carries on where it stopped and nothing is told twice.
- **probe**: the official certificate could not be read, so whether the
  search is current is unknown.
- **state**: no state from an earlier run was found (the first run, or a
  lost cache), so gaps before today cannot be checked.
- **config**: a setting is missing or malformed (named, never its value).

The state (domains told, findings waiting to be told, days with a complete
run) is carried from run to run in the Actions cache. That cache can be read
by others (a fork's pull request can read the base branch's caches), so the
state is stored only encrypted (AES-256-GCM, under a key derived from the ops
bot token). Changing the token makes the old state unreadable: the next run
reports `state`, and look-alikes from the last two days may be told again.

## 4. Settings and arming

Repository variables: `CERT_WATCH_MODE` (unset: the job does not run;
`silent`: it runs and reports failures, and records look-alikes without
sending them; `armed`: it also sends them), `CERT_WATCH_SEARCH_URL`,
`CERT_WATCH_OWN_DOMAINS` (the official domains first, then the look-alikes
registered in advance) and `CERT_WATCH_NARROW`. Secrets, in the `main-only`
environment: `TG_OPS_BOT_TOKEN` and `TG_OPS_CHAT_ID`, needed in both modes.

Before arming:

1. **Backtest, by hand.** `node ops/cert-watch/src/backtest.mjs --search-url '<template>'`
   runs the same 23 searches and the same rule and prints the look-alike
   domains first seen in the last 90 days and the rate a day. Run it on your
   own machine, not in a workflow: it prints domains. If it finds more than
   one a day, set `CERT_WATCH_NARROW=1` (check with `--narrow`).
2. **Silent.** Set the variables and `CERT_WATCH_MODE=silent`, and run the
   workflow once by hand. It should finish green (apart from the first-run
   `state` note).
3. **Test alert.** Run it by hand with "test" ticked. The ops chat gets a
   message marked TEST naming a reserved `.invalid` name, which can never be
   registered. Nothing is recorded as a finding.
4. **Arm.** Set `CERT_WATCH_MODE=armed`. Look-alikes recorded while silent
   are not sent again.

## 5. Limits

- It sees a look-alike only once a certificate for it is published and the
  search has it. A copy served over plain HTTP, or behind a certificate for
  an unrelated name, needs no new certificate; the phishing-list submissions
  and the look-alike routine cover those.
- It depends on one public search. The `behind` and `empty` checks catch the
  search being down or stale, never quietly.
- A day's search runs once; a certificate is seen at most about a day after
  the search has it.
