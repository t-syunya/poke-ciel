-- ONLY for a physically separate temporary store. Never apply to product DB,
-- its backup, or any medium whose history violates the seven-day erase policy.
-- Local prototype: D1 Time Travel retention still blocks production activation.
CREATE TABLE temporary_battles (
  id TEXT PRIMARY KEY CHECK(length(id) > 0),
  owner_id TEXT NOT NULL CHECK(length(owner_id) > 0),
  revision INTEGER NOT NULL CHECK(typeof(revision) = 'integer' AND revision BETWEEN 0 AND 9007199254740991),
  -- Leave room for abandonment (30 days) plus expiry (7 days), matching
  -- temporaryLifetime's safe-integer arithmetic even for unfinished records.
  last_accepted_edit_at INTEGER NOT NULL CHECK(typeof(last_accepted_edit_at) = 'integer' AND last_accepted_edit_at BETWEEN 0 AND 9007196057940991),
  finished_at INTEGER CHECK(finished_at IS NULL OR (typeof(finished_at) = 'integer' AND finished_at BETWEEN last_accepted_edit_at AND last_accepted_edit_at + 2592000000)),
  deleted_at INTEGER CHECK(deleted_at IS NULL OR (typeof(deleted_at) = 'integer' AND deleted_at BETWEEN 0 AND 9007199254740991)),
  payload TEXT CHECK(payload IS NULL OR (json_valid(payload) AND length(CAST(payload AS BLOB)) <= 65536)),
  CHECK((deleted_at IS NULL AND payload IS NOT NULL) OR (deleted_at IS NOT NULL AND payload IS NULL))
);
