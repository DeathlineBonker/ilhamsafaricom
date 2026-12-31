// THE cashier desk, owned by payment (contract payment best
// practice generik §3a). Any host mounts it: community Manage today,
// another plugin tomorrow — the desk does not live in community.
// Host injects transport (call), notify, confirm and dirty tracking;
// authorization is enforced server-side in payment's desk door.
import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { replaceUrl } from "../../community/src/url-state";
import { Eye, MoreHorizontal } from "lucide-react";
import { formatIdr } from "../../../src/lib/format";
import { Badge } from "../../../src/components/ui/badge";
import { Button } from "../../../src/components/ui/button";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from "../../../src/components/ui/dropdown-menu";
import { Input } from "../../../src/components/ui/input";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "../../../src/components/ui/select";
import { Separator } from "../../../src/components/ui/separator";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "../../../src/components/ui/table";
const dateTime = (iso: string) => new Date(iso).toLocaleString("en-GB", {
  timeZone: "Asia/Makassar", day: "numeric", month: "short",
  hour: "2-digit", minute: "2-digit" }) + " WITA";
// Dense-row time: short form, full times stay in title + Audit.
const shortTime = (iso: string) => new Date(iso).toLocaleString("en-GB", {
  timeZone: "Asia/Makassar", day: "numeric", month: "short",
  hour: "2-digit", minute: "2-digit" }).replace(",", "");
export interface PaymentDeskHost {
  call: <T>(route: string, body: Record<string, unknown>) => Promise<T>;
  notify: (msg: string) => void;
  onDirtyChange: (dirty: boolean) => void;
  isOwner?: boolean;
  confirm: (o: { title: string; body: string; confirmLabel: string; danger?: boolean }) => Promise<boolean>;
  confirmNode?: ReactNode;
}

interface DeskOrder {
  id: string; email: string; buyer_name: string; total: number;
  currency: string; status: string; method: string; provider: string;
  source_plugin: string; product_ref: string; product_title: string;
  fulfillment_status: string; fulfillment_error: string | null;
  proof_url: string | null; claimed_at: string | null;
  created_at: string; paid_at: string | null;
  amount_idr?: number; refunded_amount?: number; dispute_status?: string | null;
}
interface DeskPermissions {
  canMarkPaid: boolean; canRefund: boolean; isOwner: boolean;
  canEditSettings: boolean;
}
interface CashierSettings {
  bankName: string; bankAccountNumber: string; bankAccountName: string;
  apiBase: string; alertEmails: string;
  bankTransferEnabled: boolean; bankConfigured: boolean;
  mootaConfigured: boolean;
  secretsSet: { apiToken: boolean; webhookSecret: boolean };
}

const STATUSES = ["", "pending", "paid", "expired", "cancelled", "refunded"] as const;
const money = (o: DeskOrder) => (!o.currency || o.currency === "IDR")
  ? formatIdr(o.total) : `${o.currency} ${o.total.toLocaleString("id-ID")}`;

export function PaymentDesk({ call, notify, onDirtyChange, isOwner = false, confirm: hostConfirm }: PaymentDeskHost) {
  const [orders, setOrders] = useState<DeskOrder[] | null>(null);
  // Pagination phase 1: honest page/total, state in the Manage hash
  // (#payment?page=2) so refresh/share keeps the place.
  const initialPage = useRef(Math.max(1,
    Number(new URLSearchParams(window.location.hash.split("?")[1] ?? "").get("page")) || 1)).current;
  const [page, setPage] = useState(initialPage);
  const [total, setTotal] = useState(0);
  const [pages, setPages] = useState(1);
  const [permissions, setPermissions] = useState<DeskPermissions | null>(null);
  const [status, setStatus] = useState("");
  const [seller, setSeller] = useState("");
  const [sellers, setSellers] = useState<string[]>([]);
  const [queues, setQueues] = useState<{ stalePending: number; fulfillmentFailed: number; proofWaiting: number } | null>(null);
  const [audit, setAudit] = useState<Record<string, { rows: any[]; total: number; page: number; pages: number }>>({});
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState("");
  const [refundAmount, setRefundAmount] = useState("");
  const [refundReason, setRefundReason] = useState("");
  const [error, setError] = useState("");
  // Fase 4 satu pintu modal: no local Dialog. Every confirmation
  // goes through the host confirm (Manage confirmDialog, the one
  // confirm face); refund amount/reason live in an inline form
  // under the order row, then the same host confirm decides.
  const [refundFor, setRefundFor] = useState<string | null>(null);
  // Cashier settings (owner only; server refuses staff reads too).
  const [settings, setSettings] = useState<CashierSettings | null>(null);
  const [secrets, setSecrets] = useState({ apiToken: "", webhookSecret: "" });
  const [settingsDirty, setSettingsDirty] = useState(false);
  useEffect(() => { onDirtyChange(settingsDirty); }, [settingsDirty, onDirtyChange]);
  useEffect(() => {
    const base = window.location.hash.split("?")[0] || "#payment";
    replaceUrl(page > 1 ? `${base}?page=${page}` : base);
  }, [page]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  const load = useCallback(async (
    nextStatus = status, nextSearch = search, nextSeller = seller, nextPage = page,
  ) => {
    const data = await call<{ orders: DeskOrder[]; permissions: DeskPermissions;
      sellers?: string[]; queues?: typeof queues;
      total?: number; page?: number; pages?: number }>(
      "payment-desk", {
        action: "list",
        page: nextPage,
        ...(nextStatus ? { status: nextStatus } : {}),
        ...(nextSeller ? { seller: nextSeller } : {}),
        ...(nextSearch.trim() ? { search: nextSearch.trim() } : {}),
      });
    setError("");
    setOrders(data.orders);
    setTotal(data.total ?? data.orders.length);
    setPages(data.pages ?? 1);
    setPage(data.page ?? nextPage);
    setPermissions(data.permissions);
    if (data.sellers) setSellers(data.sellers);
    if (data.queues) setQueues(data.queues);
    return data.permissions;
  }, [status, search, seller, page]);
  // Stage 8 slice 1: a failed search/filter must say so — the list
  // below is stale, not a successful empty result.
  const reload = (...args: Parameters<typeof load>) => {
    void load(...args).catch((e) => setError(
      `Could not load orders — the list below may be stale.${
        e instanceof Error ? ` ${e.message}` : ""}`));
  };
  const toggleAudit = async (order: DeskOrder) => {
    if (audit[order.id]) { setAudit({ ...audit, [order.id]: undefined as never }); return; }
    try {
      const data = await call<{ audit: any[]; total: number; page: number; pages: number }>(
        "payment-desk", { action: "audit", id: order.id, page: 1 });
      setAudit({ ...audit, [order.id]: { rows: data.audit ?? [],
        total: data.total ?? (data.audit ?? []).length,
        page: data.page ?? 1, pages: data.pages ?? 1 } });
    } catch (e) { setError(e instanceof Error ? e.message : "Audit failed."); }
  };
  const moreAudit = async (order: DeskOrder) => {
    const cur = audit[order.id];
    if (!cur || cur.page >= cur.pages) return;
    try {
      const data = await call<{ audit: any[]; total: number; page: number; pages: number }>(
        "payment-desk", { action: "audit", id: order.id, page: cur.page + 1 });
      setAudit({ ...audit, [order.id]: { rows: [...cur.rows, ...(data.audit ?? [])],
        total: data.total, page: data.page, pages: data.pages } });
    } catch (e) { setError(e instanceof Error ? e.message : "Audit failed."); }
  };

  useEffect(() => {
    void (async () => {
      try {
        const perm = await load("", "", "", initialPage);
        if (perm.canEditSettings) {
          const data = await call<{ settings: CashierSettings }>(
            "payment-desk", { action: "settings-get" });
          setSettings(data.settings);
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : "Could not load payment desk.");
        setOrders([]);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const act = async (action: string, order: DeskOrder) => {
    const confirms: Record<string, { title: string; body: string; confirmLabel: string; danger?: boolean }> = {
      "mark-paid": {
        title: "Mark paid?",
        body: order.method === "unselected"
          ? `No method chosen. Confirm only if you verified ${money(order)} in the bank yourself.`
          : `Received ${money(order)}${order.proof_url ? ", proof checked" : ""}? Fulfills + emails receipt.`,
        confirmLabel: "Mark paid",
      },
      "reject-proof": {
        title: "Reject proof?",
        body: "Buyer emailed; can upload new proof.",
        confirmLabel: "Reject proof", danger: true,
      },
      "cancel": {
        title: "Cancel order?",
        body: "Buyer will need a new order.",
        confirmLabel: "Cancel order", danger: true,
      },
    };
    if (action === "refund") {
      // Fresh form per order: amount/reason never leak across rows.
      setRefundAmount(""); setRefundReason("");
      setRefundFor(refundFor === order.id ? null : order.id);
      return;
    }
    const confirm = confirms[action];
    if (confirm && !(await hostConfirm(confirm))) return;
    await runAction(action, order);
  };

  const confirmRefund = async (order: DeskOrder) => {
    const remaining = (order.amount_idr ?? order.total) - (order.refunded_amount ?? 0);
    const amount = refundAmount.trim() ? Number(refundAmount) : remaining;
    const ok = await hostConfirm({
      title: "Refund order?",
      body: `Refund ${formatIdr(amount)} of ${formatIdr(remaining)} remaining. ${amount >= remaining ? "Full remaining revokes access." : "Partial refund keeps access."} Money NOT auto-returned — send it back manually.`,
      confirmLabel: "Refund", danger: true,
    });
    if (!ok) return;
    setRefundFor(null);
    await runAction("refund", order);
  };

  const runAction = async (action: string, order: DeskOrder) => {
    setBusy(order.id + action); setError("");
    try {
      const data = await call<{ message: string; order?: DeskOrder | null }>(
        "payment-desk", { action, id: order.id,
          ...(action === "refund" && refundAmount.trim()
            ? { refund_amount: Number(refundAmount), refund_reason: refundReason.trim() }
            : {}) });
      // The desk shows the status the action actually returned
      // before any success toast — never a stale paid row.
      if (data.order)
        setOrders((prev) => prev?.map((o) =>
          o.id === data.order!.id ? { ...o, ...data.order } : o) ?? prev);
      notify(data.message ?? "Done.");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Action failed.");
    } finally { setBusy(""); }
  };

  const deskCall = async (action: string) => {
    setBusy(action); setError("");
    try {
      const data = await call<{ message?: string; ok?: boolean }>(
        "payment-desk", { action });
      notify(data.message ?? "Done.");
      if (action === "check") await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed.");
    } finally { setBusy(""); }
  };

  const saveSettings = async () => {
    if (!settings) return;
    setBusy("settings"); setError("");
    try {
      const data = await call<{ settings: CashierSettings; message: string }>(
        "payment-desk", {
          action: "settings-update",
          settings: {
            bankName: settings.bankName,
            bankAccountNumber: settings.bankAccountNumber,
            bankAccountName: settings.bankAccountName,
            apiBase: settings.apiBase,
            alertEmails: settings.alertEmails,
            bankTransferEnabled: settings.bankTransferEnabled,
            // Write-only: blank keeps the saved credential.
            ...(secrets.apiToken.trim() ? { apiToken: secrets.apiToken.trim() } : {}),
            ...(secrets.webhookSecret.trim() ? { webhookSecret: secrets.webhookSecret.trim() } : {}),
          },
        });
      setSettings(data.settings);
      setSecrets({ apiToken: "", webhookSecret: "" });
      setSettingsDirty(false);
      notify(data.message ?? "Cashier settings saved.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed.");
    } finally { setBusy(""); }
  };

  // Fase 9: revoke one saved secret (null at the payment door,
  // same as the agent tool). Guarded like Test: unsaved edits
  // first, so the refreshed settings never eat a dirty form.
  const clearSecret = async (
    key: "apiToken" | "webhookSecret", label: string,
  ) => {
    if (!settings || busy || settingsDirty
      || secrets.apiToken.trim() || secrets.webhookSecret.trim()) return;
    const ok = await hostConfirm({
      title: `Clear ${label}?`,
      body: "The saved credential is revoked at once. Moota auto-verification stops until a new one is saved. This cannot be undone.",
      confirmLabel: "Clear secret", danger: true,
    });
    if (!ok) return;
    setBusy(`clear-${key}`); setError("");
    try {
      const data = await call<{ settings: CashierSettings; message: string }>(
        "payment-desk", {
          action: "settings-update", settings: { [key]: null },
        });
      setSettings(data.settings);
      notify(`${label} cleared.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Clear failed.");
    } finally { setBusy(""); }
  };

  const patchSettings = (patch: Partial<CashierSettings>) => {
    setSettings((prev) => (prev ? { ...prev, ...patch } : prev));
    setSettingsDirty(true);
  };
  const field = (
    label: string, key: keyof CashierSettings, placeholder = "",
  ) => settings && (
    <div className="space-y-1.5">
      <label className="text-sm font-medium" htmlFor={`cashier-${key}`}>{label}</label>
      <Input id={`cashier-${key}`} value={String(settings[key] ?? "")} placeholder={placeholder}
        onChange={(e) => patchSettings({ [key]: e.target.value } as Partial<CashierSettings>)} />
    </div>
  );
  const secretField = (label: string, key: "apiToken" | "webhookSecret") => settings && (
    <div className="space-y-1.5">
      <label className="text-sm font-medium" htmlFor={`cashier-${key}`}>{label}{settings.secretsSet[key] ? " (saved)" : ""}</label>
      <div className="flex gap-2">
        <Input id={`cashier-${key}`} type="password" autoComplete="off" value={secrets[key]}
          placeholder={settings.secretsSet[key] ? "••••••••" : ""}
          onChange={(e) => { setSecrets({ ...secrets, [key]: e.target.value }); setSettingsDirty(true); }} />
        {settings.secretsSet[key] && (
          <Button type="button" variant="outline"
            disabled={!!busy || settingsDirty
              || !!secrets.apiToken.trim() || !!secrets.webhookSecret.trim()}
            title={settingsDirty || secrets.apiToken.trim() || secrets.webhookSecret.trim()
              ? "Save first — clear uses saved settings"
              : `Revoke the saved ${label.toLowerCase()}`}
            onClick={() => void clearSecret(key, label)}>
            {busy === `clear-${key}` ? "Clearing…" : "Clear"}
          </Button>
        )}
      </div>
    </div>
  );

  if (orders === null)
    return <p className="text-sm text-muted-foreground">Loading payment desk…</p>;
  const canRefund = permissions?.canRefund ?? isOwner;
  const badgeVariant = (o: DeskOrder) =>
    o.fulfillment_status === "failed" || o.status === "refunded"
      ? "destructive" as const
      : o.status === "paid" ? "default" as const
      : o.status === "pending" ? "secondary" as const
      : "outline" as const;
  const methodLabel = (o: DeskOrder) =>
    o.method === "unselected" ? "method not chosen"
    : o.method !== "bank-transfer" ? `${o.method} (legacy hosted, dormant)`
    : o.provider === "moota" ? "bank transfer (auto-verification)"
    : "bank transfer (manual)";

  return (
    <div data-manage-ds className="space-y-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-semibold">Payment</h3>
          <p className="text-sm text-muted-foreground" role="status">
            {queues
              ? `${queues.proofWaiting} proof waiting · ${queues.stalePending} stale pending/expired · ${queues.fulfillmentFailed} fulfillment failed`
              : `${orders.length} orders`}
          </p>
        </div>
        <Button type="button" variant="outline" size="sm" disabled={!!busy}
          onClick={() => void deskCall("check")}>
          {busy === "check" ? "Checking…" : "Check payments"}
        </Button>
      </div>

      {error && (
        <p className="rounded-md border border-destructive/50 bg-destructive/10 px-3 py-2 text-sm">
          {error}
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Select value={status || "all"}
          onValueChange={(v) => {
            const next = v === "all" ? "" : v;
            setStatus(next); setPage(1); reload(next, search, seller, 1);
          }}>
          <SelectTrigger aria-label="Filter by status" className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {STATUSES.map((s) => (
              <SelectItem key={s || "all"} value={s || "all"}>
                {s === "" ? "All statuses" : s}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={seller || "all"}
          onValueChange={(v) => {
            const next = v === "all" ? "" : v;
            setSeller(next); setPage(1); reload(status, search, next, 1);
          }}>
          <SelectTrigger aria-label="Filter by seller" className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All sellers</SelectItem>
            {sellers.map((x) => <SelectItem key={x} value={x}>{x}</SelectItem>)}
          </SelectContent>
        </Select>
        <Input aria-label="Search orders" className="min-w-48 flex-1"
          placeholder="Search buyer, email, product, order id…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { setPage(1); reload(status, search, seller, 1); } }} />
        <Button type="button" variant="secondary" disabled={!!busy}
          onClick={() => { setPage(1); reload(status, search, seller, 1); }}>Search</Button>
      </div>

      {orders.length === 0
        ? <p className="py-6 text-sm text-muted-foreground">No orders match.</p>
        : (
          <div className="rounded-lg border">
            <Table className="block xl:table xl:table-fixed">
              <colgroup className="hidden xl:table-column-group">
                <col style={{ width: "24%" }} />
                <col style={{ width: "20%" }} />
                <col style={{ width: "11%" }} />
                <col style={{ width: "11%" }} />
                <col style={{ width: "15%" }} />
                <col style={{ width: "19%" }} />
              </colgroup>
              <TableHeader className="hidden xl:table-header-group">
                <TableRow>
                  <TableHead>Buyer</TableHead>
                  <TableHead>Product</TableHead>
                  <TableHead className="text-right">Total</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Time</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody className="block xl:table-row-group">
                {orders.map((o) => (
                  <Fragment key={o.id}>
                    <TableRow className="block py-2 xl:table-row xl:py-0">
                      <TableCell className="block xl:table-cell">
                        <div className="truncate font-medium"
                          title={o.buyer_name || o.email || o.id}>
                          {o.buyer_name || o.email || o.id.slice(0, 8)}
                        </div>
                        {o.email && o.buyer_name && (
                          <div className="truncate text-xs text-muted-foreground"
                            title={o.email}>{o.email}</div>
                        )}
                      </TableCell>
                      <TableCell className="block xl:table-cell">
                        <div className="truncate"
                          title={o.product_title || o.product_ref || "Purchase"}>
                          {o.product_title || o.product_ref || "Purchase"}
                        </div>
                        <div className="truncate text-xs text-muted-foreground"
                          title={(o.status === "pending" || o.status === "expired")
                            && o.method === "unselected"
                            ? "Method not chosen — mark paid only if you verified the transfer in the bank account (late-transfer recovery)."
                            : `${methodLabel(o)} · ${o.source_plugin}${o.fulfillment_error ? ` · ${o.fulfillment_error}` : ""}`}>
                          {(o.status === "pending" || o.status === "expired")
                            && o.method === "unselected"
                            ? "method not chosen — verify transfer first"
                            : `${methodLabel(o)} · ${o.source_plugin}${o.fulfillment_error ? ` · ${o.fulfillment_error}` : ""}`}
                        </div>
                      </TableCell>
                      <TableCell className="block whitespace-nowrap font-medium tabular-nums xl:table-cell xl:text-right">
                        {money(o)}
                      </TableCell>
                      <TableCell className="block xl:table-cell">
                        <div className="flex flex-wrap gap-1">
                          <Badge variant={badgeVariant(o)}
                            className="whitespace-nowrap">{o.status}</Badge>
                          {o.fulfillment_status === "failed" && (
                            <Badge variant="destructive"
                              className="whitespace-nowrap">fulfillment failed</Badge>
                          )}
                        </div>
                      </TableCell>
                      <TableCell className="block text-xs text-muted-foreground xl:table-cell">
                        <div className="truncate"
                          title={[
                            `order ${dateTime(o.created_at)}`,
                            o.claimed_at ? `proof submitted ${dateTime(o.claimed_at)}` : "",
                            o.paid_at ? `paid ${dateTime(o.paid_at)}` : "",
                          ].filter(Boolean).join(" · ")}>
                          {o.paid_at
                            ? `paid ${shortTime(o.paid_at)}`
                            : o.claimed_at
                              ? `proof ${shortTime(o.claimed_at)}`
                              : `order ${shortTime(o.created_at)}`}
                        </div>
                      </TableCell>
                      <TableCell className="block xl:table-cell">
                        <div className="flex flex-wrap items-center gap-1 xl:flex-nowrap xl:justify-end">
                          {o.proof_url && (
                            <Button type="button" variant="ghost" size="icon"
                              className="h-8 w-8 shrink-0" asChild>
                              <a href={o.proof_url} target="_blank" rel="noreferrer"
                                aria-label="View proof" title="View proof">
                                <Eye />
                              </a>
                            </Button>
                          )}
                          {(o.status === "pending" || o.status === "expired") && (
                            <Button type="button" size="sm" disabled={!!busy}
                              className="h-8 shrink-0 whitespace-nowrap px-2 text-xs"
                              aria-label={o.status === "expired" || o.method === "unselected"
                                ? "Mark paid (recovery)" : "Mark paid"}
                              title={o.status === "expired" || o.method === "unselected"
                                ? "Mark paid (recovery)" : "Mark paid"}
                              onClick={() => void act("mark-paid", o)}>
                              Mark paid
                            </Button>
                          )}
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button type="button" variant="ghost" size="icon"
                                className="h-8 w-8 shrink-0"
                                aria-label={`More actions for order ${o.id.slice(0, 8)}`}>
                                <MoreHorizontal />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              {o.proof_url
                                && (o.status === "pending" || o.status === "expired") && (
                                <DropdownMenuItem disabled={!!busy}
                                  onSelect={() => void act("reject-proof", o)}>
                                  Reject proof
                                </DropdownMenuItem>
                              )}
                              {o.status === "pending" && (
                                <DropdownMenuItem disabled={!!busy}
                                  onSelect={() => void act("cancel", o)}>
                                  Cancel order
                                </DropdownMenuItem>
                              )}
                              {o.status === "paid"
                                && o.fulfillment_status !== "done" && (
                                <DropdownMenuItem disabled={!!busy}
                                  onSelect={() => void act("retry-fulfillment", o)}>
                                  Retry fulfillment
                                </DropdownMenuItem>
                              )}
                              {o.status === "paid" && (canRefund
                                ? (
                                  <DropdownMenuItem disabled={!!busy}
                                    onSelect={() => void act("refund", o)}>
                                    Refund + revoke
                                  </DropdownMenuItem>
                                )
                                : (
                                  <DropdownMenuItem disabled>
                                    Refund <Badge variant="outline">Owner only</Badge>
                                  </DropdownMenuItem>
                                ))}
                              <DropdownMenuSeparator />
                              <DropdownMenuItem
                                onSelect={() => void toggleAudit(o)}>
                                {audit[o.id] ? "Hide audit" : "Audit"}
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </TableCell>
                    </TableRow>
                    {refundFor === o.id && (
                      <TableRow key={`${o.id}-refund`} className="block xl:table-row">
                        <TableCell colSpan={6} className="block xl:table-cell">
                          <div className="flex flex-wrap items-end gap-3">
                            <label className="block text-sm font-medium">
                              Refund amount (IDR, empty = full remaining)
                              <Input type="number" min={1} value={refundAmount}
                                onChange={(e) => setRefundAmount(e.target.value)}
                                placeholder={String((o.amount_idr ?? o.total) - (o.refunded_amount ?? 0))} />
                            </label>
                            <label className="block text-sm font-medium">
                              Reason
                              <Input value={refundReason}
                                onChange={(e) => setRefundReason(e.target.value)} />
                            </label>
                            <Button type="button" variant="outline" size="sm"
                              onClick={() => setRefundFor(null)}>
                              Cancel
                            </Button>
                            <Button type="button" variant="destructive" size="sm"
                              disabled={!!busy}
                              onClick={() => void confirmRefund(o)}>
                              Refund…
                            </Button>
                          </div>
                          <p className="mt-1 text-xs text-muted-foreground">
                            Remaining refundable: {formatIdr((o.amount_idr ?? o.total) - (o.refunded_amount ?? 0))}. Full remaining revokes access; partial keeps it.
                          </p>
                        </TableCell>
                      </TableRow>
                    )}
                    {audit[o.id] && (
                      <TableRow key={`${o.id}-audit`} className="block xl:table-row">
                        <TableCell colSpan={6} className="block xl:table-cell">
                          {audit[o.id].rows.length === 0
                            ? <span className="text-muted-foreground">No audit entries.</span>
                            : (
                              <>
                              <ul className="space-y-1 text-xs text-muted-foreground">
                                {audit[o.id].rows.map((a: any, i: number) => (
                                  <li key={i}>
                                    {dateTime(a.created_at)} · {a.actor} · {a.action}
                                    {a.detail ? ` — ${a.detail}` : ""}
                                  </li>
                                ))}
                              </ul>
                              <p className="mt-1 text-xs text-muted-foreground">
                                Showing {audit[o.id].rows.length} of {audit[o.id].total} audit entries, newest first.
                                {audit[o.id].page < audit[o.id].pages && (
                                  <Button type="button" variant="ghost" size="sm"
                                    className="ml-2 h-7 px-2 text-xs"
                                    onClick={() => void moreAudit(o)}>Load older</Button>
                                )}
                              </p>
                              </>
                            )}
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                ))}
              </TableBody>
            </Table>
          </div>
        )}

      <nav aria-label="Orders pages"
        className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground" role="status">
          Page {page} of {pages} · {total} {total === 1 ? "order" : "orders"}
        </p>
        <div className="flex gap-2">
          <Button type="button" variant="outline" size="sm"
            disabled={!!busy || page <= 1}
            onClick={() => reload(status, search, seller, page - 1)}>
            Previous
          </Button>
          <Button type="button" variant="outline" size="sm"
            disabled={!!busy || page >= pages}
            onClick={() => reload(status, search, seller, page + 1)}>
            Next
          </Button>
        </div>
      </nav>

      {settings && (
        <div className="space-y-4 rounded-lg border p-4">
          <div>
            <h3 className="text-base font-semibold">Cashier settings <Badge variant="outline">Owner only</Badge></h3>
            <p className="text-sm text-muted-foreground">
              Bank: {settings.bankConfigured ? "configured" : "not configured — checkout blocked"}.
              {" "}Moota: {settings.mootaConfigured
                ? "connected"
                : settings.secretsSet.apiToken
                  ? "webhook secret missing"
                  : settings.secretsSet.webhookSecret
                    ? "access token missing"
                    : "not connected"}.
              Credentials write-only.
            </p>
          </div>
          <label className="flex w-fit cursor-pointer items-center gap-2 text-sm font-medium">
            <input type="checkbox" className="h-4 w-4"
              checked={settings.bankTransferEnabled}
              onChange={(e) => patchSettings({ bankTransferEnabled: e.target.checked })} />
            Bank transfer enabled at checkout
          </label>
          <div className="grid gap-4 sm:grid-cols-2">
            {field("Bank name", "bankName", "BCA")}
            {field("Account number", "bankAccountNumber")}
            {field("Account holder name", "bankAccountName")}
            {field("Alert emails (comma separated)", "alertEmails", "owner@example.com, team@example.com")}
            {field("Moota API URL", "apiBase", "https://app.moota.co/api/v2")}
            {secretField("Moota access token", "apiToken")}
            {secretField("Moota webhook secret", "webhookSecret")}
          </div>
          <p className="text-sm text-muted-foreground">
            Moota webhook:{" "}
            <code>{typeof window !== "undefined" ? window.location.origin : ""}/api/payment</code>{" "}
            (POST, signature verified; same secret in Moota).
          </p>
          <Separator />
          <div className="flex flex-wrap gap-2">
            <Button type="button" disabled={!!busy}
              onClick={() => void saveSettings()}>
              {busy === "settings" ? "Saving…" : "Save cashier settings"}
            </Button>
            <Button type="button" variant="outline"
              disabled={!!busy || settingsDirty
                || !!secrets.apiToken.trim() || !!secrets.webhookSecret.trim()}
              title={settingsDirty || secrets.apiToken.trim() || secrets.webhookSecret.trim()
                ? "Save first — test uses saved token"
                : undefined}
              onClick={() => void deskCall("test-connection")}>
              {busy === "test-connection" ? "Testing…"
                : settingsDirty || secrets.apiToken.trim() || secrets.webhookSecret.trim()
                  ? "Save first, then test Moota"
                  : "Test Moota connection"}
            </Button>
          </div>
        </div>
      )}
      {permissions && !permissions.canEditSettings && (
        <p className="text-sm text-muted-foreground">
          Cashier settings <Badge variant="outline">Owner only</Badge>
        </p>
      )}

    </div>
  );
}
