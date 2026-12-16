// ED-35/41: explicit editor profiles — the one source that ties the
// client editor (extensions, slash commands, character limit) to the
// server Portable Text allowlist (portable.ts PORTABLE_LIMITS +
// validatePortableText). Rule: what the server allows = what the editor
// can create = what render shows. No boolean `richProfile` anywhere.
//
// Hosts: member/admin run in the vanilla TipTap core (wysiwyg.ts);
// lesson runs in the React LessonEditor (table/task/text-align live
// there, so they never enter the member bundle — ED-34). The vanilla
// core also accepts data-profile="lesson" for admin surfaces that need
// lesson limits, but table/task nodes downgrade there with a warning
// (downgradeWarnings) instead of vanishing silently.
import {
  PORTABLE_LIMITS,
  type PortableLimits,
  type PortableProfile,
  type PortableText,
} from "./portable";

export type EditorProfileName = PortableProfile;

export interface EditorProfile {
  name: EditorProfileName;
  host: "wysiwyg" | "lesson-react";
  /** TipTap extension names this profile loads. */
  extensions: string[];
  /** Block _types the PT allowlist accepts for this profile. */
  blocks: string[];
  styles: string[];
  listItems: string[];
  /** Decorator marks (+ "link") the PT allowlist accepts. */
  marks: string[];
  /** Slash-menu command ids this profile offers (menu owned by R2). */
  slashCommands: string[];
  limits: PortableLimits;
  /** Character limit shown in the editor (ED-38) = PT maxChars. */
  maxChars: number;
}

const MEMBER: EditorProfile = {
  name: "member",
  host: "wysiwyg",
  extensions: [
    "starterKit(heading:false,codeBlock:false,horizontalRule:false)",
    "image", "youtube", "placeholder", "characterCount",
    "mention", "resourceMention",
  ],
  blocks: ["block", "image", "youtube"],
  styles: ["normal", "blockquote"],
  listItems: ["bullet", "number"],
  // D4: inline code is allowed for members (PT already allowed it;
  // the editor used to disable it — that mismatch is closed here).
  marks: ["strong", "em", "code", "link"],
  slashCommands: [
    "image", "youtube", "link", "mention",
    "bold", "italic", "code", "bullet", "numbered", "quote",
  ],
  limits: PORTABLE_LIMITS.member,
  maxChars: PORTABLE_LIMITS.member.maxChars,
};

const ADMIN: EditorProfile = {
  name: "admin",
  host: "wysiwyg",
  extensions: [
    "starterKit(heading:[2,3])", "highlight",
    "image", "youtube", "placeholder", "characterCount",
    "mention", "resourceMention",
  ],
  blocks: ["block", "image", "youtube", "code", "divider"],
  styles: ["normal", "h2", "h3", "blockquote"],
  listItems: ["bullet", "number"],
  marks: ["strong", "em", "code", "underline", "strike-through", "highlight", "link"],
  slashCommands: [
    ...MEMBER.slashCommands,
    "heading", "heading3", "codeBlock", "divider",
  ],
  limits: PORTABLE_LIMITS.admin,
  maxChars: PORTABLE_LIMITS.admin.maxChars,
};

const LESSON: EditorProfile = {
  name: "lesson",
  host: "lesson-react",
  extensions: [
    "starterKit(heading:[2,3])", "highlight", "table", "taskList",
    "textAlign", "typography",
    "image", "youtube", "placeholder", "characterCount", "fileHandler",
    "resourceMention",
  ],
  blocks: ["block", "image", "youtube", "code", "divider", "table"],
  styles: ["normal", "h2", "h3", "blockquote"],
  listItems: ["bullet", "number", "task"],
  marks: [...ADMIN.marks],
  slashCommands: [
    ...ADMIN.slashCommands, "table", "task", "highlight",
  ],
  limits: PORTABLE_LIMITS.lesson,
  maxChars: PORTABLE_LIMITS.lesson.maxChars,
};

export const EDITOR_PROFILES: Record<EditorProfileName, EditorProfile> = {
  member: MEMBER,
  admin: ADMIN,
  lesson: LESSON,
};

export function editorProfile(raw: string | undefined | null): EditorProfile {
  return raw === "admin" || raw === "lesson" ? EDITOR_PROFILES[raw] : MEMBER;
}

/** StarterKit switches per profile, derived from the profile table. */
export function starterKitSwitches(profile: EditorProfile): {
  heading: false | { levels: [2, 3] };
  code: Record<string, never>;
  codeBlock: false | Record<string, never>;
  horizontalRule: false | Record<string, never>;
  underline: false | Record<string, never>;
  strike: false | Record<string, never>;
} {
  const rich = profile.name !== "member";
  return {
    heading: rich ? { levels: [2, 3] } : false,
    // Inline code for every profile (D4); the rest is admin+.
    code: {},
    codeBlock: rich ? {} : false,
    horizontalRule: rich ? {} : false,
    underline: rich ? {} : false,
    strike: rich ? {} : false,
  };
}

/** Per-surface submit caps (the server limit for that surface, which
 *  is often below the profile PT cap): the editor counter must promise
 *  only what submit accepts. Keys are data-surface values; "about"
 *  (review) and "quests" (submission) keep their draft-identity names.
 *  Sources: comment schema 5,000 / editComment 2,000 / review 1,000 /
 *  quest submission 5,000 / event+quest description schema 4,000 /
 *  course description schema 2,000 / post schema 10,000. */
export const SURFACE_MAX_CHARS: Record<string, number> = {
  composer: 10_000,
  post: 10_000,
  comment: 5_000,
  "comment-edit": 2_000,
  about: 1_000,
  quests: 5_000,
  event: 4_000,
  "course-description": 2_000,
  "event-description": 4_000,
  "quest-description": 4_000,
  "community-description": 2_000,
};

/** Effective editor limit: profile cap narrowed by the surface cap. */
export function surfaceMaxChars(
  profile: EditorProfile, surface?: string | null,
): number {
  const cap = surface ? SURFACE_MAX_CHARS[surface] : undefined;
  return cap ? Math.min(profile.maxChars, cap) : profile.maxChars;
}

export interface CharCountState {
  count: number;
  limit: number;
  remaining: number;
  /** Show the counter (within 10% of the limit or over). */
  near: boolean;
  over: boolean;
}

/** ED-38: counter state; visible only when approaching the limit. */
export function charCountState(
  count: number, profile: EditorProfile, surface?: string | null,
): CharCountState {
  const limit = surfaceMaxChars(profile, surface);
  return {
    count,
    limit,
    remaining: limit - count,
    near: count >= limit * 0.9,
    over: count > limit,
  };
}

/**
 * ED-35: opening richer content in a poorer profile must warn, not
 * silently downgrade. Returns human warnings (empty = lossless).
 * `host` matters: table/task are lossless in the lesson React editor
 * but downgrade in the vanilla core even at lesson profile.
 */
export function downgradeWarnings(
  pt: PortableText,
  profile: EditorProfile,
  host: "wysiwyg" | "lesson-react" = profile.host,
): string[] {
  const warnings = new Set<string>();
  const markAllowed = new Set(profile.marks);
  const checkInline = (children: { _type: string; marks?: string[] }[] | undefined) => {
    for (const c of children ?? []) {
      if (c._type !== "span") continue;
      for (const m of c.marks ?? [])
        if (!markAllowed.has(m)
          && ["strong", "em", "code", "underline", "strike-through", "highlight"].includes(m))
          warnings.add(`“${m}” formatting is not available in this editor and will be removed if you save.`);
    }
  };
  for (const b of pt ?? []) {
    if (b._type === "block") {
      if ((b.style === "h2" || b.style === "h3") && !profile.styles.includes(b.style))
        warnings.add("Headings are not available in this editor and will become plain paragraphs if you save.");
      if (b.listItem === "task" && (host !== "lesson-react" || !profile.listItems.includes("task")))
        warnings.add("Checklists are not available in this editor and will become bullet lists if you save.");
      checkInline(b.children);
    } else if (b._type === "code" && !profile.blocks.includes("code")) {
      warnings.add("Code blocks are not available in this editor and will become plain text if you save.");
    } else if (b._type === "divider" && !profile.blocks.includes("divider")) {
      warnings.add("Dividers are not available in this editor and will be removed if you save.");
    } else if (b._type === "table" && (host !== "lesson-react" || !profile.blocks.includes("table"))) {
      warnings.add("Tables are not available in this editor and will become plain text if you save.");
    }
  }
  return [...warnings];
}
