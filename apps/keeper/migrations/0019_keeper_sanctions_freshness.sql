-- #4319 — when this keeper first saw the recorded OFAC publication part
-- applied, PRIVATE to the keeper. The sanctions freshness alert reads it to
-- tell how long a publication has stood part applied: the list records when
-- each batch landed (`lastUpdatedAt`), not when the publication's first batch
-- did, and an adder applying a long publication under its daily cap updates
-- every day while the publication stays part applied.
--
-- One row per network and list. A row is written the first time a run finds
-- the recorded publication part applied, kept while that same publication
-- (date and source hash) stays part applied, and deleted once it is fully
-- applied or replaced. So the age it gives is "at least": time before this
-- keeper first looked, or before a restore emptied the table, is not counted,
-- and the alert says so.
CREATE TABLE IF NOT EXISTS keeper_sanctions_freshness (
  chain_id          INTEGER NOT NULL,
  list_address      TEXT    NOT NULL,
  publication_date  INTEGER NOT NULL,
  source_hash       TEXT    NOT NULL,
  first_seen_partial_at INTEGER NOT NULL,
  PRIMARY KEY (chain_id, list_address)
);
