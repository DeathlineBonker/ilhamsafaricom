// Pure validation helpers for the connected-apps API route
// (src/pages/api/connected-apps.ts). No EmDash imports: unit-testable in
// isolation, following plugins/mailketing/src/settings.ts.

import { isValidConnectionId, normalizeLabel, parseClientIds } from "./rules";

export type RenameInput = { id: string; label: string };
export type RevokeInput = { id: string; userId: string; clientId: string | null };
export type RevokeAllInput = { clientIds: Array<string | null> };

type Result<T> = { ok: true; value: T } | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parse the stored labels map (options table). Unknown shapes become empty. */
export function asLabels(value: unknown): Record<string, string> {
  if (!isRecord(value)) return {};
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") out[key] = entry;
  }
  return out;
}

/** Validate the PUT (rename) body: { id, label }. */
export function validateRenameInput(body: unknown): Result<RenameInput> {
  if (!isRecord(body)) {
    return { ok: false, error: 'Request body must be a JSON object with an "id" and a "label".' };
  }
  if (!isValidConnectionId(body.id)) {
    return { ok: false, error: "A valid connection id is required." };
  }
  const label = normalizeLabel(body.label);
  if (label === null) {
    return { ok: false, error: "Label must be 1 to 80 characters." };
  }
  return { ok: true, value: { id: body.id, label } };
}

/** Validate the DELETE (revoke one) body: { id, userId, clientId }. */
export function validateRevokeInput(body: unknown): Result<RevokeInput> {
  if (!isRecord(body)) {
    return {
      ok: false,
      error: 'Request body must be a JSON object with "id", "userId" and "clientId".',
    };
  }
  if (!isValidConnectionId(body.id)) {
    return { ok: false, error: "A valid connection id is required." };
  }
  const userId = typeof body.userId === "string" ? body.userId.trim() : "";
  if (!userId) {
    return { ok: false, error: 'A valid user id ("userId") is required.' };
  }
  const rawClientId: unknown = body.clientId;
  let clientId: string | null;
  if (rawClientId === null) {
    clientId = null;
  } else if (
    typeof rawClientId === "string" &&
    rawClientId.trim() &&
    rawClientId.length <= 200
  ) {
    clientId = rawClientId;
  } else {
    return { ok: false, error: '"clientId" must be a string or null.' };
  }
  return { ok: true, value: { id: body.id, userId, clientId } };
}

/** Validate the POST (revoke all for an app) body: { clientIds }. */
export function validateRevokeAllInput(body: unknown): Result<RevokeAllInput> {
  if (!isRecord(body)) {
    return { ok: false, error: 'Request body must be a JSON object with a "clientIds" list.' };
  }
  const clientIds = parseClientIds(body.clientIds);
  if (clientIds === null) {
    return {
      ok: false,
      error: '"clientIds" must be a non-empty list of client ids (null entries mean EmDash CLI).',
    };
  }
  return { ok: true, value: { clientIds } };
}
