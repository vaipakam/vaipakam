# apps/keeper-db: the keeper's own way to its databases

The keeper, the auto-pause watcher and the safety relayer run on an always-on
machine and keep their state in two D1 databases: the shared `vaipakam-warm`
and the keeper's private `vaipakam-keeper-db`. From a machine the only other way
to them is Cloudflare's account interface, whose token cannot be limited to one
database. This Worker is bound to the two databases and nothing else, and each
program has a token of its own that lets it do only what that program needs.

It has no schedule, no signing key and no chain access. Nothing public calls it.

## What it accepts

`POST /shared/query` or `POST /keeper/query`, with the program's token as a
bearer token. The body is one statement, `{ "sql", "params" }`, or a batch,
`{ "batch": [{ "sql", "params" }, …] }`. The answer has the shape Cloudflare's
interface gives, so the keeper's one client
([`apps/keeper/host/d1Http.ts`](../keeper/host/d1Http.ts)) reads both.

Which tables each program may read and write is one list,
[`packages/lib/src/keeperDbPolicy.ts`](../../packages/lib/src/keeperDbPolicy.ts).
Every statement is checked against it before anything runs, and one refused
statement refuses its whole batch. A form the check does not know is refused,
never let through. Schema changes and `d1_migrations` writes are always
refused: migrations are applied by the deploys, not through here. The keeper's
tests run the programs' own statements through the same list, so a new table a
pass uses needs a line there in the same change.

| Answer | Meaning |
| --- | --- |
| 200 | ran |
| 400 | not a statement, the database refused it, or a failure of no known kind |
| 401 | no token, an unknown one, or one that two programs share |
| 403 | the statement is outside the program's list |
| 413 | the body is too large |
| 429 | the database cannot take more work now |
| 503 | a fault that passes by itself |

The keeper counts a 5xx as an outage and everything else as a refusal, except a
429 from the shared database (see "Chain-only mode" in
[`docs/ops/KeeperMachine.md`](../../docs/ops/KeeperMachine.md)). So an unknown
failure is a 400 here, never a 5xx.

A refusal names the program, the database and the reason, never a bound value.

## Making it (operator)

1. Publish it: `pnpm --filter @vaipakam/keeper-db run deploy`.
2. Give each program its own token, random and at least 32 characters. A
   shorter one counts as not set, and a value two programs share is refused for
   both. From `apps/keeper-db/`, typed at the prompt and never on a command
   line:

   ```bash
   pnpm exec wrangler secret put KEEPER_TOKEN
   pnpm exec wrangler secret put AUTO_PAUSE_TOKEN
   pnpm exec wrangler secret put SAFETY_RELAYER_TOKEN
   ```

3. On the machine, set `KEEPER_DB_SERVICE_URL` and that program's token as
   `KEEPER_DB_SERVICE_TOKEN` in the program's own env file, and empty
   `CLOUDFLARE_D1_API_TOKEN`. Restart the program and read its start line: it
   says the keeper's own database service is used.
4. Revoke the account token only when nothing uses it any more: the keeper, the
   auto-pause watcher and the safety relayer, on every machine that has them, a
   standby included. Read each program's start line first. One that still has
   the old token loses its database at once, and its safety work stops with it.
5. Take `vaipakam-keeper-db` out of `DEPLOY_LAG_HELD` in
   `.github/workflows/deploy-lag.yml`.

**To stop one program from outside the machine**, delete or replace its token
here. Its next request is refused and it does nothing more until its env file
holds the new token.

## Development

```bash
pnpm --filter @vaipakam/keeper-db test
pnpm --filter @vaipakam/keeper-db typecheck
```
