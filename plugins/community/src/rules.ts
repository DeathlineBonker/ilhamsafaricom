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
