# Machine cross-watch

A small scheduled check, run on a machine of its own, that tells the
operators' chat when one of the watched machines stops answering (#4429). It
watches the keeper machines and the services machine from outside them.

It holds no signing key, no login on the watched machines and no cloud
credential, and it sends nothing to any chain. Its one credential is the ops
bot token (`TG_OPS_BOT_TOKEN`, never the user-facing bot). **It ships off.**

## 1. Why a third machine

The keeper already watches itself (#4795, `docs/ops/KeeperMachine.md`): the
lease holder alerts when the standby stops reporting, and the standby alerts
when no machine holds the keeper lease. Neither can speak when the machine
that would raise the alert is the one that went down, when both keeper
machines are down at once, or for the services machine, which runs no keeper.
This watch covers those cases from a third machine.

## 2. What it checks

Every five minutes (`vaipakam-cross-watch.timer`) it opens a TCP connection to
each machine's SSH port and waits up to 10 seconds for the SSH server's
greeting (`SSH-...`). A machine that gives no greeting is tried once more
after 5 seconds, so one lost packet is not silence.

- **An answer proves** the machine is running and its network and SSH server
  are up.
- **An answer does not prove** the keeper, a timer or a service on it is
  running. The keeper's own lease and readiness checks cover that.
- It needs no account on the watched machine, so a compromise of this machine
  gives no way into the others.

## 3. What it tells the chat

Per machine, by its label only:

- **Silent:** one message when the machine has given no answer for 15 minutes
  (`CROSS_WATCH_SILENCE_MINUTES`, 5 to 120), counted from its last answer, or
  from the first run that found it silent if it has not answered since the
  watch started.
- **Recovered:** one message when a machine the chat was told about answers
  again.
- Nothing in between, and nothing for a gap shorter than the silence limit.

A message is recorded as told only when Telegram accepts it, so a send that
fails is tried again on the next run. Telegram's acceptance is not delivery:
the journal says "accepted by Telegram", never "delivered". Confirm delivery
by hand with the drill in §5.

Host names and addresses live only in the machine's env file. The chat and
the journal name a machine by its label.

## 4. Install and cutover

On the watching machine (Ubuntu, systemd 247+, Node 22+ at
`/usr/local/bin/node`):

1. `sudo bash install.sh <commit on main>` (see the script's header). It
   installs the units and creates `/etc/vaipakam/cross-watch.env` from
   `cross-watch.env.example` (root only, mode 0600). It never enables the
   timer.
2. `sudoedit /etc/vaipakam/cross-watch.env`: the machines as
   `label=address` entries, the ops bot token and chat id, and
   `CROSS_WATCH_ENABLED=true`. Placing the token is an owner step.
3. `sudo systemctl start vaipakam-cross-watch.service`, then
   `journalctl -u vaipakam-cross-watch -n 20`: the run should say how many
   machines answered.
4. `sudo systemctl enable --now vaipakam-cross-watch.timer`.

To move to a newer commit, run `install.sh` again with it; the timer keeps
running and the next run uses the new release.

## 5. Drill

Add a test entry that cannot answer, for example
`drill=192.0.2.1` (an address reserved for documentation), with
`CROSS_WATCH_SILENCE_MINUTES=5`. Within about ten minutes the chat should show
one silent message for "drill" and no more. Remove the entry and restore the
setting; the removed machine is dropped from the watch's state without a
recovery message. Record in the runbook that the message was seen in the
chat.

## 6. Limits

- Nothing watches this machine. If it stops, the cross-watch stops silently;
  the keeper's own checks in §1 still run.
- It reads one sign of life, the SSH greeting. A machine can answer while
  what it runs has stopped; the keeper's checks are for that.
