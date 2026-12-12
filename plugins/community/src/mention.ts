// Gate Stage 5: resource mention node shared by LessonEditor (client) and
// lesson page renderer (server). Inline atom chip linking canonical URL.
// Attrs are title/href only — never body text, so a gated target leaks
// nothing beyond its title (already visible in classroom grid/sidebar).
import { Node, mergeAttributes } from "@tiptap/core";
import { COMMUNITY_PATH } from "./constants";

export type MentionKind = "course" | "module" | "lesson" | "post" | "event" | "quest";
export interface MentionAttrs {
  kind: MentionKind; id: string; title: string; href: string; locked?: boolean;
}
export const MENTION_KINDS: MentionKind[] = ["course", "module", "lesson", "post", "event", "quest"];

/** Pure: recognize a pasted internal community URL -> mention target. */
export function parseInternalUrl(raw: string): { kind: MentionKind; id: string; courseId?: string } | null {
  let url: URL;
  try { url = new URL(raw.trim(), "https://placeholder.invalid"); } catch { return null; }
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  // /community/sdq/...
  if (parts[0] !== "community" || !parts[1]) return null;
  const rest = parts.slice(2);
  if (rest[0] === "classroom" && rest[1]) {
    const lesson = url.searchParams.get("lesson");
    const mod = url.searchParams.get("module");
    if (lesson) return { kind: "lesson", id: lesson, courseId: rest[1] };
    if (mod) return { kind: "module", id: mod, courseId: rest[1] };
    return { kind: "course", id: rest[1] };
  }
  if (rest[0] === "feed" && rest[1]) return { kind: "post", id: rest[1] };
  if (rest[0] === "calendar" && rest[1]) return { kind: "event", id: rest[1] };
  if (rest[0] === "quests" && rest[1]) return { kind: "quest", id: rest[1] };
  return null;
}

/** Pure: only canonical internal hrefs may ride in a mention node. */
export function validMentionAttrs(a: Partial<MentionAttrs>): a is MentionAttrs {
  return !!a && MENTION_KINDS.includes(a.kind as MentionKind)
    && typeof a.id === "string" && a.id.length > 0 && a.id.length <= 80
    && typeof a.title === "string" && a.title.length > 0 && a.title.length <= 200
    && typeof a.href === "string" && a.href.startsWith(`${COMMUNITY_PATH}/`)
    && !a.href.startsWith("//");
}

/** Pure: collect mention nodes from a Tiptap doc (for lock annotation). */
export function collectMentions(doc: unknown): MentionAttrs[] {
  const out: MentionAttrs[] = [];
  const walk = (n: any) => {
    if (!n || typeof n !== "object") return;
    if (n.type === "resourceMention" && validMentionAttrs(n.attrs ?? {})) out.push(n.attrs);
    for (const c of n.content ?? []) walk(c);
  };
  walk(doc);
  return out;
}

/** Pure: set locked flag on mention nodes by kind:id key. Returns new doc. */
export function annotateMentionLocks<T>(doc: T, locked: Set<string>): T {
  const clone = JSON.parse(JSON.stringify(doc ?? {}));
  const walk = (n: any) => {
    if (!n || typeof n !== "object") return;
    if (n.type === "resourceMention" && n.attrs)
      n.attrs.locked = locked.has(`${n.attrs.kind}:${n.attrs.id}`);
    for (const c of n.content ?? []) walk(c);
  };
  walk(clone);
  return clone;
}

export const ResourceMention = Node.create({
  name: "resourceMention",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return {
      kind: { default: "course" },
      id: { default: "" },
      title: { default: "" },
      href: { default: "" },
      locked: { default: false, rendered: false },
    };
  },
  parseHTML() {
    return [{
      tag: "a[data-mention]",
      getAttrs: (el) => {
        const e = el as HTMLElement;
        return {
          kind: e.getAttribute("data-mention") ?? "course",
          id: e.getAttribute("data-mention-id") ?? "",
          title: e.getAttribute("data-mention-title") ?? e.textContent ?? "",
          href: e.getAttribute("href") ?? "",
        };
      },
    }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const a = node.attrs as MentionAttrs;
    const label = `${a.locked ? "🔒 " : ""}${a.title}`;
    return ["a", mergeAttributes(HTMLAttributes, {
      href: validMentionAttrs(a) ? a.href : "#",
      class: "mention-chip",
      "data-mention": a.kind,
      "data-mention-id": a.id,
      "data-mention-title": a.title,
    }), label];
  },
  renderText({ node }) {
    return (node.attrs as MentionAttrs).title ?? "";
  },
});
