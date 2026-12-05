-- New product tables only. Apply to an empty reviewed database, never the spike DB.
-- Tombstones are kept in resources. Updates never implicitly insert a resource.
-- This migration deliberately stores no observation/inference/meta temporary data.
CREATE TABLE resource_access (
  user_id TEXT PRIMARY KEY REFERENCES user(id),
  status TEXT NOT NULL CHECK(status IN ('pending','approved','suspended')),
  role TEXT NOT NULL CHECK(role IN ('member','admin'))
);
CREATE TABLE resources (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL REFERENCES resource_access(user_id),
  revision INTEGER NOT NULL CHECK(revision BETWEEN 0 AND 9007199254740991),
  payload TEXT NOT NULL CHECK(json_valid(payload)),
  deleted_at INTEGER,
  last_mutation TEXT
);
CREATE INDEX resources_owner ON resources(owner_id);
CREATE TABLE invitations (
  email TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
CREATE TABLE resource_leases (
  resource_id TEXT PRIMARY KEY REFERENCES resources(id),
  token TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE resource_mutations (
  owner_id TEXT NOT NULL REFERENCES resource_access(user_id),
  mutation_id TEXT NOT NULL,
  resource_id TEXT NOT NULL REFERENCES resources(id),
  request TEXT NOT NULL,
  response TEXT NOT NULL CHECK(json_valid(response)),
  created_at INTEGER NOT NULL,
  PRIMARY KEY(owner_id, mutation_id)
);
