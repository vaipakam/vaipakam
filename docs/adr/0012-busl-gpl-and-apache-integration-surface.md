# ADR-0012: BUSL-1.1 changing to GPL-3.0-or-later, with the integration surface under Apache-2.0

**Status:** Accepted (supersedes the protocol half of [ADR-0009](0009-bsl-vs-mit-license.md))
**Date:** 2026-12-13

## Context

ADR-0009 put the whole monorepo under BSL-1.1, converting to MIT. The
`LICENSE` that carried it had four defects:

- the Licensor was a brand, not a person or company that can grant a
  license;
- the Additional Use Grant line pointed at a list without saying where it
  was;
- the Change Date was "five years after production deployment", which is
  not a date, and BUSL itself caps the change at four years from each
  version's first public release;
- the Change License was MIT, which lets anyone close a copy after the
  date, and the interfaces and ABIs that integrators need were under the
  same restrictive license as the protocol itself.

About 60 of our own files also carried MIT headers that the license did
not match, and no `package.json` declared a license.

## Decision

`licensing.json` is the one map of which license covers each path, and
`licensing/check-licenses.mjs` holds the tree to it in CI, in
`predeploy-check.sh` (step 1g4) and on every release ref. `LICENSING.md` is
generated from the map.

- **BUSL-1.1** covers everything except the integration surface: the
  contracts, the apps, the Workers, the shared library, the docs and the
  scripts. The Licensor is the person who owns the code. The Additional
  Use Grant is written out in `LICENSE`: production use is allowed except
  running a competing lending, borrowing or rental deployment, or helping
  move users or funds from this platform to another. Further uses the
  Licensor grants are listed at a published address, from a list in the
  repository that CI only lets grow.
- **Change Date** is a concrete date: each released version's own release
  day plus four years, set in the release commit. The release gate refuses
  a `v*` tag whose date is not that.
- **Change License** is GPL-3.0-or-later, with an additional term under
  section 7(b) that keeps the original author's credit visible. After the
  date the code stays open; anyone who wants a closed copy still needs a
  commercial license.
- **Apache-2.0** covers the integration surface: the ABIs and typed
  loaders (`packages/contracts`), the platform's own Solidity interfaces,
  the messenger port, the embedded lending kit and the public data feed's
  format. Any SDK package made later goes there too. Apache-2.0 code can be
  used inside GPL-3.0 work. An Apache-2.0 Solidity file may import only
  Apache-2.0 files, outside copies or dependencies, so it can be taken under
  Apache-2.0 alone; the two interfaces that are internal plumbing built on
  BUSL types (the launch's call on its readiness gate and the Diamond's
  swap-attempt host) stay under the BUSL and are listed as exceptions.
- **Copies of outside code** keep their upstream license and are listed in
  the map with their origin.
- The public reference keeper bot stays MIT, as ADR-0009 decided.

## Consequences

**Positive**

- One map, one checker, one generated explanation: a header, a package
  field or a license file that disagrees with the map is a red check.
- Integrators can build on the interfaces and ABIs without the BUSL
  restriction.
- Each release has a date a reader can check.

**Negative / accepted costs**

- BUSL is not an OSI open-source license. Programmes that require one see
  the Apache-2.0 surface only until each version's Change Date.
- Every release commit must update the Change Date; the gate makes a missed
  update a failed release, not a wrong license.
- When ownership of the code moves to a company, the Licensor and the
  copyright line change in the map, the license files and the apps'
  copyright line, in one follow-up change.

## Alternatives considered

- **Keep MIT as the Change License.** Rejected: it lets anyone close a copy
  after the date.
- **GPL from day one.** Rejected for the protocol: it does not stop a
  competing deployment of the same code during the protected period.
- **AGPL as the Change License.** Weighed; GPL-3.0-or-later was chosen for
  the whole BUSL group so one license applies after the date.
