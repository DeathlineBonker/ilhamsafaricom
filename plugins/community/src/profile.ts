// Own-profile domain door (Fase 3A): the ONE owner of bio/avatar
// rules for the human profile form (feed action update-my-profile)
// and the MCP update_my_profile tool, so a member and their agent
// can never drift. Identity is the caller's session/token user id
// only; no input here can name another member.
//
// avatar_source (schema v55): 'provider' = the Google/provider
// photo, refreshed by syncMemberProfile on sign-in; 'custom' = a
// photo the member (or their agent) chose, which sync must never
// overwrite. Clearing the avatar returns to 'provider' (the old
// MCP clear behaviour): the next sync refills the provider photo.
import { getDb } from "./store";
import { safeAvatarUrl } from "./rules";
import { MEDIA_PATH_RE, kindFromSrc } from "./media/registry";
import type { D1DatabaseLike } from "./schema";

export type AvatarSource = "provider" | "custom";

export interface OwnProfile {
  display_name: string;
  bio: string;
  avatar_url: string;
  avatar_source: AvatarSource;
}

export class ProfileInputError extends Error {
  code = "INVALID_INPUT";
  constructor(message: string) {
    super(message);
    this.name = "ProfileInputError";
  }
}

export const PROFILE_BIO_MAX = 280;

/** A profile photo is an image uploaded to this community (its
 *  /api/community/media/... path, registry-validated) or a plain
 *  https photo (the same safeAvatarUrl rule Google photos pass).
 *  Anything else is refused, never stored. */
export function safeProfileAvatarUrl(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const url = raw.trim();
  if (!url || url.length > 500) return "";
  if (MEDIA_PATH_RE.test(url) && kindFromSrc(url) === "image") return url;
  return safeAvatarUrl(url);
}

export async function getOwnProfile(
  userId: string, dbOverride?: D1DatabaseLike,
): Promise<OwnProfile | null> {
  const db = dbOverride ?? (await getDb());
  const row = await db.prepare(
    "SELECT display_name, bio, avatar_url, avatar_source FROM community_profiles WHERE user_id = ?",
  ).bind(userId).first<OwnProfile>();
  if (!row) return null;
  return {
    display_name: row.display_name ?? "",
    bio: row.bio ?? "",
    avatar_url: row.avatar_url ?? "",
    avatar_source: row.avatar_source === "custom" ? "custom" : "provider",
  };
}

export async function updateOwnProfile(
  userId: string,
  input: { bio?: string | null; avatar_url?: string | null },
  dbOverride?: D1DatabaseLike,
): Promise<{ ok: true; bio: string; avatar_url: string; avatar_source: AvatarSource }> {
  // Validate before any write: a refused avatar must not save a
  // half-applied bio either.
  let bio: string | undefined;
  if (input.bio !== undefined) {
    if (input.bio !== null && typeof input.bio !== "string")
      throw new ProfileInputError("Bio must be text.");
    bio = String(input.bio ?? "").trim();
    if (bio.length > PROFILE_BIO_MAX)
      throw new ProfileInputError(
        `Bio must be ${PROFILE_BIO_MAX} characters or fewer.`);
  }
  let avatar: string | undefined;
  let avatarSource: AvatarSource | undefined;
  if (input.avatar_url !== undefined) {
    if (input.avatar_url === null || input.avatar_url === "") {
      avatar = "";
      avatarSource = "provider";
    } else {
      avatar = safeProfileAvatarUrl(input.avatar_url);
      if (!avatar)
        throw new ProfileInputError(
          "avatar_url must be an image uploaded to this community or a plain https URL, or null to clear.");
      avatarSource = "custom";
    }
  }
  const db = dbOverride ?? (await getDb());
  const row = await getOwnProfile(userId, db);
  const nextBio = bio ?? row?.bio ?? "";
  const nextAvatar = avatar ?? row?.avatar_url ?? "";
  const nextSource = avatarSource ?? row?.avatar_source ?? "provider";
  await db.prepare(
    `INSERT INTO community_profiles (user_id, display_name, avatar_url, avatar_source, bio, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(user_id) DO UPDATE SET
       avatar_url = excluded.avatar_url,
       avatar_source = excluded.avatar_source,
       bio = excluded.bio,
       updated_at = excluded.updated_at`,
  ).bind(userId, row?.display_name ?? "", nextAvatar, nextSource,
    nextBio, new Date().toISOString()).run();
  return { ok: true, bio: nextBio, avatar_url: nextAvatar, avatar_source: nextSource };
}
