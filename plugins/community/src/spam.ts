// Spam heuristics (P2): hold suspicious content for moderation instead of
// blocking outright — false positives land in the queue, not in a void.
// Staff and trusted members are exempt (handled by caller).
export const BANNED_PHRASES = [
  "free money", "crypto giveaway", "double your bitcoin", "guaranteed profit",
  "work from home earn", "earn $", "make money fast", "casino bonus",
  "viagra", "seo service cheap", "buy followers", "telegram investment",
];
export const NEW_MEMBER_DAYS = 7;
export const NEW_MEMBER_LINK_LIMIT = 2;

export function countLinks(text: string): number {
  return (text.match(/https?:\/\/|www\./gi) ?? []).length;
}

export interface SpamVerdict { hold: boolean; reason: string }

export function parseWatchedWords(raw: string | null | undefined): string[] {
  return [...new Set((raw ?? "").split(/[\n,]/).map(w=>w.trim().toLowerCase()).filter(w=>w.length>=2))].slice(0,200);
}
export function checkSpam(
  text: string,
  opts: { joinedAt?: string | null; trusted?: boolean; now?: Date; watchedWords?: string[] },
): SpamVerdict {
  if (opts.trusted) return { hold: false, reason: "" };
  const lower = text.toLowerCase();
  const phrase = [...BANNED_PHRASES, ...(opts.watchedWords ?? [])].find((p) => lower.includes(p));
  if (phrase) return { hold: true, reason: `banned phrase: ${phrase}` };
  const joined = opts.joinedAt ? new Date(opts.joinedAt).getTime() : 0;
  const ageDays = joined ? ((opts.now ?? new Date()).getTime() - joined) / 86400000 : 0;
  // Unknown join date counts as new: err toward the queue.
  if (ageDays < NEW_MEMBER_DAYS && countLinks(text) > NEW_MEMBER_LINK_LIMIT) {
    return { hold: true, reason: "new member link limit" };
  }
  return { hold: false, reason: "" };
}
