-- Isolated synthetic database only. Never expire an active publication by age.
CREATE TABLE meta_publication_reservations (
  token TEXT PRIMARY KEY,
  object_hash TEXT NOT NULL
) STRICT;
CREATE INDEX meta_publication_object ON meta_publication_reservations(object_hash);
