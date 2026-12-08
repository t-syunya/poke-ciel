-- Preserve existing observations and mutation receipts while raising only the
-- temporary payload limit. Run through the transactional migration runner.
PRAGMA defer_foreign_keys = ON;
CREATE TABLE temporary_mutations_capacity_copy AS SELECT * FROM temporary_mutations;
DELETE FROM temporary_mutations;
CREATE TABLE temporary_battles_expanded (
  id TEXT PRIMARY KEY CHECK(length(id) > 0),
  owner_id TEXT NOT NULL CHECK(length(owner_id) > 0),
  revision INTEGER NOT NULL CHECK(typeof(revision) = 'integer' AND revision BETWEEN 0 AND 9007199254740991),
  -- Leave room for abandonment (30 days) plus expiry (7 days), matching
  -- temporaryLifetime's safe-integer arithmetic even for unfinished records.
  last_accepted_edit_at INTEGER NOT NULL CHECK(typeof(last_accepted_edit_at) = 'integer' AND last_accepted_edit_at BETWEEN 0 AND 9007196057940991),
  finished_at INTEGER CHECK(finished_at IS NULL OR (typeof(finished_at) = 'integer' AND finished_at BETWEEN last_accepted_edit_at AND last_accepted_edit_at + 2592000000)),
  deleted_at INTEGER CHECK(deleted_at IS NULL OR (typeof(deleted_at) = 'integer' AND deleted_at BETWEEN 0 AND 9007199254740991)),
  payload TEXT CHECK(payload IS NULL OR (json_valid(payload) AND length(CAST(payload AS BLOB)) <= 1048576)),
  CHECK((deleted_at IS NULL AND payload IS NOT NULL) OR (deleted_at IS NOT NULL AND payload IS NULL))
);

INSERT INTO temporary_battles_expanded SELECT * FROM temporary_battles;
DROP TABLE temporary_battles;
ALTER TABLE temporary_battles_expanded RENAME TO temporary_battles;
INSERT INTO temporary_mutations SELECT * FROM temporary_mutations_capacity_copy;
DROP TABLE temporary_mutations_capacity_copy;
CREATE TRIGGER temporary_mutations_expire AFTER UPDATE OF deleted_at ON temporary_battles
WHEN NEW.deleted_at IS NOT NULL
BEGIN
  DELETE FROM temporary_mutations WHERE battle_id = NEW.id;
END;
