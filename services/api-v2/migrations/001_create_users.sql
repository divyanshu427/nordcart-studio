-- 001: users
-- People who can log in to the admin app (used from Phase 9: authentication).
--
-- RULE: never edit this file after it has been applied anywhere.
-- To change the table, add a new migration (e.g. 004_add_users_name.sql).

CREATE TABLE users (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  email         VARCHAR(255)    NOT NULL,
  password_hash VARCHAR(255)    NOT NULL,   -- argon2/bcrypt hash, NEVER the plain password
  role          ENUM('admin', 'editor') NOT NULL DEFAULT 'editor',
  created_at    DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at    DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),

  PRIMARY KEY (id),
  -- Case-insensitive (utf8mb4_0900_ai_ci), so Ana@x.com and ana@x.com can't both exist.
  UNIQUE KEY uq_users_email (email)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
