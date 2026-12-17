-- Member auth (Better Auth) tables — B1 dark spike.
-- Contract: sdq-emdash-internal-better-auth-member-contract.md §3, §6, §9 B1.
--
-- Generated with better-auth 1.7.30 `getMigrations(memberAuthOptions(...))`
-- (src/lib/member-auth.ts, ba_* modelName prefix) and reviewed by hand;
-- the only edits are IF NOT EXISTS so re-running is a no-op (idempotent).
-- Column names/types are exactly what the adapter expects — do not rename.
--
-- Apply per environment BEFORE setting MEMBER_AUTH_ENABLED=1, e.g. staging:
--   npx wrangler d1 execute ilhamsafaricom-staging --remote \
--     --file=migrations/0001_member_auth_ba_tables.sql
-- Production uses its own database name and only under the production
-- deploy contract (Henry deploys production). B1 does not apply this
-- anywhere; the route stays dark (404) until flag + secrets are set.
--
-- Note: ba_session."token" is a plain text column. Whether the stored
-- value equals the cookie token is a B1 spike item (see spike test);
-- do not claim hashed-at-rest parity with the EmDash D1 session driver
-- without that evidence.

CREATE TABLE IF NOT EXISTS "ba_user" (
	"id" text NOT NULL PRIMARY KEY,
	"name" text NOT NULL,
	"email" text NOT NULL UNIQUE,
	"emailVerified" integer NOT NULL,
	"image" text,
	"createdAt" date NOT NULL,
	"updatedAt" date NOT NULL
);

CREATE TABLE IF NOT EXISTS "ba_session" (
	"id" text NOT NULL PRIMARY KEY,
	"expiresAt" date NOT NULL,
	"token" text NOT NULL UNIQUE,
	"createdAt" date NOT NULL,
	"updatedAt" date NOT NULL,
	"ipAddress" text,
	"userAgent" text,
	"userId" text NOT NULL REFERENCES "ba_user" ("id") ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS "ba_account" (
	"id" text NOT NULL PRIMARY KEY,
	"accountId" text NOT NULL,
	"providerId" text NOT NULL,
	"userId" text NOT NULL REFERENCES "ba_user" ("id") ON DELETE CASCADE,
	"accessToken" text,
	"refreshToken" text,
	"idToken" text,
	"accessTokenExpiresAt" date,
	"refreshTokenExpiresAt" date,
	"scope" text,
	"password" text,
	"createdAt" date NOT NULL,
	"updatedAt" date NOT NULL
);

CREATE TABLE IF NOT EXISTS "ba_verification" (
	"id" text NOT NULL PRIMARY KEY,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expiresAt" date NOT NULL,
	"createdAt" date NOT NULL,
	"updatedAt" date NOT NULL
);

CREATE TABLE IF NOT EXISTS "ba_rate_limit" (
	"id" text NOT NULL PRIMARY KEY,
	"key" text NOT NULL UNIQUE,
	"count" integer NOT NULL,
	"lastRequest" bigint NOT NULL
);

CREATE INDEX IF NOT EXISTS "ba_session_userId_idx" ON "ba_session" ("userId");
CREATE INDEX IF NOT EXISTS "ba_account_userId_idx" ON "ba_account" ("userId");
CREATE INDEX IF NOT EXISTS "ba_verification_identifier_idx" ON "ba_verification" ("identifier");
