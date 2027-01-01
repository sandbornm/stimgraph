CREATE TABLE IF NOT EXISTS import_hydration_cooldowns (
  owner_id TEXT PRIMARY KEY NOT NULL,
  retry_at INTEGER NOT NULL
);
