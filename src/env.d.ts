/// <reference types="astro/client" />

declare module "virtual:emdash/env" {
	export const env: Record<string, unknown>;
}

/**
 * Member-auth viewer (contract §3): one resolver answers "who is this
 * person" across the Better Auth member door and the EmDash staff door.
 * B1 only declares the type; B2 fills `locals.viewer` in middleware.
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
	/** Existing role semantics: >=50 admin, >=20 staff, 10 member, 0 anon. */
	effectiveRole: number;
}

declare namespace App {
	interface Locals {
		viewer?: MemberViewer;
	}
}
