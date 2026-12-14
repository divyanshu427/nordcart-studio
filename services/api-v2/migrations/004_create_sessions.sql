-- 004: sessions
-- One row per logged-in browser. The browser holds a random token in an
-- httpOnly cookie; this table holds only its SHA-256 HASH.
--
-- Why hash it? If this table ever leaks (a backup, a SQL injection, a curious
-- employee), the attacker gets hashes, not tokens, and a hash can't be put in
-- a cookie. Unlike passwords, tokens are 256 random bits, so a FAST hash
-- (SHA-256) is enough: there is nothing to guess.
--
-- RULE: never edit this file after it has been applied anywhere.

CREATE TABLE sessions (
  -- SHA-256 of the token, as 64 hex characters. ascii_bin: compared byte for
  -- byte (no case-insensitive collation tricks), and 1 byte per character.
  id          CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  user_id     BIGINT UNSIGNED NOT NULL,
  expires_at  DATETIME(3)     NOT NULL,
  created_at  DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

  PRIMARY KEY (id),
  -- Lets a cleanup job find expired sessions without scanning the whole table:
  -- DELETE FROM sessions WHERE expires_at < UTC_TIMESTAMP(3)
  KEY idx_sessions_expires_at (expires_at),

  -- Deleting a user logs them out everywhere, automatically.
  -- (The foreign key also gets an index on user_id: "all sessions of user X".)
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
