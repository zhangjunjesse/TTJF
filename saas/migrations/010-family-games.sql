-- A single time allowance and active device across games. Saving a game
-- does not change the revision of the family's points ledger.
CREATE TABLE saas_game_controls (
  family_id TEXT COLLATE NOCASE PRIMARY KEY REFERENCES saas_families(id) ON DELETE CASCADE,
  settings_revision INTEGER NOT NULL CHECK(settings_revision >= 1),
  settings TEXT NOT NULL CHECK(json_valid(settings)),
  wallet TEXT NOT NULL CHECK(json_valid(wallet)),
  active TEXT CHECK(active IS NULL OR json_valid(active))
) STRICT;
CREATE TABLE saas_game_saves (
  family_id TEXT COLLATE NOCASE NOT NULL REFERENCES saas_families(id) ON DELETE CASCADE,
  game_id TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK(revision >= 1),
  snapshot TEXT NOT NULL CHECK(json_valid(snapshot)),
  PRIMARY KEY(family_id, game_id)
) STRICT;
-- Permanent operation fingerprints are independent of ordinary gift requests.
CREATE TABLE saas_game_receipts (
  family_id TEXT COLLATE NOCASE NOT NULL REFERENCES saas_families(id) ON DELETE CASCADE,
  action_id TEXT NOT NULL,
  digest TEXT NOT NULL CHECK(length(digest)=64),
  PRIMARY KEY(family_id, action_id)
) STRICT;
INSERT INTO saas_schema_migrations(version) VALUES(10);
