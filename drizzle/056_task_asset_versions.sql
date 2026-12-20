-- Revisions point to the existing immutable objects. The parent file fixes
-- the owner and task namespace. Neither text nor filesystem paths live here.
CREATE TABLE IF NOT EXISTS task_asset_versions (
  asset_id uuid NOT NULL REFERENCES task_assets(id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version BETWEEN 1 AND 1024),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes integer NOT NULL CHECK (size_bytes BETWEEN 0 AND 65536),
  saved_at timestamptz NOT NULL,
  PRIMARY KEY (asset_id, version)
);

-- Keep the pointer and the version row in the same transaction, including
-- writes made by a previous application build during a rolling upgrade.
CREATE OR REPLACE FUNCTION pcp_capture_task_asset_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO task_asset_versions(asset_id,version,sha256,size_bytes,saved_at)
    VALUES(NEW.id,NEW.version,NEW.sha256,NEW.size_bytes,NEW.updated_at);
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER pcp_task_asset_version_capture
  AFTER INSERT OR UPDATE OF version ON task_assets FOR EACH ROW
  EXECUTE FUNCTION pcp_capture_task_asset_version();

-- Older files have one verifiable pointer. Unreferenced objects may belong
-- to other files or aborted writes, so keep the actual version number.
INSERT INTO task_asset_versions(asset_id,version,sha256,size_bytes,saved_at)
  SELECT id,version,sha256,size_bytes,updated_at FROM task_assets
  ON CONFLICT (asset_id,version) DO NOTHING;

INSERT INTO schema_migrations(version,checksum)
  VALUES('056_task_asset_versions','task_asset_versions_v1') ON CONFLICT DO NOTHING;
