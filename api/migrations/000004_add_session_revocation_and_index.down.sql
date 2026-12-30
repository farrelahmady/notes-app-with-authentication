-- Rollback for 000004_add_session_revocation_and_index.
DROP INDEX IF EXISTS sessions_user_id_expires_at_idx;
ALTER TABLE sessions DROP COLUMN IF EXISTS revoked_at;
