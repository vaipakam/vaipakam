## Governance — one license map: BUSL-1.1 changing to GPL-3.0-or-later, integration surface under Apache-2.0

The repository now has one map of which license covers each path, `licensing.json`, with `LICENSING.md` generated from it and `licensing/check-licenses.mjs` holding the tree to it in CI, in the pre-deploy check (step 1g4) and on every release ref. A header, a package license field or a license file that disagrees with the map is a red check.

Most of the repository stays under the Business Source License 1.1, with its parameters fixed. The Licensor is the person who owns the code, named in the copyright line of every license and notice file. The Additional Use Grant is written out: production use is allowed except running a competing lending, borrowing or rental deployment, or helping move users or funds to another platform; further grants are listed at a published address, which the website redirects to the list in the repository, a list CI only lets grow and whose redirect CI checks. The Change Date is a concrete date, each released version's release day plus four years, and the release gate refuses a version tag whose date does not match. On that date the version changes to GPL-3.0-or-later, with an additional term that keeps the original author's credit visible, in place of MIT.

The integration surface moves to Apache-2.0: the ABIs and typed loaders, the platform's own Solidity interfaces, the messenger port, the embedded lending kit and the public data feed's format. Each of those folders carries its own license and notice files. An Apache-2.0 Solidity file may import only files under the same license, outside copies or dependencies, so the surface can be taken under Apache-2.0 alone; the two interfaces that are internal plumbing built on BUSL types stay under the BUSL as listed exceptions. Copies of outside code keep their upstream license and are listed in the map with their origin.

About sixty of our own files that carried a stray MIT header now carry the license the map gives them, and every package declares its license. `licensing/apply-headers.mjs` made those changes and is the tool for the next one. The apps show the copyright line from one shared constant, which the checker holds to the same holder as the map. ADR-0012 records the decision and supersedes the protocol half of ADR-0009; the public keeper bot stays MIT, with its copyright line and a notice file updated in its own repository.

The owner still confirms the final wording of the credit term and the credit line. The grants address goes live with the next website deploy. A later change switches the Licensor and the copyright holder when ownership of the code moves to a company.

Closes #4447

> Caveat: two Seaport interface files carry types copied from Seaport 1.6 under our own header; they are left as they were and flagged on the pull request for a decision.
