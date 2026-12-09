ALTER TABLE saas_sessions ADD COLUMN device_role TEXT CHECK (device_role IS NULL OR device_role IN ('parent', 'child'));
INSERT INTO saas_schema_migrations(version) VALUES (9);
