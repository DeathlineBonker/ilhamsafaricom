// Pure types and validation for the Community plugin. No I/O, no bindings.
// Testable with `bun test plugins/community/tests`.
import { z } from "astro/zod";

export interface Community {
  id: string;
  slug: string;
  name: string;
  description: string;
  visibility: string;
}

export interface MemberRow {
  user_id: string;
  email: string;
  display_name: string;
  status: string;
  joined_at: string;
}

export interface CommunitySummary {
  community: Community;
  member_count: number;
  members: MemberRow[];
}

export const summaryInputSchema = z.object({}).passthrough();

export const updateInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().trim().max(500),
});

export type CommunityUpdate = z.infer<typeof updateInputSchema>;

// The slug is locked at setup; only name and description may change.
export function validateCommunityUpdate(input: unknown): CommunityUpdate {
  return updateInputSchema.parse(input);
}

// ---------- Feed (Slice 2) ----------

export type ContentStatus = "pending" | "published" | "hidden";

export interface Category {
  id: string;
  slug: string;
  label: string;
  sort_order: number;
}

export interface PostRow {
  id: string;
  author_id: string;
  author_name: string;
  category_slug: string | null;
  category_label: string | null;
  title: string;
  body: string;
  status: ContentStatus;
  pinned: number;
  like_count: number;
  comment_count: number;
  created_at: string;
}

export interface CommentRow {
  id: string;
  parent_id: string | null;
  author_id: string;
  author_name: string;
  body: string;
  status: ContentStatus;
  like_count: number;
  created_at: string;
}

export const createPostSchema = z.object({
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().max(10000).default(""),
  category_slug: z.string().trim().max(60).optional(),
});

export const createCommentSchema = z.object({
  post_id: z.string().min(1).max(80),
  parent_id: z.string().max(80).optional(),
  body: z.string().trim().min(1).max(5000),
});

export const toggleLikeSchema = z.object({
  target_type: z.enum(["post", "comment"]),
  target_id: z.string().min(1).max(80),
});

export const moderationInputSchema = z.object({
  action: z.enum(["approve", "hide", "pin", "unpin", "trust"]),
  target_type: z.enum(["post", "comment", "member"]),
  target_id: z.string().min(1).max(80),
});

export const categoryInputSchema = z.object({
  action: z.enum(["create", "delete"]),
  label: z.string().trim().min(1).max(60).optional(),
  id: z.string().max(80).optional(),
});

// First-time moderation: untrusted members wait in the queue, trusted and
// staff publish immediately. One rule, one place.
export function initialStatus(trusted: boolean, role: number): ContentStatus {
  return trusted || role >= 20 ? "published" : "pending";
}

export function slugifyCategory(label: string): string {
  return label
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}
