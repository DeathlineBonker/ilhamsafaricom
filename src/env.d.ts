/// <reference types="astro/client" />

declare module "virtual:emdash/env" {
	export const env: Record<string, unknown>;
}

/** Community viewer: Better Auth session + membership role. */
interface MemberViewer {
	personId: string;
	email: string;
	name: string;
	avatarUrl: string | null;
	/** Better Auth session present (member door). */
	member: { baUserId: string } | null;
	staff: { role: number } | null;
	/** Existing role semantics (constants predicates): admin / staff / member / anon. */
	effectiveRole: number;
}

declare namespace App {
	interface Locals {
		viewer?: MemberViewer;
		/** Stage 5: normalized sdq_ref referral code from the 30-day
		 * cookie, stashed by middleware for the auto-join doors. */
		referralCode?: string;
	}
}
