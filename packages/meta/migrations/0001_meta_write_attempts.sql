-- Isolated synthetic database only. Retired writers must outlive object rows.
CREATE TABLE meta_write_attempts (
  object_key TEXT PRIMARY KEY,
  object_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL CHECK(created_at>=0),
  retired_at INTEGER CHECK(retired_at>=created_at)
) STRICT;
INSERT INTO meta_write_attempts SELECT object_key,hash,created_at,NULL FROM meta_objects;
CREATE TRIGGER meta_attempt_insert AFTER INSERT ON meta_objects BEGIN
  INSERT INTO meta_write_attempts VALUES(NEW.object_key,NEW.hash,NEW.created_at,NULL);
END;
CREATE TRIGGER meta_attempt_replace AFTER UPDATE OF object_key ON meta_objects
WHEN OLD.object_key<>NEW.object_key BEGIN
  UPDATE meta_write_attempts SET retired_at=MAX(created_at,NEW.created_at)
    WHERE object_key=OLD.object_key;
  INSERT INTO meta_write_attempts VALUES(NEW.object_key,NEW.hash,NEW.created_at,NULL);
END;
CREATE TRIGGER meta_attempt_delete AFTER DELETE ON meta_objects BEGIN
  DELETE FROM meta_write_attempts WHERE object_key=OLD.object_key AND retired_at IS NULL;
END;
