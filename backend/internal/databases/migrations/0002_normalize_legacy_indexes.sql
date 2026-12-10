-- Normalize index history left by earlier AutoMigrate runs. Every statement is
-- idempotent, so it is safe both for installations adopted at 0001 and for
-- databases created by an older release that still carried the legacy
-- users_email_key constraint or a unique idx_users_email index.

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_email_key;
DROP INDEX IF EXISTS idx_users_email;
CREATE INDEX IF NOT EXISTS idx_users_email ON users (email);
CREATE UNIQUE INDEX IF NOT EXISTS idx_users_verified_email ON users (email) WHERE email_verified = true AND deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_forum_threads_created_at_id ON forum_threads (created_at DESC, id DESC) WHERE deleted_at IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_training_sessions_legacy_source ON training_sessions (user_id, source_kind, source_record_id);
CREATE INDEX IF NOT EXISTS idx_training_sessions_history ON training_sessions (user_id, occurred_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_training_sessions_filter ON training_sessions (user_id, mode, status, occurred_at DESC, id DESC);
