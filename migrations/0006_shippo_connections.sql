-- A dedicated Worker secret protects the token. Never store a plaintext key or signed label URL.
CREATE TABLE shippo_connections (
  owner_subject TEXT PRIMARY KEY,
  iv TEXT NOT NULL,
  ciphertext TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('test', 'live'))
);
