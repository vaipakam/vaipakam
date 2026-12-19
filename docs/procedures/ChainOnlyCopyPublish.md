# Publishing the chain-only copy (#4431)

The chain-only copy of the app is the build of `apps/app` that reads only the
chain and is served from IPFS. CI builds and checks it on every change
(`.github/workflows/chain-only-copy.yml`) but never publishes it. Publishing
is an owner step, taken by hand, in the order below. Every step after the
first needs the owner's approval at the time.

## What CI gives you

Each run of the workflow uploads an artifact `chain-only-copy-<commit>` with:

- `chain-only-copy.car`: the copy, packed by the pinned packer in
  `tools/ipfs-car` (its whole tree pinned by its own `package-lock.json`).
- `chain-only-copy.json`: the record of that run: the CID, the commit and
  ref, the CAR's sha256, the packer's and verifier's versions and lockfile
  hashes, and every file's path, size and sha256.

The run built the copy twice and both gave the same CID, and the verifier in
`tools/car-verify` (its own CAR reader; it does not use the packer) hashed
every block against its CID and found the files in the CAR equal to the
build, none extra and none missing.

## Before the first publish

The copy is not published until these have landed on `main`:

- **#4730: NFT approvals a refused step leaves behind are recorded and
  shown.** The copy already records an ERC-20 approval a step made when the
  step that would have used it is refused, and offers its removal. #4730 does
  the same for NFT approvals: each step records the approval it made, the
  notice reads `isApprovedForAll` / `getApproved` from the chain, removal is
  its own step under the same read rules, and a reading never clears a
  record. Until it lands, a refused NFT step could leave an approval the copy
  does not show.

## Steps

1. **Tag, then run the workflow on the tag.** Publish only a commit carrying
   a release tag (`v*`, which only the owner can create). In GitHub Actions,
   run "Chain-only copy" by hand (Run workflow) with the tag as the ref, and
   wait for it to pass.
2. **Take the CID from that run's artifact, and nowhere else.** Download
   `chain-only-copy-<commit>` from the run for the tagged commit. The CID is
   `cid` in `chain-only-copy.json`. Compare its `commit` with the commit
   the tag points to (`git rev-parse <tag>^{commit}`) and its `ref` with the
   tag; if either differs, refuse the artifact and stop. A run on any other
   commit, even one with the same files, is not used.
3. **Check the CAR again on your own machine before pinning.** From a clean
   checkout of the tagged commit, with the verifier and its lockfile from
   that same commit (never a newer `tools/car-verify`, and never one
   installed from anywhere but that commit's lockfile):

   ```bash
   pnpm install --frozen-lockfile
   npm ci --ignore-scripts --prefix tools/car-verify
   npm ci --ignore-scripts --prefix tools/ipfs-car
   VITE_BUILD_MODE=chain-only pnpm --filter @vaipakam/app exec vite build --outDir dist-copy
   node tools/car-verify/verify-car.mjs chain-only-copy.car apps/app/dist-copy <cid>
   ```

   It must print `OK <cid>`. A local build that does not verify against the
   CI CAR means the build is not reproducible on this machine: stop and
   investigate, do not pin.
4. **Pin exactly that CAR.** Upload `chain-only-copy.car` to the pin service
   (the provider decision is in
   `docs/DesignsAndPlans/IPFSHostingPipelineDesign.md`) and confirm the
   service reports the same root CID. Never pin a CAR built any other way.
5. **Point names at that CID only.** Set the ENS content hash and the
   DNSLink record to the CID from step 2. Nothing else is ever written there.
6. **Record it.** Put the CID, the tag and the run link in the www release
   notes and on #4460 (the anti-impersonation record), so a reader can check
   the address they were given.

## What never happens

- No CI job pins, uploads or writes a name. The workflow holds no secret.
- No CID is taken from a PR run, a branch run or a local build alone.
- The packer and verifier are not upgraded except in a reviewed change to
  their `package.json` and `package-lock.json`.
