-- App-owned sign-in challenges. Timestamps are UTC Unix milliseconds.
CREATE TABLE login_otp (
  email TEXT PRIMARY KEY NOT NULL,
  generation TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  created_at INTEGER NOT NULL
) STRICT;

CREATE INDEX login_otp_expires_idx ON login_otp (expires_at, email);
