-- The partner garden has its own inventory and version. It never writes the
-- family's points ledger or the older farm. Removing a family removes its save
-- and idempotency receipts together; removing one member preserves the garden.
CREATE TABLE saas_partner_gardens (
  family_id TEXT COLLATE NOCASE PRIMARY KEY NOT NULL REFERENCES saas_families(id) ON DELETE CASCADE,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision BETWEEN 1 AND 9007199254740991),
  state TEXT NOT NULL CHECK (json_valid(state) AND json_type(state)='object'),
  clock TEXT NOT NULL CHECK (json_valid(clock) AND json_type(clock)='object'),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;
CREATE TABLE saas_partner_garden_actions (
  family_id TEXT COLLATE NOCASE NOT NULL REFERENCES saas_partner_gardens(family_id) ON DELETE CASCADE,
  action_id TEXT NOT NULL,
  input_digest TEXT NOT NULL CHECK (length(input_digest)=64),
  revision INTEGER NOT NULL CHECK (revision BETWEEN 2 AND 9007199254740991),
  created_at TEXT NOT NULL,
  PRIMARY KEY (family_id,action_id)
) STRICT;
INSERT INTO saas_schema_migrations(version) VALUES (4);
