CREATE UNIQUE INDEX saas_push_session_user_idx ON saas_sessions(token_hash,user_id);
CREATE TABLE saas_push_subscriptions (
  id TEXT PRIMARY KEY NOT NULL,
  endpoint TEXT NOT NULL UNIQUE CHECK(length(endpoint) BETWEEN 1 AND 4096),
  p256dh TEXT NOT NULL CHECK(length(p256dh)=87),
  auth TEXT NOT NULL CHECK(length(auth)=22),
  session_hash TEXT NOT NULL,
  family_id TEXT COLLATE NOCASE NOT NULL,
  user_id TEXT COLLATE NOCASE NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY(session_hash,user_id) REFERENCES saas_sessions(token_hash,user_id) ON DELETE CASCADE,
  FOREIGN KEY(family_id,user_id) REFERENCES saas_memberships(family_id,user_id) ON DELETE CASCADE
) STRICT;
CREATE INDEX saas_push_subscriptions_user_idx ON saas_push_subscriptions(user_id);
CREATE INDEX saas_push_subscriptions_session_idx ON saas_push_subscriptions(session_hash);

CREATE TABLE saas_push_deliveries (
  subscription_id TEXT NOT NULL REFERENCES saas_push_subscriptions(id) ON DELETE CASCADE,
  task_id TEXT NOT NULL,
  due_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL CHECK(attempts >= 0),
  retry_at INTEGER,
  PRIMARY KEY(subscription_id,task_id,due_at)
) STRICT;
CREATE INDEX saas_push_delivery_due_idx ON saas_push_deliveries(due_at);
INSERT INTO saas_schema_migrations(version) VALUES (7);
