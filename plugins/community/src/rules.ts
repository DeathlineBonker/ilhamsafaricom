// Pure types, validation schemas, and helpers for the Community plugin.
// No I/O, no Cloudflare bindings. Testable with `bun test plugins/community/tests`.
import { z } from "astro/zod";
import {
  OVERRIDE_TARGET_COURSE,
  OVERRIDE_TARGET_EVENT,
  OVERRIDE_TARGET_TAB,
  VISIBILITY_PRIVATE,
  VISIBILITY_PUBLIC,
} from "./constants";

// ---------- Records (mirror the community_* tables) ----------

export interface CommunitySettings {
  visibility: typeof VISIBILITY_PUBLIC | typeof VISIBILITY_PRIVATE;
  communityName: string;
  communityDescription: string;
}

export interface TierRecord {
  id: string;
  name: string;
  rank: number;
  description: string;
  priceLabel: string;
  isDefault: boolean;
  active: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface TabRecord {
  id: string;
  slug: string;
  label: string;
  sortOrder: number;
  minTierRank: number;
  enabled: boolean;
}

export interface MembershipRecord {
  userId: string;
  tierId: string;
  level: number;
  points: number;
  trusted: boolean;
  status: string;
  joinedAt: number;
  updatedAt: number;
}

export interface ProfileRecord {
  userId: string;
  displayName: string;
  bio: string;
  avatarUrl: string;
  timezone: string;
  updatedAt: number;
}

export interface MemberListItem {
  userId: string;
  email: string;
  name: string;
  role: number;
  tierId: string;
  tierName: string;
  tierRank: number;
  level: number;
  points: number;
  trusted: boolean;
  status: string;
  joinedAt: number;
}

export interface OverrideRecord {
  id: string;
  userId: string;
  targetType: string;
  targetId: string;
  grantedBy: string;
  createdAt: number;
}

export interface InviteRecord {
  id: string;
  code: string;
  tierId: string;
  email: string | null;
  maxUses: number | null;
  usedCount: number;
  active: boolean;
  expiresAt: number | null;
  createdBy: string;
  sentAt: number | null;
  createdAt: number;
}

// ---------- Pure helpers ----------

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

const INVITE_CODE_PATTERN = /^[A-Za-z0-9_-]{6,64}$/;

export function isValidInviteCode(code: unknown): code is string {
  return typeof code === "string" && INVITE_CODE_PATTERN.test(code);
}

/** URL-safe random invite code (24 chars from a UUID's hex, grouped plainly). */
export function generateInviteCode(): string {
  return crypto.randomUUID().replace(/-/g, "").slice(0, 24);
}

// ---------- Admin route input schemas ----------

export const summaryInputSchema = z.object({}).optional().default({});

export const settingsUpdateInputSchema = z.object({
  visibility: z.enum([VISIBILITY_PUBLIC, VISIBILITY_PRIVATE]).optional(),
  communityName: z.string().trim().min(1).max(120).optional(),
  communityDescription: z.string().max(2000).optional(),
});

export const tierUpsertInputSchema = z.object({
  id: z.string().trim().min(1).max(80).optional(),
  name: z.string().trim().min(1).max(80),
  rank: z.number().int().min(0).max(1000),
  description: z.string().max(1000).optional().default(""),
  priceLabel: z.string().max(80).optional().default(""),
  isDefault: z.boolean().optional().default(false),
  active: z.boolean().optional().default(true),
});

export const tabUpdateInputSchema = z.object({
  id: z.string().trim().min(1).max(80),
  label: z.string().trim().min(1).max(80).optional(),
  sortOrder: z.number().int().min(0).max(1000).optional(),
  minTierRank: z.number().int().min(0).max(1000).optional(),
  enabled: z.boolean().optional(),
});

export const membersListInputSchema = z.object({}).optional().default({});

export const memberSetTierInputSchema = z.object({
  userId: z.string().trim().min(1).max(200),
  tierId: z.string().trim().min(1).max(80),
});

export const overrideGrantInputSchema = z.object({
  userId: z.string().trim().min(1).max(200),
  targetType: z.enum([OVERRIDE_TARGET_TAB, OVERRIDE_TARGET_COURSE, OVERRIDE_TARGET_EVENT]),
  targetId: z.string().trim().min(1).max(200),
});

export const overrideRevokeInputSchema = z.object({
  id: z.string().trim().min(1).max(200),
});

export const inviteCreateInputSchema = z.object({
  tierId: z.string().trim().min(1).max(80),
  maxUses: z.number().int().min(1).max(100000).nullable().optional().default(null),
  expiresInDays: z.number().int().min(1).max(3650).nullable().optional().default(null),
});

export const inviteRevokeInputSchema = z.object({
  id: z.string().trim().min(1).max(200),
});

export const emailInviteInputSchema = z.object({
  email: z.email().max(320),
  tierId: z.string().trim().min(1).max(80),
});
