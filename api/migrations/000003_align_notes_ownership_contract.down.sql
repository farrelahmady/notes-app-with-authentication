-- Rollback for 000003_align_notes_ownership_contract.
DROP INDEX IF EXISTS notes_user_id_updated_at_id_idx;
ALTER TABLE notes ADD CONSTRAINT notes_content_check CHECK (btrim(content) <> '');
