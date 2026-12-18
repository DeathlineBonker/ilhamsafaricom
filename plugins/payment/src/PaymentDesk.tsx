// THE cashier desk, owned by payment (contract payment best
// practice generik §3a). Any host mounts it: community Manage today,
// another plugin tomorrow — the desk does not live in community.
// Host injects transport (call), notify, confirm and dirty tracking;
// authorization is enforced server-side in payment's desk door.
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { formatIdr } from "./format";
const dateTime = (iso: string) => new Date(iso).toLocaleString("en-GB", {
  timeZone: "Asia/Makassar", day: "numeric", month: "short",
  hour: "2-digit", minute: "2-digit" }) + " WITA";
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

export function PaymentDesk({ call, notify, onDirtyChange, isOwner = false, confirm: ask, confirmNode }: PaymentDeskHost) {
  const [orders, setOrders] = useState<DeskOrder[] | null>(null);
  const [permissions, setPermissions] = useState<DeskPermissions | null>(null);
  const [status, setStatus] = useState("");
  const [seller, setSeller] = useState("");
  const [sellers, setSellers] = useState<string[]>([]);
  const [queues, setQueues] = useState<{ stalePending: number; fulfillmentFailed: number; proofWaiting: number } | null>(null);
  const [audit, setAudit] = useState<Record<string, any[]>>({});
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const dialog = confirmNode;
  // Cashier settings (owner only; server refuses staff reads too).
  const [settings, setSettings] = useState<CashierSettings | null>(null);
  const [secrets, setSecrets] = useState({ apiToken: "", webhookSecret: "" });
  const [settingsDirty, setSettingsDirty] = useState(false);
  useEffect(() => { onDirtyChange(settingsDirty); }, [settingsDirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  const load = useCallback(async (nextStatus = status, nextSearch = search, nextSeller = seller) => {
    const data = await call<{ orders: DeskOrder[]; permissions: DeskPermissions;
      sellers?: string[]; queues?: typeof queues }>(
      "payment-desk", {
        action: "list",
        ...(nextStatus ? { status: nextStatus } : {}),
        ...(nextSeller ? { seller: nextSeller } : {}),
        ...(nextSearch.trim() ? { search: nextSearch.trim() } : {}),
      });
    setError("");
    setOrders(data.orders);
    setPermissions(data.permissions);
    if (data.sellers) setSellers(data.sellers);
    if (data.queues) setQueues(data.queues);
    return data.permissions;
  }, [status, search, seller]);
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
      const data = await call<{ audit: any[] }>("payment-desk", { action: "audit", id: order.id });
      setAudit({ ...audit, [order.id]: data.audit ?? [] });
    } catch (e) { setError(e instanceof Error ? e.message : "Audit failed."); }
  };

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
        body: order.method === "unselected"
          ? `The buyer never chose a payment method. Only confirm if you verified a transfer of ${money(order)} in the bank account yourself. This fulfills the product and emails the buyer a receipt.`
          : `Confirm payment received for ${money(order)}${order.proof_url ? " and proof checked" : ""}? This fulfills the product and emails the buyer a receipt.`,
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

  if (orders === null) return <p className="cm-muted">Loading payment desk…</p>;
  const canRefund = permissions?.canRefund ?? isOwner;
  return (
    <div>
      {dialog}
      <div className="cm-row-head"><h3>Payment</h3>        <button type="button" className="cm-ghost" disabled={!!busy}
          onClick={() => void deskCall("check")}>
          {busy === "check" ? "Checking…" : "Check payments"}
        </button></div>
      <p className="cm-muted">
        One central cashier for every seller. Buyers pay by bank transfer —
        one method, exact total with a unique code.
        Mark paid, reject proof, cancel and retry are team actions; refund is
        owner-only and the money is always sent back manually.
      </p>
      {error && <p className="cm-error">{error}</p>}
      {queues && (queues.proofWaiting > 0 || queues.stalePending > 0 || queues.fulfillmentFailed > 0) && (
        <p className="cm-muted" role="status">
          Reconciliation queue: {queues.proofWaiting} proof waiting ·{" "}
          {queues.stalePending} stale pending/expired ·{" "}
          {queues.fulfillmentFailed} fulfillment failed.
        </p>
      )}
      <div className="cm-filters">
        <select aria-label="Filter by status" value={status}
          onChange={(e) => { setStatus(e.target.value); reload(e.target.value, search); }}>
          {STATUSES.map((s) => (
            <option key={s} value={s}>{s === "" ? "All statuses" : s}</option>
          ))}
        </select>
        <select aria-label="Filter by seller" value={seller}
          onChange={(e) => { setSeller(e.target.value); reload(status, search, e.target.value); }}>
          <option value="">All sellers</option>
          {sellers.map((x) => <option key={x} value={x}>{x}</option>)}
        </select>
        <input aria-label="Search orders" placeholder="Search buyer, email, product, order id…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") reload(status, search); }} />
        <button type="button" className="cm-ghost" disabled={!!busy}
          onClick={() => reload()}>Search</button>
      </div>
      {orders.length === 0
        ? <p className="cm-muted">No orders match.</p>
        : orders.map((o) => (
          <div key={o.id} className="cm-card">
            <p><strong>{o.buyer_name || o.email || o.id.slice(0, 8)} · {money(o)}</strong>{" "}
              <span className="cm-badge">{o.status}</span>
              {o.fulfillment_status === "failed" && <span className="cm-badge">fulfillment failed</span>}
              {" "}<span className="cm-muted">seller: {o.source_plugin}</span></p>
            <p className="cm-muted">
              {o.product_title || o.product_ref || "Purchase"}
              {o.email && o.buyer_name ? ` · ${o.email}` : ""}
              {" · "}{o.method === "unselected" ? "method not chosen"
                : o.method !== "bank-transfer" ? `${o.method} (legacy hosted, dormant)`
                : o.provider === "moota" ? "bank transfer (auto-verification)" : "bank transfer (manual)"}
              {" · order "}{dateTime(o.created_at)}
              {o.claimed_at ? ` · proof submitted ${dateTime(o.claimed_at)}` : ""}
              {o.fulfillment_error ? ` · ${o.fulfillment_error}` : ""}
              {o.proof_url && <>{" · "}<a href={o.proof_url} target="_blank" rel="noreferrer">View proof</a></>}
            </p>
            {(o.status === "pending" || o.status === "expired")
              && o.method === "unselected" && (
              <p className="cm-muted">
                Method not chosen — mark paid only if you verified the
                transfer in the bank account (late-transfer recovery).
              </p>)}
            <div className="cm-actions">
              {(o.status === "pending" || o.status === "expired") &&
                <button type="button" disabled={!!busy}
                  onClick={() => void act("mark-paid", o)}>
                  {o.status === "expired" || o.method === "unselected"
                    ? "Mark paid (recovery)" : "Mark paid"}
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
              <button type="button" className="cm-ghost" onClick={() => void toggleAudit(o)}>
                {audit[o.id] ? "Hide audit" : "Audit"}
              </button>
            </div>
            {audit[o.id] && (
              <ul className="cm-muted">
                {audit[o.id].length === 0 ? <li>No audit entries.</li>
                  : audit[o.id].map((a: any, i: number) => (
                    <li key={i}>{dateTime(a.created_at)} · {a.actor} · {a.action}{a.detail ? ` — ${a.detail}` : ""}</li>))}
              </ul>
            )}
          </div>
        ))}

      {settings && (
        <div className="cm-card">
          <h3>Cashier settings</h3>
          <p className="cm-muted">
            Owner-only. Bank account{" "}
            {settings.bankConfigured ? "configured" : "not configured — checkout refuses new orders until it is"}.
            {" "}Moota {settings.mootaConfigured
              ? "connected (automatic confirmation)"
              : settings.secretsSet.apiToken
                ? "token saved but webhook secret missing — polling check works, webhook will be refused until the secret is saved"
                : settings.secretsSet.webhookSecret
                  ? "webhook secret saved but access token missing — webhook can confirm, polling check cannot"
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
            Webhook URL to paste into Moota:{" "}
            <code>{typeof window !== "undefined" ? window.location.origin : ""}/api/payment</code>{" "}
            (POST, Signature header verified against the webhook secret
            above — the same secret must be set in Moota).
          </p>
          <div className="cm-actions">
            <button type="button" disabled={!!busy} onClick={() => void saveSettings()}>
              {busy === "settings" ? "Saving…" : "Save cashier settings"}
            </button>
            <button type="button" className="cm-ghost"
              disabled={!!busy || settingsDirty
                || !!secrets.apiToken.trim() || !!secrets.webhookSecret.trim()}
              title={settingsDirty || secrets.apiToken.trim() || secrets.webhookSecret.trim()
                ? "Save cashier settings first — the test checks the saved token, not unsaved edits"
                : undefined}
              onClick={() => void deskCall("test-connection")}>
              {busy === "test-connection" ? "Testing…"
                : settingsDirty || secrets.apiToken.trim() || secrets.webhookSecret.trim()
                  ? "Save first, then test Moota"
                  : "Test Moota connection"}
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
