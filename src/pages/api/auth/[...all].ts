/**
 * Better Auth catch-all (member door) — B1 dark spike.
 *
 * Contract §6: /api/auth/* is Better Auth's default base path and does
 * not collide with existing site routes (EmDash auth lives under
 * /_emdash/api/auth/*). DARK: answers 404 unless the Worker env sets
 * MEMBER_AUTH_ENABLED=1. No public surface links here until B3 cutover.
 *
 * The auth instance is constructed per request from the Workers env
 * (D1 binding + secrets); see src/lib/member-auth.ts.
 */
import type { APIRoute } from "astro";
import { handleMemberAuthRequest, resolveMemberAuthEnv } from "../../../lib/member-auth";

export const prerender = false;

export const ALL: APIRoute = async ({ request, locals }) => {
	const env = await resolveMemberAuthEnv();
	return handleMemberAuthRequest(request, env, locals);
};
