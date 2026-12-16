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
  pt: PortableText;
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
    const parsed = JSON.parse(raw) as Partial<DraftEnvelope>;
    if (parsed?.v !== 2 || typeof parsed.savedAt !== "number"
      || !Array.isArray(parsed.pt) || !parsed.pt.length
      || now - parsed.savedAt > DRAFT_TTL_MS || parsed.savedAt > now + 3600_000) {
      storage.removeItem(key);
      return null;
    }
    return parsed.pt;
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
      if (k.startsWith(LEGACY_PREFIX)) {
        storage.removeItem(k); removed++;
      } else if (k.startsWith(PREFIX)) {
        // loadDraft deletes expired/malformed entries as a side effect.
        const before = storage.getItem(k);
        if (before !== null && loadDraft(storage, k, now) === null) removed++;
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
