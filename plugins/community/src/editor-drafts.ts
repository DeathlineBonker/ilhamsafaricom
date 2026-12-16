// ED-37: safe local drafts. A draft is keyed by account + surface +
// content id + field, so switching accounts in the same browser (owner
// <-> member in Henry's Chrome) can never restore another account's
// draft, and editing two posts never cross-restores. Drafts expire
// after 7 days and are cleared on submit (editor.clear()).
// Server-side cross-device drafts are deliberately not built (D6).
import type { PortableText } from "./portable";

export const DRAFT_TTL_MS = 7 * 24 * 3600 * 1000;
const PREFIX = "sdq-draft:v2:";
const LEGACY_PREFIX = "wys-draft:";
// Pre-account title/lesson drafts: keyed by path/lesson only, so they
// could belong to another account — deleted, never restored.
const LEGACY_PREFIXES = [LEGACY_PREFIX, "wys-draft-title:", "sdq-lesson-draft:"];

export interface DraftIdentity {
  /** Signed-in account id; "anon" when unknown (never shared with a real account). */
  accountId: string;
  /** Surface slug, e.g. "composer", "comment", "review", "quest", "event". */
  surface: string;
  /** Content id being edited, or "new" for a fresh composer. */
  contentId?: string;
  /** Field name inside the surface (body/content/description...). */
  field?: string;
}

const part = (v: string | undefined, fallback: string) =>
  encodeURIComponent((v ?? "").trim() || fallback);

export function draftKey(id: DraftIdentity): string {
  return PREFIX + [
    part(id.accountId, "anon"),
    part(id.surface, "editor"),
    part(id.contentId, "new"),
    part(id.field, "body"),
  ].join(":");
}

export interface DraftEnvelope {
  v: 2;
  savedAt: number;
  /** Portable Text payload (member editor surfaces). */
  pt?: PortableText;
  /** TipTap JSON payload (lesson editor; converted to Portable Text
   *  at save). Same envelope, TTL and account binding either way —
   *  one draft system. */
  json?: string;
  /** Plain-text payload (composer title). Same envelope/TTL/account
   *  binding — the title rides with the body draft, one system. */
  text?: string;
}

/** Parse + validate an envelope; null when malformed/expired. */
function parseEnvelope(raw: string | null, now: number): DraftEnvelope | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<DraftEnvelope>;
    if (parsed?.v !== 2 || typeof parsed.savedAt !== "number"
      || now - parsed.savedAt > DRAFT_TTL_MS || parsed.savedAt > now + 3600_000
      || !(Array.isArray(parsed.pt) && parsed.pt.length)
        && !(typeof parsed.json === "string" && parsed.json.length > 30)
        && !(typeof parsed.text === "string" && parsed.text.length > 0)) {
      return null;
    }
    return parsed as DraftEnvelope;
  } catch { return null; }
}

export interface DraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  key(index: number): string | null;
  readonly length: number;
}

export function saveDraft(
  storage: DraftStorage, key: string, pt: PortableText, now = Date.now(),
): void {
  try {
    if (!pt.length) { storage.removeItem(key); return; }
    const envelope: DraftEnvelope = { v: 2, savedAt: now, pt };
    storage.setItem(key, JSON.stringify(envelope));
  } catch { /* storage blocked/full: editing still works */ }
}

/** Load a draft; expired or malformed drafts are deleted, never restored. */
export function loadDraft(
  storage: DraftStorage, key: string, now = Date.now(),
): PortableText | null {
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const envelope = parseEnvelope(raw, now);
    if (!envelope?.pt?.length) { storage.removeItem(key); return null; }
    return envelope.pt;
  } catch {
    try { storage.removeItem(key); } catch { /* ignore */ }
    return null;
  }
}

/** Lesson-editor payload in the same envelope (see DraftEnvelope). */
export function saveJsonDraft(
  storage: DraftStorage, key: string, json: string, now = Date.now(),
): void {
  try {
    const envelope: DraftEnvelope = { v: 2, savedAt: now, json };
    storage.setItem(key, JSON.stringify(envelope));
  } catch { /* storage blocked/full: editing still works */ }
}

export function loadJsonDraft(
  storage: DraftStorage, key: string, now = Date.now(),
): string | null {
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const envelope = parseEnvelope(raw, now);
    if (!envelope?.json) { storage.removeItem(key); return null; }
    return envelope.json;
  } catch {
    try { storage.removeItem(key); } catch { /* ignore */ }
    return null;
  }
}

export function saveTextDraft(
  storage: DraftStorage, key: string, text: string, now = Date.now(),
): void {
  try {
    if (!text) { storage.removeItem(key); return; }
    const envelope: DraftEnvelope = { v: 2, savedAt: now, text };
    storage.setItem(key, JSON.stringify(envelope));
  } catch { /* storage blocked/full: editing still works */ }
}

export function loadTextDraft(
  storage: DraftStorage, key: string, now = Date.now(),
): string | null {
  try {
    const raw = storage.getItem(key);
    if (!raw) return null;
    const envelope = parseEnvelope(raw, now);
    if (!envelope?.text) { storage.removeItem(key); return null; }
    return envelope.text;
  } catch {
    try { storage.removeItem(key); } catch { /* ignore */ }
    return null;
  }
}

export function clearDraft(storage: DraftStorage, key: string): void {
  try { storage.removeItem(key); } catch { /* ignore */ }
}

/**
 * Prune expired v2 drafts and every legacy pre-account draft
 * (`wys-draft:path:field:idx` — those could belong to another account,
 * so they are deleted, never migrated/restored).
 */
export function pruneDrafts(storage: DraftStorage, now = Date.now()): number {
  let removed = 0;
  try {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (k) keys.push(k);
    }
    for (const k of keys) {
      if (LEGACY_PREFIXES.some((prefix) => k.startsWith(prefix))
        // Pre-D5 lesson drafts were keyed to the shared accountId
        // "admin" — unbound, could be another staff account's draft.
        // Deleted, never restored (same rule as legacy drafts).
        || k.startsWith(`${PREFIX}admin:lesson:`)) {
        storage.removeItem(k); removed++;
      } else if (k.startsWith(PREFIX)) {
        // Validate the envelope directly: loadDraft would delete a
        // valid json-payload (lesson) draft for lacking pt.
        const before = storage.getItem(k);
        if (before !== null && parseEnvelope(before, now) === null) {
          storage.removeItem(k); removed++;
        }
      }
    }
  } catch { /* ignore */ }
  return removed;
}

/**
 * Derive the surface/content identity for a [data-wys] element when the
 * page did not declare data-surface / data-content-id explicitly:
 * surface from the pathname tail, content id from a surrounding
 * form/dialog data attribute or the pathname's last segment.
 */
export function draftIdentityFor(
  el: HTMLElement,
  accountId: string,
  pathname: string,
): DraftIdentity {
  const form = el.closest("form, dialog") as HTMLElement | null;
  const segments = pathname.split("/").filter(Boolean);
  return {
    accountId,
    surface: el.dataset.surface
      || form?.dataset.surface
      || segments[segments.length - 1]
      || "editor",
    contentId: el.dataset.contentId
      || form?.dataset.contentId
      || form?.dataset.postId
      || "new",
    field: el.dataset.name || "body",
  };
}
