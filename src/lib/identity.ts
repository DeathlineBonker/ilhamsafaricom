// Site identity door: community = Better Auth only (Henry,
// 2026-12-19). An EmDash CMS session alone is NOT a community
// sign-in and never becomes one. Role comes from the membership.
export * from "../../plugins/community/src/identity";
import {
	resolveBetterAuthPerson,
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

interface ViewerLocals {
	user?: EmDashIdentity | null;
	[key: string]: unknown;
}

export async function resolveViewer(
	request: Request,
	locals: ViewerLocals | null | undefined,
): Promise<ResolvedPerson | null> {
	try {
		const env = await resolveMemberAuthEnv();
		if (!memberAuthEnabled(env)) return null;
		const auth = createMemberAuth(env!, {
			waitUntil: waitUntilFromLocals(locals),
		});
		const session = await auth.api?.getSession?.({
			headers: request.headers,
		});
		const baUser = session?.user?.id
			? (session.user as BetterAuthIdentity) : null;
		if (!baUser) return null;
		return await resolveBetterAuthPerson(baUser);
	} catch {
		return null;
	}
}

/** The ONE community-surface user shape. */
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
	if (!viewer?.personId) return null;
	return {
		id: viewer.personId,
		email: viewer.email ?? "",
		name: viewer.name ?? "",
		role: viewer.effectiveRole ?? 0,
		avatarUrl: viewer.avatarUrl ?? null,
	};
}

/** The ONE membership snapshot every community surface consumes.
 *  Composes the store doors (gate -> sync/claim -> join) once. */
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
	const { isActiveMember } =
		await import("../../plugins/community/src/identity");
	if (!user)
		return { user: null, status: null, isActiveMember: false, isOwner: false, provisioned: true };
	const provisioned = true;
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
	if (!user) return null;
	const { requestMemo } = await import(
		"../../plugins/community/src/shared-cache");
	return requestMemo(locals as object | null, `bundle:${user.id}`, async () => {
		const store = await import("../../plugins/community/src/store");
		return store.viewerBundle(user.id).catch(() => null);
	});
}
