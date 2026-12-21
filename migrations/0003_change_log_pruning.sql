-- The hourly job deletes changes older than the kept window (worker/store.ts, pruneChanges), so
-- only versions from a list's oldest remaining full copy onwards can be rebuilt. This lets it find
-- the old full copies without reading the whole log.
CREATE INDEX list_changes_snapshots ON list_changes (list_id, version, at) WHERE snapshot IS NOT NULL;
