-- Add explicit server-side revocation state for sessions and the composite
-- lookup index used by authenticated session lifecycle queries.

ALTER TABLE sessions ADD COLUMN revoked_at TIMESTAMPTZ NULL;

CREATE INDEX IF NOT EXISTS sessions_user_id_expires_at_idx
    ON sessions (user_id, expires_at);
