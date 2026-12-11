-- Address lists saved by signed-in people. `subject` is the identity provider's opaque subject;
-- no name or email is stored here (they live only in the person's own session cookie).
CREATE TABLE address_lists (
  id TEXT PRIMARY KEY,
  subject TEXT NOT NULL,
  name TEXT NOT NULL,
  addresses TEXT NOT NULL,
  settings TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX address_lists_subject_updated ON address_lists (subject, updated_at DESC);
