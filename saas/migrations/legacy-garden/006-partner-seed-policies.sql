-- Operators open each crop through a parent task, earned family points, or both.
-- Household unlocks live with the family and are never removed by these settings.
CREATE TABLE saas_partner_seed_policies (
  crop_id TEXT PRIMARY KEY NOT NULL CHECK (crop_id IN ('sunflower')),
  task_enabled INTEGER NOT NULL CHECK (task_enabled IN (0,1)),
  suggested_points INTEGER NOT NULL CHECK (suggested_points BETWEEN 1 AND 9007199254740991),
  earned_threshold INTEGER CHECK (earned_threshold IS NULL OR earned_threshold BETWEEN 1 AND 9007199254740991)
) STRICT;
INSERT INTO saas_partner_seed_policies(crop_id,task_enabled,suggested_points,earned_threshold)
  VALUES('sunflower',1,5,NULL);
INSERT INTO saas_schema_migrations(version) VALUES (6);
