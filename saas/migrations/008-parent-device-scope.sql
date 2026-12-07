-- Existing grants and writes from old clients cover only awards and redemption.
ALTER TABLE saas_parent_devices ADD COLUMN scope_version INTEGER NOT NULL DEFAULT 1
  CHECK (scope_version IN (1, 2));
INSERT INTO saas_schema_migrations(version) VALUES (8);
