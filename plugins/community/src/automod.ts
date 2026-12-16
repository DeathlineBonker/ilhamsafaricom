// Contract 4 AutoMod: domain / shortener / duplicate / mention holds.
// Pure + shared by the server verdict (feed.ts) and the Settings dry-run
// preview, so what the owner previews is exactly what members hit.
// Holds only — never deletes, never bans. Staff are exempt (caller).
import { checkSpam, countLinks, parseWatchedWords } from "./spam";

export const SHORTENER_DOMAINS = [
  "bit.ly", "tinyurl.com", "t.co", "goo.gl", "ow.ly", "is.gd", "buff.ly",
  "cutt.ly", "rebrand.ly", "shorturl.at", "rb.gy", "tiny.cc", "s.id",
  "lnkd.in", "qr.ae", "v.gd", "x.co", "yourls.org", "shorte.st",
  "adf.ly", "bc.vc", "ouo.io", "exe.io", "gplinks.co", "linkvertise.com",
] as const;

export interface AutoModConfig {
  enabled: boolean;
  blockedDomains: string[];
  holdShorteners: boolean;
  mentionLimit: number; // 0 = off
  duplicateWindowHours: number;
}
export const DEFAULT_AUTOMOD: AutoModConfig = {
  enabled: true, blockedDomains: [], holdShorteners: true,
  mentionLimit: 5, duplicateWindowHours: 24,
};

export function parseDomainList(raw: string | null | undefined): string[] {
  const out = new Set<string>();
  for (const part of (raw ?? "").split(/[\n,;\s]+/)) {
    const d = normalizeDomain(part);
    if (d) out.add(d);
  }
  return [...out].slice(0, 200);
}

/** "https://www.Example.com/path" | "*.example.com" | "example.com" -> "example.com" */
export function normalizeDomain(raw: string): string | null {
  let s = (raw ?? "").trim().toLowerCase();
  if (!s) return null;
  s = s.replace(/^\*\./, "").replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  s = s.split(/[/?#]/)[0].split("@").pop() ?? "";
  s = s.replace(/:\d+$/, "").replace(/^www\./, "").replace(/\.$/, "");
  // Hostname shape: labels + a TLD of >=2 letters (or punycode).
  if (!/^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(s)
    && !/^(?=.{4,253}$)([a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+xn--[a-z0-9-]+$/.test(s)) return null;
  return s;
}

/** Every hostname mentioned in text: scheme URLs, www., and bare domains. */
export function extractDomains(text: string): string[] {
  const found = new Set<string>();
  const re = /(?:https?:\/\/|www\.)[^\s<>"')\]]+|(?<![\w@])(?:[a-z0-9-]+\.)+[a-z]{2,24}\b(?:\/[^\s<>"')\]]*)?/gi;
  for (const m of text.match(re) ?? []) {
    const d = normalizeDomain(m.replace(/[.,;:!?]+$/, ""));
    if (d) found.add(d);
  }
  return [...found];
}

export const domainMatches = (domain: string, blocked: string) =>
  domain === blocked || domain.endsWith(`.${blocked}`);

export function countMentions(text: string): number {
  // @name mentions; emails (name@host) do not count (preceded by word char).
  return (text.match(/(?<![\w@])@[A-Za-z0-9_][A-Za-z0-9_.-]{0,30}/g) ?? []).length;
}

/** Normalized text for duplicate detection: case/punct/URL/space-insensitive. */
export function normalizeForDuplicate(text: string): string {
  return text.toLowerCase()
    .replace(/https?:\/\/\S+|www\.\S+/g, " ")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .replace(/\s+/g, " ").trim();
}
export const DUPLICATE_MIN_CHARS = 24;

/** Sync fingerprint (FNV-1a 64-bit hex pair) — collision risk is fine here:
 *  a match only holds for human review, it never blocks or bans. */
export function contentFingerprint(text: string): string | null {
  const norm = normalizeForDuplicate(text);
  if (norm.length < DUPLICATE_MIN_CHARS) return null;
  let h1 = 0xcbf29ce484222325n, h2 = 0x84222325cbf29ce4n;
  const prime = 0x100000001b3n, mask = (1n << 64n) - 1n;
  for (let i = 0; i < norm.length; i++) {
    const c = BigInt(norm.charCodeAt(i));
    h1 = ((h1 ^ c) * prime) & mask;
    h2 = ((h2 ^ (c + BigInt(i % 251))) * prime) & mask;
  }
  return `${h1.toString(16).padStart(16, "0")}${h2.toString(16).padStart(16, "0")}`;
}

export interface AutoModVerdict { hold: boolean; reasons: string[] }

export function evaluateAutoMod(
  text: string,
  config: AutoModConfig,
  // mentionCount: validated member mentions from Portable Text (real
  // ids, ED-21). When given it replaces the @name text regex, so a
  // label with spaces counts once and forged/legacy @text counts zero.
  opts: { trusted?: boolean; duplicate?: boolean; mentionCount?: number } = {},
): AutoModVerdict {
  if (!config.enabled) return { hold: false, reasons: [] };
  const reasons: string[] = [];
  const domains = extractDomains(text);
  // Owner-blocked domains hold even for trusted members: the owner named
  // them explicitly. Shorteners/mentions/duplicates spare trusted members
  // (their track record is the signal), matching checkSpam's exemption.
  for (const d of domains) {
    const hit = config.blockedDomains.find((b) => domainMatches(d, b));
    if (hit) reasons.push(`automod: blocked domain ${d}`);
  }
  if (!opts.trusted) {
    if (config.holdShorteners) {
      for (const d of domains) {
        if ((SHORTENER_DOMAINS as readonly string[]).some((s) => domainMatches(d, s)))
          reasons.push(`automod: link shortener ${d}`);
      }
    }
    if (config.mentionLimit > 0 && (opts.mentionCount ?? countMentions(text)) > config.mentionLimit)
      reasons.push(`automod: mention limit (${config.mentionLimit})`);
    if (opts.duplicate)
      reasons.push(`automod: duplicate content (${config.duplicateWindowHours}h window)`);
  }
  return { hold: reasons.length > 0, reasons: [...new Set(reasons)] };
}

/** Settings dry-run: full verdict (watched words + spam + AutoMod) for a
 *  sample, using unsaved settings. Duplicate cannot be previewed without
 *  the live corpus, so it is reported as not-checked, never faked. */
export function dryRunPreview(input: {
  text: string; watchedWords: string; config: AutoModConfig;
  trusted?: boolean; joinedDaysAgo?: number;
}): { hold: boolean; reasons: string[]; links: number; mentions: number; domains: string[]; duplicateChecked: false } {
  const joinedAt = input.joinedDaysAgo === undefined ? null
    : new Date(Date.now() - input.joinedDaysAgo * 86400000).toISOString();
  const spam = checkSpam(input.text, {
    joinedAt, trusted: input.trusted,
    watchedWords: parseWatchedWords(input.watchedWords),
  });
  const auto = evaluateAutoMod(input.text, input.config, { trusted: input.trusted });
  const reasons = [...(spam.hold ? [`spam: ${spam.reason}`] : []), ...auto.reasons];
  return {
    hold: reasons.length > 0, reasons,
    links: countLinks(input.text), mentions: countMentions(input.text),
    domains: extractDomains(input.text), duplicateChecked: false,
  };
}

export function automodConfigFromRow(row: {
  automod_enabled?: number | null; automod_blocked_domains?: string | null;
  automod_hold_shorteners?: number | null; automod_mention_limit?: number | null;
} | null | undefined): AutoModConfig {
  if (!row) return { ...DEFAULT_AUTOMOD };
  return {
    enabled: row.automod_enabled !== 0,
    blockedDomains: parseDomainList(row.automod_blocked_domains),
    holdShorteners: row.automod_hold_shorteners !== 0,
    mentionLimit: Math.min(50, Math.max(0, row.automod_mention_limit ?? DEFAULT_AUTOMOD.mentionLimit)),
    duplicateWindowHours: DEFAULT_AUTOMOD.duplicateWindowHours,
  };
}
