-- Links a list's owner made to share it with one person they pass the link to themselves. The
-- identity provider holds the link: it lets someone new in, spends the owner's invitation and gives
-- it back when unused. Here is only which list the link is for.
-- The address is never stored, only its hash; the owner sees it once, when it is made.
-- No foreign key to the list: when a list goes, its links are still revoked at the provider.
CREATE TABLE list_links (
  id TEXT PRIMARY KEY,
  list_id TEXT NOT NULL,
  code_hash TEXT NOT NULL UNIQUE,
  provider_id INTEGER NOT NULL UNIQUE,
  -- The provider's page for new people, without the code at its end.
  signup_base TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('viewer', 'editor')),
  label TEXT,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  -- Who is using the link right now, while the provider is asked; its maker once it is cancelled.
  held_by TEXT,
  held_at TEXT
);
CREATE INDEX list_links_list ON list_links (list_id);
CREATE INDEX list_links_created_by ON list_links (created_by);
