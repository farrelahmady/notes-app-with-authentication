-- Align the notes schema with the notes API contract: content may be an empty
-- string (only NOT NULL is required) and list queries are supported by an
-- owner-scoped deterministic ordering index.

ALTER TABLE notes DROP CONSTRAINT IF EXISTS notes_content_check;

CREATE INDEX IF NOT EXISTS notes_user_id_updated_at_id_idx
    ON notes (user_id, updated_at DESC, id DESC);
