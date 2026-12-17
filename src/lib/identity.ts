// Site identity door (Better Auth contract §3): re-exports the plugin
// identity link/resolver (one owner, plugins/community/src/identity.ts)
// and adds resolveViewer, which reads whichever sessions the request
// carries — Better Auth member session (only when MEMBER_AUTH_ENABLED)
// and/or the EmDash staff session in locals.user — and returns the one
// viewer object.
//
// B2 is parallel mode: middleware fills locals.viewer beside the legacy
// locals.user and no page depends on it yet. While the flag is off the
// Better Auth lookup is skipped entirely and the viewer is the legacy
// EmDash identity (person_id = EmDash id) — zero cost, zero behavior
// change. Resolution fails OPEN to that legacy path: a Better Auth or
// link-table failure must never break the existing signed-in
// experience.
export * from "../../plugins/community/src/identity";
import {
	resolvePerson,
	type BetterAuthIdentity,
	type EmDashIdentity,
	type ResolvedPerson,
} from "../../plugins/community/src/identity";
import {
	createMemberAuth,
	memberAuthEnabled,
	resolveMemberAuthEnv,
	waitUntilFromLocals,
} from "./member-auth";
import { isStaffRole } from "../../plugins/community/src/constants";

interface ViewerLocals {
	user?: EmDashIdentity | null;
	[key: string]: unknown;
}

/** Legacy viewer straight from the EmDash session: person_id = EmDash
 *  id, exactly the pre-B2 identity. */
function legacyViewer(user: EmDashIdentity): ResolvedPerson {
	const role = Number(user.role ?? 0) || 0;
	return {
		personId: user.id,
		email: user.email ?? "",
		name: user.name ?? "",
		avatarUrl: null,
		member: null,
		staff: isStaffRole(role) && !user.disabled
			? { emdashUserId: user.id, role }
			: null,
		effectiveRole: role,
	};
}

export async function resolveViewer(
	request: Request,
	locals: ViewerLocals | null | undefined,
): Promise<ResolvedPerson | null> {
	const emdashUser = locals?.user?.id ? locals.user : null;
	let baUser: BetterAuthIdentity | null = null;
	let flagOn = false;
	try {
		const env = await resolveMemberAuthEnv();
		flagOn = memberAuthEnabled(env);
		if (flagOn) {
			const auth = createMemberAuth(env!, {
				waitUntil: waitUntilFromLocals(locals),
			});
			const session = await auth.api?.getSession?.({
				headers: request.headers,
			});
			if (session?.user?.id) baUser = session.user as BetterAuthIdentity;
		}
	} catch {
		baUser = null; // fail open to the legacy EmDash session below
	}
	if (!flagOn) return emdashUser ? legacyViewer(emdashUser) : null;
	if (!emdashUser && !baUser) return null;
	try {
		return (await resolvePerson({ emdashUser, baUser }))
			?? (emdashUser ? legacyViewer(emdashUser) : null);
	} catch {
		return emdashUser ? legacyViewer(emdashUser) : null;
	}
}
