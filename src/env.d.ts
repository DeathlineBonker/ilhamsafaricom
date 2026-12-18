/// <reference types="astro/client" />

declare module "virtual:emdash/env" {
	export const env: Record<string, unknown>;
}

/**
 * Member-auth viewer (contract §3): one resolver answers "who is this
 * person" across the Better Auth member door and the EmDash staff door.
 * B2 fills `locals.viewer` in middleware beside the legacy
 * `locals.user` (parallel mode; shape = ResolvedPerson in
 * plugins/community/src/identity.ts, re-exported by src/lib/identity.ts).
 * `personId` is the canonical community identity — existing members keep
 * their EmDash user id as person_id, Better Auth / EmDash ids are aliases
 * resolved through community_identity_links.
 */
interface MemberViewer {
	personId: string;
	email: string;
	name: string;
	avatarUrl: string | null;
	/** Better Auth session present (member door). */
	member: { baUserId: string } | null;
	/** EmDash staff identity: live staff session or verified staff link. */
	staff: { emdashUserId: string; role: number } | null;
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
