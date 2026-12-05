-- Apply only to the independent temporary database after 0000_temporary.sql.
-- Requests retain a digest, never a second copy of observations or inference.
CREATE TABLE temporary_mutations (
  owner_id TEXT NOT NULL,
  mutation_id TEXT NOT NULL,
  battle_id TEXT NOT NULL REFERENCES temporary_battles(id),
  request_hash TEXT NOT NULL CHECK(length(request_hash) = 64),
  base_revision INTEGER NOT NULL CHECK(typeof(base_revision) = 'integer' AND base_revision BETWEEN 0 AND 9007199254740990),
  accepted_at INTEGER NOT NULL CHECK(typeof(accepted_at) = 'integer' AND accepted_at BETWEEN 0 AND 9007196057940991),
  PRIMARY KEY(owner_id, mutation_id)
);
CREATE INDEX temporary_mutations_battle ON temporary_mutations(battle_id);
-- The expiry CAS and removal of derived request digests share one transaction.
CREATE TRIGGER temporary_mutations_expire AFTER UPDATE OF deleted_at ON temporary_battles
WHEN NEW.deleted_at IS NOT NULL
BEGIN
  DELETE FROM temporary_mutations WHERE battle_id = NEW.id;
END;
