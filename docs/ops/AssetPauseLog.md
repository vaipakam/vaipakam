# Per-asset pause log (#3880)

Every use of the per-asset pause (`AdminFacet.pauseAsset`) and every lift is
recorded here, in public, under the rule in
[`IncidentRunbook.md`](IncidentRunbook.md) §3.8. Since #3978 the contract's
events carry the pause's ground and the keccak-256 of its notice block here
(`AssetPauseEnabled`, `AssetPauseNoticeAttached`, `AssetPauseDisabled`), so
anyone can check a notice against the chain; this file holds the words.

## Rules for this file

- **Append only.** Add an entry for each pause and a line for each lift.
  Nothing already written is rewritten or removed. A correction is a new
  line under the entry, starting "Correction (date):".
- **Open it at once.** Opening the entry is a step of the incident
  checklist (§3.8): the network, the asset, the time, the ground and
  one sentence go in straight away.
- **A second-reason entry states its discrepancy in the first entry.** It
  carries three more fields, filled when the entry is opened and never left
  for later: the reading, what it disagrees with, and the block or
  transaction that shows it. A second-reason pause with no stated
  discrepancy is outside the rule and is lifted; the daily launch check
  reports such an entry.
- **"Evidence follows" is for the first reason only.** Evidence of an asset's
  own fault that would help someone exploit it while it is still open is
  added once it is safe; until then the entry says "Evidence follows."
- **Say what the pause stops that day.** What the pause refuses can change
  between builds, so each entry states it as of the day it was opened.
- **A further pause of a paused asset is a new block, not a new entry.** It
  records its own ground and notice on the chain, so its notice block and
  transaction go under the open entry, on a line starting "Paused again
  (date):".
- **A watcher's timed pause has no entry.** It states its own signal,
  figures and end on the chain (`AssetAutoPaused`) and ends by itself; it is
  written here only when a standing pause follows it.
- **The notice block is what the chain's hash commits to.** Each pause
  entry and each lift line carries one fenced block opened by the line
  ` ```notice ` and closed by ` ``` `. The hashed bytes are the UTF-8 text
  between those two fence lines, without the newline before the closing
  fence: `keccak-256` of exactly that text is the hash passed to
  `pauseAsset`, `attachAssetPauseNotice`, `unpauseAsset` or
  `unpauseAssetIfPauseCount`
  (`cast keccak "$(cat notice.txt)"` with the block's text in
  `notice.txt`). The block is written before the transaction, so it never
  names the transaction; the transaction goes on the line after it. A
  notice block is never edited, and a correction is a new line.
- **One machine-readable marker per pause and per lift**, so the daily
  launch check can compare this file with each network: a pause entry
  starts with `<!-- pause network=<folder> asset=<address> -->` and a lift
  line with `<!-- lift network=<folder> asset=<address> -->`, where
  `<folder>` is the network's folder under `contracts/deployments/`. An
  entry is open until a lift marker for the same network and asset follows
  it.

## Entry template

````markdown
<!-- pause network=<folder> asset=<address> -->
### <network>: <asset symbol> (<address>), paused <YYYY-MM-DD HH:MM> UTC

```notice
Pause of <address> on <network>.
Ground: <1 HostileTokenCode | 2 WrongReading | 3 PosingAsAnother>. <One sentence.>
Reading (ground 2 only): <the platform reading that is wrong: a price source, the liquidity reading, or a limit>
Disagrees with (ground 2 only): <the independent source it disagrees with, and by how much>
Shown by (ground 2 only): <block number or transaction hash>
Posing as (ground 3 only): <the token it presents as, and that token's contract on this network>
```

- Notice hash: <0x…, as in the event; for ground 1 or 3 placed without a
  notice, "to follow", then the attach transaction once written>
- Transaction: <hash>
- Evidence: <links; for ground 1 only, "Evidence follows." while the fault is open>
- What the pause stops today: <new positions and loan sales in the asset>.
  Every close-out, top-up and reserve funding stays open.
- Lifting: <after handover, through the Timelock's delay; before handover the
  admin lifts it directly>.

<!-- lift network=<folder> asset=<address> -->
```notice
Lift of the pause of <address> on <network>. <What changed.>
```
- Lifted <YYYY-MM-DD HH:MM> UTC, transaction <hash>, notice hash <0x…>.
````

## Entries

None yet.
