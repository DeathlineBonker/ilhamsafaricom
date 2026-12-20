/**
 * Connected apps Plugin — Admin page.
 *
 * Lists OAuth/MCP connections derived from EmDash's sign-in tables, grouped
 * by account. Each connection can be renamed (label in the options table)
 * or revoked; an app with two or more connections can have them all revoked
 * at once. Only the short 16-character connection id ever reaches the
 * browser — never a token hash.
 */

import { Banner, Button, ClipboardText, Input, Loader } from "@cloudflare/kumo";
import type { PluginAdminExports } from "emdash";
import { apiFetch, parseApiResponse } from "emdash/plugin-utils";
import * as React from "react";
import { API_PATH } from "./constants";
import { dayFirstDate } from "../../../src/lib/format";
import pluginAdminCss from "../../../src/styles/plugin-admin.css?raw";
import {
  bulkRevokeGroups,
  defaultLabel,
  normalizeLabel,
  revokeBody,
  type AccountGroup,
  type AppGroup,
  type Connection,
} from "./rules";

// Same shape the API route returns (GET /api/connected-apps).
type ListedConnection = Connection & { label?: string };
type ListedGroup = Omit<AccountGroup, "connections"> & { connections: ListedConnection[] };

interface ConnectionsData {
  groups: ListedGroup[];
  total?: number; page?: number; pages?: number;
  per_page?: number; has_next?: boolean;
}
interface RenamedData {
  connection: ListedConnection;
}
interface RevokedData {
  revoked: string;
}
interface RevokedAllData {
  revoked: number;
  ids: string[];
}

// One date owner (mega D2): Makassar day, "unknown date" fallback.
const connectedDate = (iso: string | null): string => dayFirstDate(iso) || "unknown date";

function replaceConnection(groups: ListedGroup[], updated: ListedConnection): ListedGroup[] {
  return groups.map((g) => ({
    ...g,
    connections: g.connections.map((c) => (c.id === updated.id ? updated : c)),
  }));
}

function removeConnections(groups: ListedGroup[], ids: Set<string>): ListedGroup[] {
  return groups
    .map((g) => ({ ...g, connections: g.connections.filter((c) => !ids.has(c.id)) }))
    .filter((g) => g.connections.length > 0);
}

function ConnectedAppsPage() {
  const [isLoading, setIsLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [groups, setGroups] = React.useState<ListedGroup[]>([]);
  const [pageMeta, setPageMeta] = React.useState(
    { page: 1, pages: 1, total: 0 });
  const [actionError, setActionError] = React.useState<string | null>(null);

  const [renamingId, setRenamingId] = React.useState<string | null>(null);
  const [renameValue, setRenameValue] = React.useState("");
  const [renameBusy, setRenameBusy] = React.useState(false);

  const [revoking, setRevoking] = React.useState<ListedConnection | null>(null);
  const [revokeBusy, setRevokeBusy] = React.useState(false);

  const [revokingAll, setRevokingAll] = React.useState<
    (AppGroup & { userEmail: string }) | null
  >(null);
  const [revokeAllBusy, setRevokeAllBusy] = React.useState(false);

  // MCP Streamable HTTP endpoint for this site. Built from the current
  // origin (never hard-coded) so the URL is right on staging and production.
  const mcpUrl =
    typeof window !== "undefined"
      ? `${window.location.origin}/_emdash/api/mcp`
      : "/_emdash/api/mcp";

  const loadPage = React.useCallback(async (page: number) => {
    setIsLoading(true);
    try {
      const response = await apiFetch(`${API_PATH}?page=${page}`);
      const data = await parseApiResponse<ConnectionsData>(response);
      setGroups(data.groups ?? []);
      setPageMeta({ page: data.page ?? page, pages: data.pages ?? 1,
        total: data.total ?? 0 });
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Failed to load connections");
    } finally {
      setIsLoading(false);
    }
  }, []);
  React.useEffect(() => { void loadPage(1); }, [loadPage]);

  const handleSaveRename = async (connection: ListedConnection) => {
    const label = normalizeLabel(renameValue);
    if (label === null) {
      setActionError("Label must be 1 to 80 characters.");
      return;
    }
    setRenameBusy(true);
    setActionError(null);
    try {
      const response = await apiFetch(API_PATH, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: connection.id, label }),
      });
      const data = await parseApiResponse<RenamedData>(response);
      setGroups((prev) => replaceConnection(prev, data.connection));
      setRenamingId(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to rename connection");
    } finally {
      setRenameBusy(false);
    }
  };

  const handleRevoke = async (connection: ListedConnection) => {
    setRevokeBusy(true);
    setActionError(null);
    try {
      const response = await apiFetch(API_PATH, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: connection.id,
          userId: connection.userId,
          clientId: connection.clientId,
        }),
      });
      const data = await parseApiResponse<RevokedData>(response);
      setGroups((prev) => removeConnections(prev, new Set([data.revoked])));
      setRevoking(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to revoke connection");
    } finally {
      setRevokeBusy(false);
    }
  };

  const handleRevokeAll = async (target: AppGroup & { userEmail: string }) => {
    setRevokeAllBusy(true);
    setActionError(null);
    try {
      const response = await apiFetch(API_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientIds: target.clientIds }),
      });
      const data = await parseApiResponse<RevokedAllData>(response);
      setGroups((prev) => removeConnections(prev, new Set(data.ids)));
      setRevokingAll(null);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to revoke connections");
    } finally {
      setRevokeAllBusy(false);
    }
  };

  return (
    <div className="ca-root space-y-6">
      <style>{pluginAdminCss}</style>
      <h1 className="text-3xl font-bold">Connected apps</h1>
      <p className="text-muted-foreground text-sm">
        OAuth and MCP connections to this site. Inspect, rename, or revoke each connection;
        revoking signs that app out — content, users, and settings are untouched.
      </p>

      <div className="rounded-lg border bg-kumo-base p-6">
        <h2 className="mb-1 text-lg font-semibold">MCP server</h2>
        <p className="text-muted-foreground mb-4 text-sm">
          Streamable HTTP MCP endpoint. Requires a bearer API token.
        </p>
        <ClipboardText text={mcpUrl} />
      </div>

      {isLoading && (
        <div className="flex items-center gap-2">
          <Loader size="sm" />
          <span className="text-muted-foreground text-sm">Loading connections…</span>
        </div>
      )}

      {loadError && (
        <Banner variant="error" title="Could not load connections" description={loadError} />
      )}

      {actionError && (
        <Banner variant="error" title="Action failed" description={actionError} />
      )}

      {!isLoading && !loadError && groups.length === 0 && (
        <div className="rounded-lg border bg-kumo-base p-6">
          <h2 className="mb-1 text-lg font-semibold">No connections yet</h2>
          <p className="text-muted-foreground text-sm">
            Nothing has signed in to this site yet. Connections appear here when an app
            (for example Lovable) or the EmDash CLI connects through OAuth or MCP.
          </p>
        </div>
      )}

      {!isLoading &&
        !loadError &&
        groups.map((group) => (
          <div key={group.userId} className="rounded-lg border bg-kumo-base p-6">
            <h2 className="mb-1 text-lg font-semibold">{group.userEmail}</h2>
            <p className="text-muted-foreground mb-4 text-sm">
              {group.connections.length}{" "}
              {group.connections.length === 1 ? "connection" : "connections"}
            </p>

            <div className="space-y-4">
              {group.connections.map((connection) => (
                <div key={connection.id} className="rounded-lg border p-4">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="font-semibold">
                      {connection.label ?? defaultLabel(connection)}
                    </span>
                    <span className="text-muted-foreground text-sm">{connection.appName}</span>
                  </div>
                  <p className="text-muted-foreground mt-1 text-sm">
                    Connected {connectedDate(connection.createdAt)}
                    {connection.lastRenewedAt
                      ? ` · Last renewed ${connectedDate(connection.lastRenewedAt)}`
                      : ""}
                    {` · Expires ${connectedDate(connection.expiresAt)}`}
                    {connection.expired ? " · Expired" : ""}
                  </p>
                  <p className="text-muted-foreground text-sm">
                    Scopes: {connection.scopes.length > 0 ? connection.scopes.join(", ") : "none"}
                  </p>

                  {renamingId === connection.id ? (
                    <div className="mt-4 space-y-4">
                      <Input
                        label="Connection name"
                        description="A name only you see in this admin page (1–80 characters)."
                        value={renameValue}
                        maxLength={80}
                        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                          setRenameValue(e.target.value)
                        }
                        placeholder={defaultLabel(connection)}
                        className="max-w-md"
                      />
                      <div className="flex items-center gap-3">
                        <Button
                          onClick={() => void handleSaveRename(connection)}
                          loading={renameBusy}
                          disabled={renameBusy}
                        >
                          {renameBusy ? "Saving…" : "Save name"}
                        </Button>
                        <Button
                          variant="secondary"
                          onClick={() => setRenamingId(null)}
                          disabled={renameBusy}
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <div className="mt-4 flex items-center gap-3">
                      <Button
                        variant="secondary"
                        onClick={() => {
                          setRenamingId(connection.id);
                          setRenameValue(connection.label ?? "");
                          setActionError(null);
                        }}
                      >
                        Rename
                      </Button>
                      <Button
                        variant="secondary"
                        onClick={() => {
                          setRevoking(connection);
                          setActionError(null);
                        }}
                      >
                        Revoke
                      </Button>
                    </div>
                  )}

                  {revoking?.id === connection.id && (
                    <div className="mt-4 rounded-lg border p-4">
                      <p className="text-sm font-semibold">Revoke this connection?</p>
                      <p className="text-muted-foreground mt-1 text-sm">
                        {revokeBody(connection)}
                      </p>
                      <div className="mt-4 flex items-center gap-3">
                        <Button
                          onClick={() => void handleRevoke(connection)}
                          loading={revokeBusy}
                          disabled={revokeBusy}
                        >
                          {revokeBusy ? "Revoking…" : "Revoke connection"}
                        </Button>
                        <Button
                          variant="secondary"
                          onClick={() => setRevoking(null)}
                          disabled={revokeBusy}
                        >
                          Cancel
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>

            {bulkRevokeGroups(group.connections).map((appGroup) => (
              <div key={appGroup.appName} className="mt-4">
                {revokingAll?.appName === appGroup.appName &&
                revokingAll?.userEmail === group.userEmail ? (
                  <div className="rounded-lg border p-4">
                    <p className="text-sm font-semibold">
                      Revoke all {appGroup.count} {appGroup.appName} connections?
                    </p>
                    <p className="text-muted-foreground mt-1 text-sm">
                      Every {appGroup.appName} connection for {group.userEmail} is signed out
                      and must sign in again. Content, users, and settings are untouched.
                    </p>
                    <div className="mt-4 flex items-center gap-3">
                      <Button
                        onClick={() =>
                          void handleRevokeAll({ ...appGroup, userEmail: group.userEmail })
                        }
                        loading={revokeAllBusy}
                        disabled={revokeAllBusy}
                      >
                        {revokeAllBusy ? "Revoking…" : `Revoke all ${appGroup.count}`}
                      </Button>
                      <Button
                        variant="secondary"
                        onClick={() => setRevokingAll(null)}
                        disabled={revokeAllBusy}
                      >
                        Cancel
                      </Button>
                    </div>
                  </div>
                ) : (
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setRevokingAll({ ...appGroup, userEmail: group.userEmail });
                      setActionError(null);
                    }}
                  >
                    Revoke all {appGroup.count} {appGroup.appName} connections
                  </Button>
                )}
              </div>
            ))}
          </div>
        ))}

      {!isLoading && !loadError && pageMeta.pages > 1 && (
        <div className="flex items-center gap-3">
          <Button type="button" disabled={pageMeta.page <= 1}
            onClick={() => void loadPage(pageMeta.page - 1)}>Previous</Button>
          <span className="text-muted-foreground text-sm">
            Page {pageMeta.page} of {pageMeta.pages} · {pageMeta.total} connections
          </span>
          <Button type="button" disabled={pageMeta.page >= pageMeta.pages}
            onClick={() => void loadPage(pageMeta.page + 1)}>Next</Button>
        </div>
      )}
    </div>
  );
}

export const pages: PluginAdminExports["pages"] = {
  "/connections": ConnectedAppsPage,
};
