-- One platform selection is shared by every family. Account permissions remain
-- explicit deployment configuration; family ownership never grants this role.
CREATE TABLE saas_partner_game_settings (
  singleton INTEGER PRIMARY KEY NOT NULL CHECK (singleton=1),
  game_id TEXT NOT NULL CHECK (length(game_id) BETWEEN 1 AND 80),
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 9007199254740991),
  updated_by TEXT COLLATE NOCASE REFERENCES saas_users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL
) STRICT;
INSERT INTO saas_schema_migrations(version) VALUES (6);
