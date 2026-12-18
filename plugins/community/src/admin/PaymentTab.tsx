// Payment desk in Manage (Tahap 4 §3.3): orders + proof + team
// actions (mark-paid/reject/cancel/retry), owner-only refund, and
// owner-only cashier settings (bank, Moota write-only credentials,
// alertEmails, siteOrigin). All data via the payment-desk Manage
// route -> payment public desk door; authorization is enforced
// server-side in payment, this tab only mirrors permissions.
import { useCallback, useEffect, useState } from "react";
import { dateTime } from "../dates";
import { formatIdr } from "../constants";
import { call } from "./api";
import { Badge, EmptyState, Row, SectionHeader, Skeleton, useConfirm } from "./ui";

interface DeskOrder {
  id: string; email: string; buyer_name: string; total: number;
  currency: string; status: string; method: string; provider: string;
  source_plugin: string; product_ref: string; product_title: string;
  fulfillment_status: string; fulfillment_error: string | null;
  proof_url: string | null; claimed_at: string | null;
  created_at: string; paid_at: string | null;
}
interface DeskPermissions {
  canMarkPaid: boolean; canRefund: boolean; isOwner: boolean;
  canEditSettings: boolean;
}
interface CashierSettings {
  bankName: string; bankAccountNumber: string; bankAccountName: string;
  apiBase: string; alertEmails: string; siteOrigin: string;
  bankTransferEnabled: boolean; bankConfigured: boolean;
  mootaConfigured: boolean;
  secretsSet: { apiToken: boolean; webhookSecret: boolean };
}

const STATUSES = ["", "pending", "paid", "expired", "cancelled", "refunded"] as const;
const money = (o: DeskOrder) => (!o.currency || o.currency === "IDR")
  ? formatIdr(o.total) : `${o.currency} ${o.total.toLocaleString("id-ID")}`;

export function PaymentTab({ notify, onDirtyChange, isOwner = false }: {
  notify: (msg: string) => void;
  onDirtyChange: (dirty: boolean) => void;
  isOwner?: boolean;
}) {
  const [orders, setOrders] = useState<DeskOrder[] | null>(null);
  const [permissions, setPermissions] = useState<DeskPermissions | null>(null);
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [dialog, ask] = useConfirm();
  // Cashier settings (owner only; server refuses staff reads too).
  const [settings, setSettings] = useState<CashierSettings | null>(null);
  const [secrets, setSecrets] = useState({ apiToken: "", webhookSecret: "" });
  const [settingsDirty, setSettingsDirty] = useState(false);
  useEffect(() => { onDirtyChange(settingsDirty); }, [settingsDirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  const load = useCallback(async (nextStatus = status, nextSearch = search) => {
    const data = await call<{ orders: DeskOrder[]; permissions: DeskPermissions }>(
      "payment-desk", {
        action: "list",
        ...(nextStatus ? { status: nextStatus } : {}),
        ...(nextSearch.trim() ? { search: nextSearch.trim() } : {}),
      });
    setOrders(data.orders);
    setPermissions(data.permissions);
    return data.permissions;
  }, [status, search]);

  useEffect(() => {
    void (async () => {
      try {
        const perm = await load("", "");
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
        body: `Confirm payment received for ${money(order)}${order.proof_url ? " and proof checked" : ""}? This fulfills the product and emails the buyer a receipt.`,
        confirmLabel: "Mark paid",
      },
      "reject-proof": {
        title: "Reject proof?",
        body: "The buyer is emailed and can upload a new proof. The order stays open.",
        confirmLabel: "Reject proof", danger: true,
      },
      "cancel": {
        title: "Cancel order?",
        body: "Cancel this pending order? The buyer will need a new order to pay.",
        confirmLabel: "Cancel order", danger: true,
      },
      "refund": {
        title: "Refund order (owner only)?",
        body: "Access granted by this order is revoked and the buyer emailed. The money is NOT returned automatically — you must send it back to the buyer manually yourself.",
        confirmLabel: "Refund + revoke", danger: true,
      },
    };
    const confirm = confirms[action];
    if (confirm && !(await ask(confirm))) return;
    setBusy(order.id + action); setError("");
    try {
      const data = await call<{ message: string }>(
        "payment-desk", { action, id: order.id });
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
            siteOrigin: settings.siteOrigin,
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

  const patchSettings = (patch: Partial<CashierSettings>) => {
    setSettings((prev) => (prev ? { ...prev, ...patch } : prev));
    setSettingsDirty(true);
  };
  const field = (
    label: string, key: keyof CashierSettings, placeholder = "",
  ) => settings && (
    <div className="cm-field"><label>{label}</label>
      <input value={String(settings[key] ?? "")} placeholder={placeholder}
        onChange={(e) => patchSettings({ [key]: e.target.value } as Partial<CashierSettings>)} />
    </div>
  );
  const secretField = (label: string, key: "apiToken" | "webhookSecret") => settings && (
    <div className="cm-field">
      <label>{label}{settings.secretsSet[key] ? " (saved — leave blank to keep)" : ""}</label>
      <input type="password" autoComplete="off" value={secrets[key]}
        placeholder={settings.secretsSet[key] ? "••••••••" : ""}
        onChange={(e) => { setSecrets({ ...secrets, [key]: e.target.value }); setSettingsDirty(true); }} />
    </div>
  );

  if (orders === null) return <Skeleton label="Loading payment desk…" />;
  const canRefund = permissions?.canRefund ?? isOwner;
  return (
    <div>
      {dialog}
      <SectionHeader title="Payment" action={
        <button type="button" className="cm-ghost" disabled={!!busy}
          onClick={() => void deskCall("check")}>
          {busy === "check" ? "Checking…" : "Check payments"}
        </button>
      } />
      <p className="cm-muted">
        Buyers pay by bank transfer — one method, exact total with a unique code.
        Mark paid, reject proof, cancel and retry are team actions; refund is
        owner-only and the money is always sent back manually.
      </p>
      {error && <p className="cm-error">{error}</p>}
      <div className="cm-filters">
        <select aria-label="Filter by status" value={status}
          onChange={(e) => { setStatus(e.target.value); void load(e.target.value, search).catch(() => {}); }}>
          {STATUSES.map((s) => (
            <option key={s} value={s}>{s === "" ? "All statuses" : s}</option>
          ))}
        </select>
        <input aria-label="Search orders" placeholder="Search buyer, email, product, order id…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") void load(status, search).catch(() => {}); }} />
        <button type="button" className="cm-ghost" disabled={!!busy}
          onClick={() => void load().catch(() => {})}>Search</button>
      </div>
      {orders.length === 0
        ? <EmptyState>No orders match.</EmptyState>
        : orders.map((o) => (
          <Row key={o.id}
            title={`${o.buyer_name || o.email || o.id.slice(0, 8)} · ${money(o)}`}
            badges={<>
              <Badge variant={o.status === "paid" ? "sage" : o.status === "pending" ? "gold" : "muted"}>
                {o.status}
              </Badge>
              {o.fulfillment_status === "failed" &&
                <Badge variant="danger">fulfillment failed</Badge>}
            </>}
            meta={<>
              {o.product_title || o.product_ref || "Purchase"}
              {o.email && o.buyer_name ? ` · ${o.email}` : ""}
              {" · "}{o.method === "unselected" ? "method not chosen"
                : o.method !== "bank-transfer" ? `${o.method} (legacy hosted, dormant)`
                : o.provider === "moota" ? "bank transfer (auto-verification)" : "bank transfer (manual)"}
              {" · "}{dateTime(o.created_at)}
              {o.claimed_at ? " · buyer claimed paid" : ""}
              {o.fulfillment_error ? ` · ${o.fulfillment_error}` : ""}
              {o.proof_url && <>{" · "}<a href={o.proof_url} target="_blank" rel="noreferrer">View proof</a></>}
            </>}
            actions={<>
              {(o.status === "pending" || o.status === "expired") && o.method !== "unselected" &&
                <button type="button" disabled={!!busy}
                  onClick={() => void act("mark-paid", o)}>
                  {o.status === "expired" ? "Mark paid (recovery)" : "Mark paid"}
                </button>}
              {o.proof_url && (o.status === "pending" || o.status === "expired") &&
                <button type="button" className="cm-ghost" disabled={!!busy}
                  onClick={() => void act("reject-proof", o)}>Reject proof</button>}
              {o.status === "pending" &&
                <button type="button" className="cm-ghost" disabled={!!busy}
                  onClick={() => void act("cancel", o)}>Cancel</button>}
              {o.status === "paid" && o.fulfillment_status !== "done" &&
                <button type="button" className="cm-ghost" disabled={!!busy}
                  onClick={() => void act("retry-fulfillment", o)}>Retry fulfillment</button>}
              {o.status === "paid" && (canRefund
                ? <button type="button" className="cm-danger" disabled={!!busy}
                    onClick={() => void act("refund", o)}>Refund + revoke</button>
                : <span className="cm-muted">Refund: owner only</span>)}
            </>}
          />
        ))}

      {settings && (
        <div className="cm-card">
          <SectionHeader title="Cashier settings" />
          <p className="cm-muted">
            Owner-only. Bank account{" "}
            {settings.bankConfigured ? "configured" : "not configured — checkout refuses new orders until it is"}.
            {" "}Moota {settings.mootaConfigured
              ? "connected (automatic confirmation)"
              : "not connected (proof upload + Mark paid still work)"}.
            Credentials are write-only and never shown back.
          </p>
          <div className="cm-field">
            <label>
              <input type="checkbox" checked={settings.bankTransferEnabled}
                onChange={(e) => patchSettings({ bankTransferEnabled: e.target.checked })} />
              {" "}Bank transfer enabled at checkout
            </label>
          </div>
          <div className="cm-form-grid">
            {field("Bank name", "bankName", "BCA")}
            {field("Account number", "bankAccountNumber")}
            {field("Account holder name", "bankAccountName")}
            {field("Cashier alert emails (comma separated)", "alertEmails", "owner@example.com, team@example.com")}
            {field("Site origin for payment email links", "siteOrigin", "https://ilhamsafari.com")}
            {field("Moota API base URL", "apiBase", "https://app.moota.co/api/v2")}
            {secretField("Moota access token", "apiToken")}
            {secretField("Moota webhook secret", "webhookSecret")}
          </div>
          <p className="cm-muted">
            Webhook URL for Moota: <code>/api/payment</code> on this site
            (POST, Signature header verified).
          </p>
          <div className="cm-actions">
            <button type="button" disabled={!!busy} onClick={() => void saveSettings()}>
              {busy === "settings" ? "Saving…" : "Save cashier settings"}
            </button>
            <button type="button" className="cm-ghost" disabled={!!busy}
              onClick={() => void deskCall("test-connection")}>
              {busy === "test-connection" ? "Testing…" : "Test Moota connection"}
            </button>
          </div>
        </div>
      )}
      {permissions && !permissions.canEditSettings && (
        <p className="cm-muted">
          Cashier settings (bank account, Moota, alert emails) are owner-only.
        </p>
      )}
    </div>
  );
}
