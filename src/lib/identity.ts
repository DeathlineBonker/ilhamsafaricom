// Site identity door (Better Auth contract §3; Tahap 3 §3.1):
// re-exports the plugin identity link/resolver (one owner,
// plugins/community/src/identity.ts) and adds resolveViewer, which
// reads whichever sessions the request carries — Better Auth member
// session (only when MEMBER_AUTH_ENABLED) and/or the EmDash staff
// session in locals.user — and returns the one viewer object.
//
// Tahap 3 closes the dead end where ensureBetterAuthPerson had no
// production caller: with the flag on and a Better Auth session,
// resolveViewer ensures the person (verified-email link to an
// existing member, else a fresh person; membership itself is
// auto-created at sign-in/surface arrival for a public, open
// community — no JOIN GROUP confirm) BEFORE resolvePerson, so a
// member-door sign-in never resolves to the namespaced
// `better-auth:<id>` placeholder. This is the one provisioning
// caller; no page/route provisions on its own (guard test).
//
// One deliberate exception: when an EmDash session is ALSO present,
// provisioning is skipped. The EmDash session already identifies the
// person (resolvePerson precedence), and pre-creating a fresh person
// for the Better Auth id would poison the both-sessions link
// ceremony in Manage — the two links would point at two different
// people and the ceremony could only refuse as a manual merge.
// Staff sign in on both doors, then press "Link my team access".
//
// While the flag is off the Better Auth lookup is skipped entirely
// and the viewer is the legacy EmDash identity (person_id = EmDash
// id) — zero cost, zero behavior change. Resolution fails OPEN to
// that legacy path: a Better Auth or link-table failure must never
// break the existing signed-in experience.
export * from "../../plugins/community/src/identity";
import {
	ensureBetterAuthPerson,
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
import { canRoleNumber } from "../../plugins/community/src/capability";

interface ViewerLocals {
	user?: EmDashIdentity | null;
	[key: string]: unknown;
}

export interface SessionIdentities {
	/** MEMBER_AUTH_ENABLED === "1" on this request's env. */
	flagOn: boolean;
	emdashUser: EmDashIdentity | null;
	baUser: BetterAuthIdentity | null;
}

/** Read both door sessions for this request. The Better Auth lookup
 *  runs only while the flag is on; any failure reads as "no member
 *  session" so the legacy EmDash path is untouched. Shared by
 *  resolveViewer and the Manage identity route (link ceremony needs
 *  the raw door identities, never client-supplied ids). */
export async function resolveSessionIdentities(
	request: Request,
	locals: ViewerLocals | null | undefined,
): Promise<SessionIdentities> {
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
		baUser = null; // fail open to the legacy EmDash session
	}
	return { flagOn, emdashUser, baUser };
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
		staff: canRoleNumber(role, "gate.view") && !user.disabled
			? { emdashUserId: user.id, role }
			: null,
		effectiveRole: role,
	};
}

export async function resolveViewer(
	request: Request,
	locals: ViewerLocals | null | undefined,
): Promise<ResolvedPerson | null> {
	const { flagOn, emdashUser, baUser } =
		await resolveSessionIdentities(request, locals);
	if (!flagOn) return emdashUser ? legacyViewer(emdashUser) : null;
	if (!emdashUser && !baUser) return null;
	let knownPersonId: string | null = null;
	if (baUser && !emdashUser) {
		// Tahap 3 §3.1: the one provisioning caller. Already-linked
		// users cost one link lookup inside ensure; no write happens
		// in steady state. A provisioning failure must not break
		// sign-in: resolvePerson still answers (placeholder person,
		// no membership) and the next request retries the ensure.
		try {
			knownPersonId = (await ensureBetterAuthPerson(baUser)).personId;
		} catch {
			/* fail open to resolvePerson below */
		}
	}
	try {
		return (await resolvePerson({ emdashUser, baUser, knownPersonId }))
			?? (emdashUser ? legacyViewer(emdashUser) : null);
	} catch {
		return emdashUser ? legacyViewer(emdashUser) : null;
	}
}

/** 5a: the ONE community-surface user shape. Every community page,
 * layout and community API route derives its `user` here — never
 * `locals.user` alone (that renders a Better Auth member-door
 * sign-in as a visitor) and never a hand-rolled synthetic object
 * per page (that drifts). The resolved viewer wins: personId is
 * the canonical community identity and effectiveRole already
 * carries staff rights through the identity link. The EmDash
 * session is only the fallback while no viewer resolved. */
export interface ViewerUser {
	id: string;
	email: string;
	name: string;
	role: number;
	avatarUrl: string | null;
}

export function viewerUser(
	locals: { user?: EmDashIdentity | null; viewer?: ResolvedPerson | null } | null | undefined,
): ViewerUser | null {
	const viewer = locals?.viewer;
	if (viewer?.personId) {
		return {
			id: viewer.personId,
			email: viewer.email ?? locals?.user?.email ?? "",
			name: viewer.name ?? locals?.user?.name ?? "",
			role: viewer.effectiveRole ?? 0,
			avatarUrl: viewer.avatarUrl ?? locals?.user?.avatarUrl ?? null,
		};
	}
	const user = locals?.user;
	if (!user?.id) return null;
	return {
		id: user.id,
		email: user.email ?? "",
		name: user.name ?? "",
		role: Number(user.role ?? 0) || 0,
		avatarUrl: user.avatarUrl ?? null,
	};
}

/** Stage 2: the ONE membership snapshot every community surface
 *  consumes. Composes the store doors (gate -> sync/claim -> join)
 *  exactly once here; pages/layout/API never re-derive status or
 *  re-run the sequence. A placeholder person (provisioning failed
 *  this request) reads as signed-in non-member and writes nothing;
 *  the next request retries provisioning. */
export interface MemberSnapshot {
	user: ViewerUser | null;
	status: string | null;
	isActiveMember: boolean;
	isOwner: boolean;
	provisioned: boolean;
}

export async function memberSnapshot(
	locals: { user?: EmDashIdentity | null; viewer?: ResolvedPerson | null; referralCode?: string } | null | undefined,
	community: { id: string; owner_user_id?: string | null },
	opts: { readOnly?: boolean } = {},
): Promise<MemberSnapshot> {
	// Kontrak B request memo: page + layout + doors sharing one
	// locals object compose the snapshot once per request.
	const { requestMemo } = await import(
		"../../plugins/community/src/shared-cache");
	const userId = viewerUser(locals)?.id ?? "anon";
	return requestMemo(locals as object | null,
		`snapshot:${community.id}:${userId}:${opts.readOnly ? "ro" : "rw"}`,
		() => loadMemberSnapshot(locals, community, opts));
}

async function loadMemberSnapshot(
	locals: { user?: EmDashIdentity | null; viewer?: ResolvedPerson | null; referralCode?: string } | null | undefined,
	community: { id: string; owner_user_id?: string | null },
	opts: { readOnly?: boolean } = {},
): Promise<MemberSnapshot> {
	const user = viewerUser(locals);
	const { isActiveMember, isPlaceholderPersonId } =
		await import("../../plugins/community/src/identity");
	if (!user)
		return { user: null, status: null, isActiveMember: false, isOwner: false, provisioned: true };
	const provisioned = !isPlaceholderPersonId(user.id);
	if (!provisioned)
		return { user, status: null, isActiveMember: false, isOwner: false, provisioned };
	const store = await import("../../plugins/community/src/store");
	const gate = await store.membershipGate(community.id, user.id);
	let status: string | null;
	if (opts.readOnly) {
		status = gate.status;
	} else {
		await Promise.all([
			store.syncMemberProfile(community.id, user, gate),
			store.claimOwnerIfUnset(community.id, user, gate),
		]);
		status = await store.joinCommunity(community.id, user, {}, gate);
		// Stage 5: this snapshot IS an auto-join door — a signed-in
		// friend landing on any community surface becomes a member
		// here without passing /join. Attribute from the 30-day
		// referral cookie (middleware -> locals) when, and only
		// when, this request created the membership; otherwise the
		// expired 30-minute intent would lose the referral forever
		// ("already a member" at every later door). Pending only:
		// reward waits for their first paid order. Best-effort.
		if (locals?.referralCode && gate.status === null && status === "active") {
			const { recordReferralOnAutoJoin } = await import(
				"../../plugins/community/src/referral");
			await recordReferralOnAutoJoin({
				code: locals.referralCode, userId: user.id,
				preStatus: gate.status, postStatus: status,
			}).catch(() => false);
		}
	}
	return {
		user,
		status,
		isActiveMember: isActiveMember(status, user.role),
		isOwner: !!community.owner_user_id && community.owner_user_id === user.id,
		provisioned,
	};
}

/** Kontrak B: the viewer bundle for this request, computed once
 *  (request memo) and shared by page + shell. Null for anon /
 *  placeholder persons (no domain row to bundle). */
export async function viewerBundleFor(
	locals: { user?: EmDashIdentity | null; viewer?: ResolvedPerson | null } | null | undefined,
) {
	const user = viewerUser(locals);
	if (!user || user.id.startsWith("better-auth:")) return null;
	const { requestMemo } = await import(
		"../../plugins/community/src/shared-cache");
	return requestMemo(locals as object | null, `bundle:${user.id}`, async () => {
		const store = await import("../../plugins/community/src/store");
		return store.viewerBundle(user.id).catch(() => null);
	});
}
