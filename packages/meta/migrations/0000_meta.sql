-- Independent synthetic-only database; never apply to auth/resources databases.
PRAGMA foreign_keys = ON;
CREATE TABLE meta_objects (
  hash TEXT PRIMARY KEY CHECK(length(hash)=64 AND hash NOT GLOB '*[^a-f0-9]*'),
  object_key TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK(kind IN ('snapshot','species')),
  species_id TEXT,
  created_at INTEGER NOT NULL CHECK(created_at>=0),
  state TEXT NOT NULL CHECK(state IN ('preparing','ready','deleting')),
  CHECK((kind='snapshot' AND species_id IS NULL) OR
        (kind='species' AND species_id IS NOT NULL))
) STRICT;
CREATE TABLE meta_heads (
  dataset TEXT PRIMARY KEY,
  generation INTEGER NOT NULL CHECK(generation>0),
  current_hash TEXT REFERENCES meta_objects(hash),
  previous_hash TEXT REFERENCES meta_objects(hash),
  attempted_at INTEGER NOT NULL CHECK(attempted_at>=0),
  succeeded_at INTEGER CHECK(succeeded_at>=0 AND succeeded_at<=attempted_at)
) STRICT;
CREATE TABLE battle_meta_refs (
  battle_id TEXT NOT NULL,
  species_id TEXT NOT NULL,
  object_hash TEXT NOT NULL REFERENCES meta_objects(hash),
  revision INTEGER NOT NULL CHECK(revision>=0),
  last_manual_edit_at INTEGER NOT NULL CHECK(last_manual_edit_at>=0),
  finished_at INTEGER CHECK(finished_at>=last_manual_edit_at),
  expires_at INTEGER NOT NULL CHECK(expires_at>last_manual_edit_at),
  PRIMARY KEY(battle_id,species_id)
) STRICT;
CREATE INDEX battle_meta_expiry ON battle_meta_refs(expires_at);
CREATE INDEX battle_meta_object ON battle_meta_refs(object_hash);
