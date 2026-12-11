-- People who have signed in, so lists can show who owns, shares and changed them.
-- Refreshed from the identity provider at every sign-in; deleted with the person.
CREATE TABLE people (
  subject TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  email_verified INTEGER NOT NULL DEFAULT 0,
  last_seen_at TEXT NOT NULL
);

-- One row per list. `entries` is the whole ordered list as a JSON array (at most 1000
-- entries); it is only ever changed through version-checked operations, see list_changes.
CREATE TABLE lists (
  id TEXT PRIMARY KEY,
  owner_subject TEXT NOT NULL,
  name TEXT NOT NULL,
  settings TEXT NOT NULL,
  entries TEXT NOT NULL,
  entry_count INTEGER NOT NULL,
  version INTEGER NOT NULL,
  -- Random per write, so the change-log insert in the same batch can tell its own write applied.
  write_token TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL
);
CREATE INDEX lists_owner ON lists (owner_subject, updated_at DESC);

-- The operations that produced each version, with a full copy of the entries every 20
-- versions (and at version 1), so any version can be rebuilt by replaying from a copy.
CREATE TABLE list_changes (
  list_id TEXT NOT NULL REFERENCES lists (id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  subject TEXT NOT NULL,
  at TEXT NOT NULL,
  ops TEXT NOT NULL,
  snapshot TEXT,
  PRIMARY KEY (list_id, version)
);

-- Who a list is shared with. A share is made to an email address and stays pending
-- (subject NULL) until someone whose provider-verified address matches signs in.
CREATE TABLE list_members (
  id TEXT PRIMARY KEY,
  list_id TEXT NOT NULL REFERENCES lists (id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  subject TEXT,
  role TEXT NOT NULL CHECK (role IN ('viewer', 'editor')),
  added_by TEXT NOT NULL,
  added_at TEXT NOT NULL,
  claimed_at TEXT,
  notified_at TEXT,
  notify_error TEXT
);
CREATE UNIQUE INDEX list_members_list_email ON list_members (list_id, email);
CREATE UNIQUE INDEX list_members_list_subject ON list_members (list_id, subject) WHERE subject IS NOT NULL;
CREATE INDEX list_members_subject ON list_members (subject) WHERE subject IS NOT NULL;
CREATE INDEX list_members_pending ON list_members (email) WHERE subject IS NULL;

-- Share notifications sent, for rate limits. Recipient addresses are stored only as keyed hashes.
CREATE TABLE share_emails (
  sender_subject TEXT NOT NULL,
  recipient_hash TEXT NOT NULL,
  list_id TEXT NOT NULL,
  sent_at TEXT NOT NULL
);
CREATE INDEX share_emails_sender ON share_emails (sender_subject, sent_at);
CREATE INDEX share_emails_recipient ON share_emails (recipient_hash, list_id, sent_at);

-- Addresses (keyed hashes) that asked for no more email from this site.
CREATE TABLE email_suppressions (
  recipient_hash TEXT PRIMARY KEY,
  created_at TEXT NOT NULL
);
