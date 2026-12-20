-- Bootstrap system data (docs/environment-manifest.md §6).
-- Idempotent; applied by both deploy workflows AFTER deploy, and only
-- once every table it touches exists (allowed_domains, options,
-- _emdash_collections, community). On a fresh copy those EmDash
-- tables are born at first run / setup wizard, so the workflow
-- defers this file with a loud warning instead of dying on an empty
-- database; rerunning the workflow after the wizard applies it.
-- SQL cannot guard a missing table (prepare fails before any WHERE),
-- so the existence check lives in the workflow, not here.
-- The workflow substitutes __SITE_STAGING__ (true|false) and
-- __TEAM_DOMAIN__ (apex domain) and __SITE_ORIGIN__ before applying.
--
-- EmDash is the internal-team / CMS door only: public email domains
-- must never self-register into it. Community members sign in through
-- Better Auth. The team domain auto-provisions Author (30); raising
-- someone to Editor/Admin is an explicit admin action, never email.
UPDATE allowed_domains SET enabled = 0
 WHERE domain IN ('gmail.com', 'yahoo.com', 'outlook.com', 'live.com',
                  'hotmail.com', 'proton.me', 'icloud.com');
INSERT INTO allowed_domains (domain, default_role, enabled)
VALUES ('__TEAM_DOMAIN__', 30, 1)
ON CONFLICT(domain) DO UPDATE SET default_role = 30, enabled = 1;

-- The Staging badge follows the environment, declared here instead of
-- drifting in the database (production once showed "Staging").
INSERT INTO options (name, value) VALUES ('site:staging', '__SITE_STAGING__')
ON CONFLICT(name) DO UPDATE SET value = excluded.value;

-- Anti auto-seed belt: a site that already has collections is never
-- re-seeded (menus/settings would be overwritten).
INSERT OR IGNORE INTO options (name, value)
SELECT 'emdash:seed_complete', 'true'
 WHERE EXISTS (SELECT 1 FROM _emdash_collections);

-- Community email origin follows the deployment hostname.
UPDATE community SET site_origin = '__SITE_ORIGIN__'
 WHERE id = 'sdq' AND site_origin <> '__SITE_ORIGIN__';
