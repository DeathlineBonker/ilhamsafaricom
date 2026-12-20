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
  // COMMUNITY_PATH/...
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
    // Lock is the one inline-SVG icon pattern (CourseBanner), never
    // an emoji glyph; the chip text stays the honest title.
    const lock = ["svg", {
      width: "12", height: "12", viewBox: "0 0 24 24", fill: "none",
      stroke: "currentColor", "stroke-width": "2", "aria-hidden": "true",
      style: "vertical-align:-1px",
    }, ["rect", { x: "4", y: "11", width: "16", height: "10", rx: "2" }],
    ["path", { d: "M8 11V7a4 4 0 0 1 8 0v4" }]];
    return ["a", mergeAttributes(HTMLAttributes, {
      href: validMentionAttrs(a) ? a.href : "#",
      class: "mention-chip",
      "data-mention": a.kind,
      "data-mention-id": a.id,
      "data-mention-title": a.title,
    }), ...(a.locked ? [lock, " "] : []), a.title];
  },
  renderText({ node }) {
    return (node.attrs as MentionAttrs).title ?? "";
  },
});
