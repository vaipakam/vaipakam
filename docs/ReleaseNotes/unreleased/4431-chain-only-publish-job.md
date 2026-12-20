## Chain-only copy: a CI job builds it and records its content address

A new workflow builds the chain-only copy of the app on every change to the app, its shared packages or the Terms pages, then builds it a second time from the same commit and packs both builds into IPFS content-addressed archives. The job fails unless the two builds give the same address, so the address a reader is told can be reproduced from the source.

The copy no longer carries the hosting files the hosted app uses (`_headers`, `_redirects`); they mean nothing on IPFS, and the copy's own check refuses a build that still has them.

The job publishes nothing. It keeps the archive and a small record (address, commit, packing tool) as a build artifact for 90 days. Pinning the copy, and pointing a name at it, are owner steps taken by hand; when a copy is published, its address goes in the www release notes and on the anti-impersonation record (#4460).

Advances #4431.

The packer and a separate checker now each have their own pinned dependency tree (their own lockfiles, installed with no install scripts). The checker reads the archive without the packer, hashes every block against its address and requires the files inside to equal the build, none extra or missing; the job proves the checker refuses an altered build. The record now lists the tool versions, the archive's checksum and every file's checksum. The owner's publishing steps, which re-run the checker before pinning and point names only at that address, are written down in the procedures.
