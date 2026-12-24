# apps/rpc-proxy — RPC proxy for the connected apps (#1724, #4216)

The connected app reads chain state from the browser. Until this Worker, a
build that wanted a keyed provider endpoint put its URL in a `VITE_*_RPC_URL`
variable, and Vite compiles the whole `import.meta.env` object into the
bundle, so the key was readable by anyone who opened the page. This Worker
holds each chain's provider URL as a secret and forwards only the reads the
app makes. A build that sets `VITE_RPC_PROXY_ORIGIN` ships this Worker's
origin and no key.

It has two routes. `/rpc/<chainId>` forwards chain reads and is what most of
this page is about. `/bundler/<route>/<chainId>` hands a passkey account's
signed step to a relay service; it is off until its secret is bound (see
"The passkey relay route").

**On for the testnets since 2026-11-04.** A merge to `main` that touches
`apps/rpc-proxy/` or `packages/lib/` deploys this Worker through its own
Workers Build, and the connected app's production build reads through it
(`VITE_RPC_PROXY_ORIGIN=https://rpc.vaipakam.com`). A build that does not set
the variable reads chains exactly as before. The current state is at the end
of "Turning it on".

## What it forwards

`POST /rpc/<chainId>`, a JSON-RPC call or a batch of up to 50. The rules are
one module, [`packages/lib/src/rpcProxyPolicy.ts`](../../packages/lib/src/rpcProxyPolicy.ts),
which the app also reads to size its batches:

- **Reads only.** A fixed method list: `eth_call`, `eth_estimateGas`, block,
  transaction, receipt, balance, code, storage and nonce reads, fee reads,
  and `eth_getLogs`. Nothing that sends, signs or subscribes:
  `eth_sendRawTransaction` is refused, because the app sends every
  transaction through the user's own wallet.
- **Bounded log scans.** `eth_getLogs` must name 1 to 10 contract addresses
  and either one block hash or a numeric range of at most 2,000 blocks.
  Tags such as `latest` are refused, since a tagged range's width cannot be
  known without another call.
- **Every method has a stated shape** (#1283). A contract call or gas
  estimate takes a transaction and an optional block, never a third
  "state override" parameter (that turns a read into a simulation service);
  account reads take an address and a block; block reads a block and a
  boolean; `eth_feeHistory` at most 100 blocks and 10 percentiles; the
  plain reads take no params. Anything else is refused with `-32602` and
  never forwarded.
- `eth_chainId` is answered from the route, without asking upstream.

A refused call gets its own JSON-RPC error and the rest of the batch still
goes. Every HTTP-level refusal (rate limit, missing secret, upstream down)
makes the app's transport fall back to the chain's public endpoint, so the
proxy failing degrades reads to what a build without it does today rather
than stopping them.

## What it protects, and what it does not

- **The key stays out of the bundle**, and out of every response and log.
  An upstream error's message is scrubbed of the URL's parts and of anything
  URL- or credential-shaped, and its `data` is passed on only when it is hex
  (revert data, which the app needs to name a contract error).
- **Dedicated keys.** The secrets are `RPC_PROXY_<CHAIN>`, never the
  keeper's or indexer's `RPC_*` entries, so browser traffic cannot spend the
  quota the keeper needs to act on a loan in time.
- **A mis-pointed secret is refused.** The first forwarded request per chain
  in each Worker isolate asks the upstream for its chain id
  (`@vaipakam/lib/rpcIdentity`); an upstream answering for another chain gets
  `502 upstream-chain-mismatch` and nothing is forwarded.
- **The Origin check is not authentication.** It stops another site's page
  from using the proxy through a visitor's browser. A script can send any
  `Origin`, so what bounds a script is two per-IP budgets: one on requests
  (`RPC_CALLER_RATELIMIT`, 300 a minute, each carrying at most 50 calls)
  and one on the calls themselves (`RPC_CALL_RATELIMIT`, #1283), charged by
  weight: a plain read is 1 unit, a contract call 2, a gas estimate 3, a
  block with its transactions 5, a log scan 10, and a request takes one slot
  per 25 units it forwards (at least one). So fifty log scans cost twenty
  times a block poll instead of the same, and 200 slots a minute bound what
  one address can make the provider do.
- **Upstream answers are capped.** The proxy reads an upstream answer only
  up to 8 MiB and answers `502 upstream-answer-too-large` past it, so a
  heavy answer cannot hold a Worker's memory; the app falls back to the
  public endpoint for that request.
- **The rate limit is per Cloudflare location.** Callers spread across many
  addresses can each spend that much. The outer bound is the provider plan
  behind each key: give each `RPC_PROXY_*` key its own plan or spending cap,
  so abuse of the proxy can exhaust only that.
- **No WebSocket.** A proxied build polls for new blocks instead of
  subscribing, so on-page updates after a transaction arrive on the next
  poll rather than at once.

## The passkey relay route

A passkey can't send a transaction itself. The account signs its step, and a
relay service puts it on chain and is repaid from the account's own balance.
`POST /bundler/<route>/<chainId>` keeps that service's key on the server and
its view of the caller to this Worker's address. Its rules are one module,
[`packages/lib/src/passkeyRelayPolicy.ts`](../../packages/lib/src/passkeyRelayPolicy.ts):

- **Two methods.** `eth_estimateUserOperationGas` and `eth_sendUserOperation`,
  one call at a time, to the one EntryPoint the app is pinned to.
- **A closed shape.** Exactly the fields of an operation the account pays for
  itself. A paymaster (sponsorship) field is refused, because the service
  would bill it to our key.
- **Its own origins and budget.** `PASSKEY_RELAY_ORIGIN` lists only the app
  with passkey accounts; `PASSKEY_RELAY_RATELIMIT` allows 20 calls a minute
  from one address, about ten steps.
- **Routes `one` and `two`.** The secret `PASSKEY_RELAY_<ROUTE>_<CHAIN>`
  holds the service's whole URL, so any service that speaks ERC-4337 for
  EntryPoint v0.7 fits, and changing it needs no app build. With no secret
  bound the route answers `503 relay-not-configured`.
- **No retry and no log of a step.** A failed send goes back to the app, which
  tries its next relay and then offers the signed step for any ordinary
  wallet to send. The signature covers the calls, the fee caps and the time
  limit, so neither this Worker nor the service can change them.

### Turning on the passkey relay

Each step needs the owner's go-ahead.

1. Choose the service and create a key used only here. If the key can be
   limited to methods, allow the two above and `eth_chainId`, which the proxy
   asks once to confirm the network. Give the plan a spending cap.
2. Create `PASSKEY_RELAY_ONE_BASE_SEPOLIA` (and `_ARB_SEPOLIA`,
   `_BNB_TESTNET`) in the Secrets Store, each the service's full URL for that
   network. `PASSKEY_RELAY_TWO_*` is the second service.
3. Add each as a `secrets_store_secrets` entry in `wrangler.jsonc`, binding
   and secret under the same name, and merge.
4. Build the app with `VITE_PASSKEY_BUNDLERS=one` (or `one,two`). They are
   tried in order.
5. Run `apps/alpha05/e2e/live/passkey-relay-watch.cjs`: it checks the route
   without sending anything.

## Why it waits for Workers Paid

The account is on Workers Free (100,000 requests a day across every Worker,
and 10 ms of CPU per request). An open app tab polls for new blocks every
few seconds, which is hundreds of requests an hour before any page reads,
so the free allowance would not carry a public launch.
The owner's decision on #1724 is to build the proxy now and run it on
Workers Paid at mainnet; the app's build refuses a mainnet deployment
without `VITE_RPC_PROXY_ORIGIN`, so the gate cannot be skipped. On the
testnets until then, a keyed URL should be restricted to the app's origins
in the provider's dashboard.

## Turning it on

Each step needs the owner's go-ahead.

1. Create the `RPC_PROXY_*` secrets in the account Secrets Store
   (`vaipakam-credentials`, the store the other Workers use), each a new
   provider key restricted to this proxy. `wrangler` validates every
   binding at deploy, so `wrangler.jsonc` binds only the chains whose key
   exists. Today that is the three testnets (Base Sepolia, Arbitrum Sepolia,
   BNB Testnet). The five mainnet entries are added back with their keys at
   mainnet. On mainnet `FRONTEND_ORIGIN` lists only apps we deploy and
   control, so the same change removes any app we do not:
   `https://alpha06.vaipakam.com`, another team's app on our subdomain, is
   listed for the testnets only, and joins mainnet if and when we take it
   over. A chain with no binding answers `503 chain-not-configured`, and
   the app falls back to that chain's public endpoint.
2. Set `FRONTEND_ORIGIN` to the app's origins if they differ from the
   committed value.
3. `pnpm --filter @vaipakam/rpc-proxy run deploy`, from a clean checkout.
   It runs `wrangler deploy` through the shared stamped wrapper, which
   records the commit on the version so the hourly deploy-lag check can
   place it. The hostname `rpc.vaipakam.com` is declared in
   `wrangler.jsonc` (`routes`), so a deploy attaches it and keeps it
   attached.
4. Check it: `curl -s -H 'origin: https://app.vaipakam.com' -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber","params":[]}' https://rpc.vaipakam.com/rpc/84532`
   should return a block number. Without the `origin` header the answer is
   `403`, which is correct.
5. Build the app with `VITE_RPC_PROXY_ORIGIN` set and every
   `VITE_*_RPC_URL` / `VITE_*_WSS_URL` unset (the build refuses otherwise),
   then retire the old keys that shipped in earlier bundles: they were
   public.

**State (2026-11-04).** On for the testnets. The proxy is deployed at
`rpc.vaipakam.com` with the three testnet keys bound, and the connected
app's Workers Build sets `VITE_RPC_PROXY_ORIGIN=https://rpc.vaipakam.com`
with no per-chain RPC URL. Ethereum and Base mainnet have no key yet, so the
app's ENS and Base reads use public endpoints. The account is still on
Workers Free (100k requests a day, shared); when the allowance runs out the
app falls back to public endpoints until it resets. Since 2026-11-04 the proxy
has its own Workers Build: a merge to `main` that touches `apps/rpc-proxy/`
or `packages/lib/` deploys it (`pnpm run deploy`).

## Development

```bash
pnpm --filter @vaipakam/rpc-proxy typecheck
pnpm --filter @vaipakam/rpc-proxy test
```
