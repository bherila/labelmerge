-- Invitations to labelmerge that list owners asked the identity provider to send, so someone who
-- has never signed in can be admitted and then see the lists shared with them. The provider keeps
-- one pending invitation per address for this application, so this keeps one row per address too.
-- The link is never stored: the provider returns it once, to the person who asked.
-- A row goes when that address claims its shares (the invitation did its job), when the last
-- pending share to it is removed (the invitation is revoked), or with the person who sent it.
CREATE TABLE invitations (
  email TEXT PRIMARY KEY,
  provider_id INTEGER NOT NULL,
  invited_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX invitations_invited_by ON invitations (invited_by);
