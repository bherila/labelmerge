-- Labels drawn in the label editor and saved by the person who made them. `design` is the whole
-- drawing as JSON (see src/lib/design.ts); each save replaces it if `version` is still the one
-- the editor loaded.
CREATE TABLE labels (
  id TEXT PRIMARY KEY,
  owner_subject TEXT NOT NULL,
  name TEXT NOT NULL,
  design TEXT NOT NULL,
  version INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX labels_owner ON labels (owner_subject, updated_at DESC);
