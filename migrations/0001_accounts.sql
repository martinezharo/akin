-- Better Auth's tables, named and typed as its Kysely adapter expects
-- (src/server/schema.test.ts checks there is nothing left to migrate).
CREATE TABLE "user" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "name" TEXT NOT NULL,
  "email" TEXT NOT NULL UNIQUE,
  "emailVerified" INTEGER NOT NULL,
  "image" TEXT,
  "createdAt" DATE NOT NULL,
  "updatedAt" DATE NOT NULL
);
CREATE TABLE "session" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "expiresAt" DATE NOT NULL,
  "token" TEXT NOT NULL UNIQUE,
  "createdAt" DATE NOT NULL,
  "updatedAt" DATE NOT NULL,
  "ipAddress" TEXT,
  "userAgent" TEXT,
  "userId" TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE
);
CREATE INDEX "session_userId_idx" ON "session" ("userId");
CREATE TABLE "account" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "accountId" TEXT NOT NULL,
  "providerId" TEXT NOT NULL,
  "userId" TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  "accessToken" TEXT,
  "refreshToken" TEXT,
  "idToken" TEXT,
  "accessTokenExpiresAt" DATE,
  "refreshTokenExpiresAt" DATE,
  "scope" TEXT,
  "password" TEXT,
  "createdAt" DATE NOT NULL,
  "updatedAt" DATE NOT NULL
);
CREATE INDEX "account_userId_idx" ON "account" ("userId");
CREATE TABLE "verification" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "identifier" TEXT NOT NULL,
  "value" TEXT NOT NULL,
  "expiresAt" DATE NOT NULL,
  "createdAt" DATE NOT NULL,
  "updatedAt" DATE NOT NULL
);
CREATE INDEX "verification_identifier_idx" ON "verification" ("identifier");

-- Counts each user's writes. A write that read an older version aborts and
-- runs again (src/server/store.ts), which is what keeps two taps, or two
-- devices, from paying for the same thing twice.
CREATE TABLE user_versions (
  user_id TEXT NOT NULL PRIMARY KEY REFERENCES "user" ("id") ON DELETE CASCADE,
  version INTEGER NOT NULL
);

-- Times are unix milliseconds; local dates are `YYYY-MM-DD` where the user is.
CREATE TABLE profiles (
  id TEXT NOT NULL PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES "user" ("id") ON DELETE CASCADE,
  display_name TEXT NOT NULL,
  username TEXT UNIQUE,
  email TEXT NOT NULL,
  pet_skin TEXT,
  pet_hair TEXT,
  -- JSON array. Null on accounts from before skins were bought one by one.
  owned_pet_skins TEXT,
  time_zone TEXT,
  last_reviewed_on TEXT NOT NULL,
  -- JSON array.
  recent_icons TEXT NOT NULL,
  -- Null until the guest data of the first browser has been brought over.
  imported_local_data_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE wallets (
  user_id TEXT NOT NULL PRIMARY KEY REFERENCES "user" ("id") ON DELETE CASCADE,
  balance INTEGER NOT NULL,
  lifetime_earned INTEGER NOT NULL,
  xp INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE streaks (
  id TEXT NOT NULL PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  -- The id the browser made; what the client calls the streak's id.
  client_id TEXT NOT NULL,
  name TEXT NOT NULL,
  icon TEXT NOT NULL,
  days INTEGER NOT NULL,
  created_on TEXT NOT NULL,
  reward_eligible INTEGER NOT NULL,
  sort_order INTEGER NOT NULL,
  deleted_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (user_id, client_id)
);

CREATE TABLE check_ins (
  id TEXT NOT NULL PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  streak_id TEXT NOT NULL REFERENCES streaks (id) ON DELETE CASCADE,
  local_date TEXT NOT NULL,
  completed_at INTEGER NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('today', 'review', 'import')),
  UNIQUE (streak_id, local_date)
);
CREATE INDEX check_ins_by_user_date ON check_ins (user_id, local_date);

-- One row per coin (and XP) earned. Undoing a check-in deletes its row.
CREATE TABLE coin_ledger (
  id TEXT NOT NULL PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  check_in_id TEXT NOT NULL UNIQUE,
  streak_id TEXT NOT NULL,
  local_date TEXT NOT NULL,
  amount INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX coin_ledger_by_user_date ON coin_ledger (user_id, local_date);

CREATE TABLE friendships (
  id TEXT NOT NULL PRIMARY KEY,
  -- Both user ids in order, so a pair has one row whoever asked.
  pair_key TEXT NOT NULL UNIQUE,
  requester_id TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  recipient_id TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'accepted')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX friendships_by_requester ON friendships (requester_id);
CREATE INDEX friendships_by_recipient ON friendships (recipient_id);

-- What it takes to undo the last action, for a few seconds.
CREATE TABLE undo_records (
  id TEXT NOT NULL PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES "user" ("id") ON DELETE CASCADE,
  -- A review's days share one record. Null for the other kinds.
  session_id TEXT,
  snapshot TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  UNIQUE (user_id, session_id)
);
CREATE INDEX undo_records_by_expiry ON undo_records (expires_at);
