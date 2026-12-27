# The sending machine

The one computer that sends a testnet deploy (#5225, part 6). GitHub builds,
checks, rehearses and signs a deploy and never holds a wallet key; this
machine holds the test networks' keys and sends only what GitHub signed.

Nothing here has been set up yet. The machine and each of its keys are the
owner's decision, asked for one at a time.

## What it does, and in which order

1. Someone logs in as `deploy-ask` and runs `deploy-request deploy/testnets-<name>`.
   That writes the tag's name into a file. It is the only thing this account
   can cause.
2. `vaipakam-deploy-prepare` takes the request. It has no key. It checks that
   the tag's commit is on the public `main` before any code of that commit
   runs, clones it, fetches the signed result and verifies it
   (`contracts/script/signed-result.mjs`), and unpacks the signed build.
3. `vaipakam-deploy-send` starts when that succeeded. It is handed the keys and
   runs the signed plan line by line (`contracts/script/run-deploy.mjs`).
   Nothing is compiled here.
4. What it did is copied to `/var/lib/vaipakam-deploy/public/` after a search
   for secrets. `deploy-status` shows how it stands. The records go into the
   repository by a pull request made elsewhere, which also exports the ABIs
   and the deployments bundle: this machine has no GitHub access of any kind,
   and publishes no app or Worker.

## After a stop

A failed line, a restart or a power cut ends the run, and nothing goes on by
itself. Finished lines are never repeated.

- **Before the contracts phase of a network began to send:** start again with
  a new rehearsal, or ask again for the same tag.
- **After it:** the planned addresses of that network are used up. Go on from
  here, or give up all networks of that deploy.

To go on, read `deploy-status`, the line's log and the network itself, then
say which it is:

    deploy-request deploy/testnets-<name> "line 41 repeat"
    deploy-request deploy/testnets-<name> "line 41 done"

`repeat` is safe for a forge broadcast and for a single send. Their ledger
(`contracts/script/broadcast-ledger.mjs`) looks at every transaction the line
had planned, keeps the ones that are on the network, and goes on at the exact
next nonce. If a single send of the line is there with other values than the line
would send now, finished or not, it stops once and says so; `repeat` after that
sends the new one. `forge script --resume` is never used.

## Setting it up

A new Ubuntu 24.04 machine, x86, 2 cores and 16 GB, used for nothing else,
with only port 22 open. `install.sh` refuses another processor, because the
compiled contracts must be the ones GitHub built.

    C=<full commit sha on main>
    curl -fsSL -o install.sh "https://raw.githubusercontent.com/vaipakam/vaipakam/$C/ops/deploy-machine/install.sh"
    sudo bash install.sh "$C" "<the public ssh key that may log in>"
    sudo deploy-keys make
    sudo deploy-keys backup admin
    sudo deploy-keys backup plan-caller
    sudo bash install.sh --close

`deploy-keys make` makes three new keys and prints three addresses. The
deployer's key has no copy: it holds only gas, and a new one costs nothing.
The admin's and the plan caller's keys are written down once and kept offline,
because the contracts and the planned addresses depend on them. `--close` then
takes `sudo` away from every account.

Turn the machine on for a deploy and off after it. An update is a new
`install.sh` run before `--close`, or a new machine.

## What protects the keys, and what does not

- They are encrypted on the disk by systemd and handed to the sending service
  alone, as a file in memory. They are in no unit file, no environment
  variable of the service and no `.env`.
- `deploy-ask` has no `sudo`, is in no other group, cannot read the keys, the
  runs or another account's processes, and `install.sh` tries each of these.
- The firewall lets logins in, and lets out https, name lookups and time.
- Main networks are refused by the request, the preparation and the sending
  program, each by itself.

What it does not protect against:

- **Whoever controls the provider's account or the disk.** The encryption uses
  a key on the same disk, and also the machine's TPM where it has one. These
  are test keys for that reason. A main network is sent with a hardware
  wallet, which this machine does not do.
- **A commit on `main` that is itself bad.** The sending service runs that
  commit's own deploy scripts with the keys in hand. What stands before it is
  review, the owner's tag and approval, and the signature.
- **The checkout is owned by the sending service's own account.** It is not
  made read-only; a changed file is refused instead. At every start the
  sending program compares the signed files, the checkout and the whole build
  with what GitHub signed, and allows no change but in the records of the
  networks it deploys. Until the first broadcast has begun,
  the rehearsal must be younger than a day and no signing role may have sent
  anything since.
- **A key is in the arguments of `cast` while it runs:** when a hand step
  sends, when a stopped broadcast is finished one transaction at a time, and
  when a key's address is worked out. Only root and the service itself can
  read another process's arguments here.

## Tests

`deploy-machine.test.sh` runs the request, the preparation, the sending and
the publishing against a repository made for it, and checks the units. The
installation is tried on the first machine, with test networks only.
