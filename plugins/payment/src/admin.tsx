/** Payment dashboard: provider settings + orders for every seller.
 *  Secrets write-only. Payment-owned formatting and skin only — no
 *  selling-plugin or site CSS imports, so the cashier stands alone. */
import type { PluginAdminExports } from "emdash";
import { apiFetch, parseApiResponse } from "emdash/plugin-utils";
import * as React from "react";
import { dateTime, formatIdr, fullDateTime } from "./format";

const SETTINGS_API = "/_emdash/api/admin/plugins/payment/settings";
const ORDERS_API = "/_emdash/api/plugins/payment/orders";
const css = `
.pay-root{max-width:860px;margin:0 auto;padding:24px;box-sizing:border-box}
.pay-root *{box-sizing:border-box}
.pay-root code{overflow-wrap:anywhere}
.pay-root h1{font-size:22px;margin:0 0 4px}.pay-muted{opacity:.65;font-size:13px}
.pay-card{border:1px solid rgba(127,127,127,.3);border-radius:12px;padding:20px;margin-top:16px}
.pay-card h2{font-size:16px;margin:0 0 4px}
.pay-status{display:inline-block;font-size:12px;font-weight:700;padding:3px 10px;border-radius:999px;margin-left:8px}
.pay-ok{background:rgba(30,132,73,.15);color:#1e8449}.pay-off{background:rgba(192,57,43,.12);color:#c0392b}
.pay-root label{display:block;font-size:13px;font-weight:600;margin:14px 0 4px}
.pay-root input{width:100%;min-height:44px;padding:10px 12px;border-radius:8px;border:1px solid rgba(127,127,127,.45);background:transparent;color:inherit;font:inherit}
.pay-row{display:flex;gap:10px;align-items:center;margin-top:16px;flex-wrap:wrap}
.pay-btn{min-height:44px;padding:9px 18px;border-radius:8px;border:0;cursor:pointer;font-weight:700;font:inherit;background:#1c1a18;color:#fbf9f5}
.pay-btn:disabled{opacity:.45}.pay-ghost{background:transparent;color:inherit;border:1px solid rgba(127,127,127,.45)}
.pay-msg{font-size:13px;font-weight:600}.pay-err{color:#c0392b;font-size:13px}
.pay-table-wrap{overflow-x:auto}.pay-table{width:100%;min-width:560px;border-collapse:collapse;font-size:13px;margin-top:10px}
.pay-table th,.pay-table td{text-align:left;padding:8px 6px;border-bottom:1px solid rgba(127,127,127,.2)}
.pay-badge{font-weight:700}
.pay-table-wrap{-webkit-overflow-scrolling:touch}
.pay-root select{min-height:44px;padding:10px 12px;border-radius:8px;border:1px solid rgba(127,127,127,.45);background:transparent;color:inherit;font:inherit}
.pay-filters{display:flex;gap:10px;flex-wrap:wrap;margin-top:12px}
.pay-filters select{flex:0 1 220px}.pay-filters input{flex:1 1 220px;width:auto}
.pay-audit{font-size:12px;line-height:1.7}
.pay-audit li{overflow-wrap:anywhere}
.pay-note{opacity:.75;font-size:12px}
@media (max-width:640px){
  .pay-root{padding:16px 12px}
  .pay-card{padding:16px 14px;border-radius:10px}
  .pay-root h1{font-size:20px;line-height:1.35}
  .pay-status{margin-left:0;margin-top:6px}
  .pay-root input{font-size:16px}
  .pay-row{gap:8px}
  .pay-row .pay-btn{flex:1 1 140px}
  .pay-table td .pay-btn{min-height:44px;white-space:nowrap}
}
@media (min-width:641px) and (max-width:1024px){.pay-root{padding:20px}}
@media (max-width:1024px){
  .pay-table-wrap{overflow:visible}
  .pay-table{display:block;min-width:0;width:100%}
  .pay-table thead{display:none}
  .pay-table tbody{display:grid;gap:12px}
  .pay-table tbody tr{display:block;border:1px solid rgba(127,127,127,.3);border-radius:12px;padding:12px 14px}
  .pay-table td{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:7px 0;border-bottom:1px solid rgba(127,127,127,.2);text-align:right;overflow-wrap:anywhere;min-width:0}
  .pay-table td::before{content:attr(data-label);font-size:12px;font-weight:650;opacity:.65;text-align:left;flex:none}
  .pay-table td[data-label=""]::before{content:none}
  .pay-table td:last-child{border-bottom:0;padding-bottom:0;justify-content:flex-end}
  .pay-table td[colspan]{display:block;text-align:left}
  .pay-actions{justify-content:flex-end}
}.pay-pending{color:#b7791f}.pay-paid{color:#1e8449}.pay-expired{opacity:.55}.pay-cancelled{opacity:.55}.pay-refunded{color:#7d3c98}.pay-ful-done{color:#1e8449}.pay-ful-failed{color:#c0392b}.pay-ful-pending{color:#b7791f}.pay-sub{display:block;opacity:.65;font-size:12px;overflow-wrap:anywhere}.pay-actions{display:flex;gap:6px;flex-wrap:wrap}
`;
interface SettingsData { values: Record<string, string | null>; secretsSet: Record<string, boolean> }
interface AuditEntry {
  id?: string; action: string; actor?: string; detail?: string;
  amount_idr?: number | null; total?: number | null; method?: string | null;
  created_at: string;
}
interface Order {
  id: string; email: string; buyer_name?: string;
  total: number; currency?: string; status: string; method?: string; provider?: string;
  source_plugin?: string; product_ref?: string; product_title?: string;
  fulfillment_status?: string; fulfillment_error?: string | null;
  created_at: string; paid_at: string | null; proof_url?: string | null; claimed_at?: string | null;
  audit?: AuditEntry[]; audit_log?: AuditEntry[];
}
/** Server-reported authority for this admin, when the orders route
 *  sends it. Decisions: mark-paid/reject-proof/cancel/retry are team
 *  (operational) actions; refund is owner-only. The server enforces
 *  this regardless of what the UI shows. */
interface Permissions { canMarkPaid?: boolean; canRefund?: boolean; isOwner?: boolean }
const money = (o: Order) => (!o.currency || o.currency === "IDR")
  ? formatIdr(o.total)
  : `${o.currency} ${o.total.toLocaleString("id-ID")}`;

function PaymentPage() {
  const [loading, setLoading] = React.useState(true);
  const [values, setValues] = React.useState<Record<string, string>>({});
  const [secrets, setSecrets] = React.useState<Record<string, string>>({});
  const [secretsSet, setSecretsSet] = React.useState<Record<string, boolean>>({});
  const [orders, setOrders] = React.useState<Order[]>([]);
  const [msg, setMsg] = React.useState(""); const [err, setErr] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [sourceFilter, setSourceFilter] = React.useState("");
  const [search, setSearch] = React.useState("");
  const [permissions, setPermissions] = React.useState<Permissions>({});
  const [auditByOrder, setAuditByOrder] = React.useState<Record<string, AuditEntry[] | "unavailable">>({});
  const [openAudit, setOpenAudit] = React.useState("");
  const [knownSources, setKnownSources] = React.useState<string[]>([]);

  const loadOrders = async (source = sourceFilter, term = search) => {
    // Server-side filter/search (orders route supports source_plugin +
    // search); client narrowing below keeps typing instant.
    const d = await parseApiResponse<any>(
      await apiFetch(ORDERS_API, { method: "POST", body: JSON.stringify({
        action: "list",
        ...(source ? { source_plugin: source } : {}),
        ...(term.trim() ? { search: term.trim() } : {}),
      }) }));
    setOrders(d.orders ?? []);
    setKnownSources((prev) => [...new Set([...prev,
      ...(d.orders ?? []).map((o: Order) => o.source_plugin || "unknown")])].sort());
    const perm = d.permissions ?? d.actor ?? {};
    setPermissions({
      canMarkPaid: perm.canMarkPaid ?? perm.can_mark_paid ?? d.can_mark_paid,
      canRefund: perm.canRefund ?? perm.can_refund ?? d.can_refund,
      isOwner: perm.isOwner ?? perm.is_owner ?? d.is_owner,
    });
  };
  const firstFilter = React.useRef(true);
  React.useEffect(() => {
    if (firstFilter.current) { firstFilter.current = false; return; }
    const t = setTimeout(() => { void loadOrders().catch(() => {}); }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceFilter, search]);
  const toggleAudit = async (o: Order) => {
    if (openAudit === o.id) { setOpenAudit(""); return; }
    setOpenAudit(o.id);
    const inline = o.audit ?? o.audit_log;
    if (inline) { setAuditByOrder({ ...auditByOrder, [o.id]: inline }); return; }
    if (auditByOrder[o.id]) return;
    try {
      const d = await parseApiResponse<any>(await apiFetch(ORDERS_API, {
        method: "POST", body: JSON.stringify({ action: "audit", id: o.id }) }));
      const rows = d.audit ?? d.audit_log ?? d.entries;
      setAuditByOrder((prev) => ({ ...prev, [o.id]: Array.isArray(rows) ? rows : "unavailable" }));
    } catch {
      setAuditByOrder((prev) => ({ ...prev, [o.id]: "unavailable" }));
    }
  };
  React.useEffect(() => { void (async () => {
    try {
      const d = await parseApiResponse<SettingsData>(await apiFetch(SETTINGS_API));
      setValues(Object.fromEntries(Object.entries(d.values).map(([k, v]) => [k, v ?? ""])));
      setSecretsSet(d.secretsSet ?? {});
      await loadOrders();
    } catch (e) { setErr(e instanceof Error ? e.message : "Could not load."); }
    finally { setLoading(false); }
  })(); }, []);

  const call = async (action: string, id?: string) => {
    setBusy(true); setMsg(""); setErr("");
    try {
      const d = await parseApiResponse<any>(await apiFetch(ORDERS_API, {
        method: "POST", body: JSON.stringify({ action, id }) }));
      setMsg(d.message ?? "Done."); await loadOrders();
    } catch (e) { setErr(e instanceof Error ? e.message : "Failed."); }
    finally { setBusy(false); }
  };
  const save = async () => {
    setBusy(true); setMsg(""); setErr("");
    const body: Record<string, string> = { ...values };
    for (const [k, v] of Object.entries(secrets)) if (v.trim()) body[k] = v.trim();
    try {
      const d = await parseApiResponse<SettingsData>(await apiFetch(SETTINGS_API, {
        method: "PUT", body: JSON.stringify({ values: body }) }));
      setSecretsSet(d.secretsSet ?? {}); setSecrets({}); setMsg("Settings saved.");
    } catch (e) { setErr(e instanceof Error ? e.message : "Save failed."); }
    finally { setBusy(false); }
  };
  // "Connected" means the COMPLETE configuration checkout needs, not
  // one saved secret: a half-configured provider must read incomplete.
  const badge = (parts: [string, boolean][]) => {
    const missing = parts.filter(([, ok]) => !ok).map(([label]) => label);
    if (missing.length === 0)
      return <span className="pay-status pay-ok">connected</span>;
    if (missing.length === parts.length)
      return <span className="pay-status pay-off">not connected</span>;
    return <span className="pay-status pay-off">incomplete — missing {missing.join(", ")}</span>;
  };
  const bankConfigured = !!(values.bankName?.trim() && values.bankAccountNumber?.trim() && values.bankAccountName?.trim());
  if (loading) return <div className="pay-root"><style>{css}</style><p>Loading payment…</p></div>;
  const q = search.trim().toLowerCase();
  const filteredOrders = orders.filter((o) =>
    (!sourceFilter || (o.source_plugin || "unknown") === sourceFilter) &&
    (!q || [o.id, o.email, o.buyer_name, o.product_title, o.product_ref, o.source_plugin, o.status, o.method]
      .some((v) => (v ?? "").toLowerCase().includes(q))));
  const field = (key: string, label: string, ph = "") => (
    <><label>{label}</label>
    <input value={values[key] ?? ""} placeholder={ph}
      onChange={(e) => setValues({ ...values, [key]: e.target.value })} /></>
  );
  const secret = (key: string, label: string) => (
    <><label>{label}{secretsSet[key] ? " (saved — leave blank to keep)" : ""}</label>
    <input type="password" value={secrets[key] ?? ""} autoComplete="off"
      placeholder={secretsSet[key] ? "••••••••" : ""}
      onChange={(e) => setSecrets({ ...secrets, [key]: e.target.value })} /></>
  );
  return (
    <div className="pay-root"><style>{css}</style>
      <h1>Payment{badge([["Moota token", !!secretsSet.apiToken],
        ["Moota webhook secret", !!secretsSet.webhookSecret],
        ["bank account", bankConfigured]])}</h1>
      <p className="pay-muted">Buyers pay by bank transfer — one method, exact total with a
        unique code. Confirmation is automatic via Moota when connected, with proof
        upload + Mark paid as the always-available fallback. Products and prices live
        in the selling plugin; payment only collects and confirms.</p>
      <div className="pay-card"><h2>Checkout method</h2>
        <p className="pay-muted">The one method buyers see. It needs the bank account below;
          Moota (optional) only changes confirmation to automatic. Disabling hides it
          at checkout without deleting any settings.</p>
        {(() => {
          // Legacy disabled prefs (manual-bank/moota) map onto the one
          // bank-transfer door, same as the server.
          const disabled = (values.disabledMethods ?? "").split(",").map((x) => x.trim())
            .some((x) => ["bank-transfer", "manual-bank", "moota"].includes(x));
          return (<div className="pay-row">
            <label style={{ flex: 1 }}><input type="checkbox" style={{ width: "auto", minHeight: 0 }}
              checked={!disabled}
              onChange={(e) => setValues({ ...values,
                disabledMethods: e.target.checked ? "" : "bank-transfer" })} /> Bank transfer</label>
          </div>);
        })()}
        <div className="pay-row"><button className="pay-btn" disabled={busy} onClick={() => void save()}>Save method</button></div>
      </div>
      <div className="pay-card"><h2>Bank account shown at checkout{badge([["bank name", !!values.bankName?.trim()],
        ["account number", !!values.bankAccountNumber?.trim()],
        ["account holder", !!values.bankAccountName?.trim()]])}</h2>
        {field("bankName", "Bank name", "BCA")}
        {field("bankAccountNumber", "Account number")}
        {field("bankAccountName", "Account holder name")}
        <div className="pay-row"><button className="pay-btn" disabled={busy} onClick={() => void save()}>Save bank account</button></div>
      </div>
      <div className="pay-card"><h2>Moota (auto-verification)</h2>
        <p className="pay-muted">Optional. When connected, bank transfers are matched
          automatically by their exact total (unique code). Buyers can always upload
          proof instead, and the team can Mark paid.</p>
        {secret("apiToken", "Moota access token")}
        {secret("webhookSecret", "Moota webhook secret")}
        {field("apiBase", "Moota API base URL", "https://app.moota.co/api/v2")}
        <p className="pay-muted">Webhook URL for Moota: <code>/api/payment</code> on this site
          (POST, Signature header verified).</p>
        <div className="pay-row">
          <button className="pay-btn" disabled={busy} onClick={() => void save()}>Save settings</button>
          <button className="pay-btn pay-ghost" disabled={busy} onClick={() => void call("test")}>Test connection</button>
          <button className="pay-btn pay-ghost" disabled={busy} onClick={() => void call("check")}>Check payments</button>
        </div>
      </div>
      {msg && <p className="pay-msg">{msg}</p>}{err && <p className="pay-err">{err}</p>}
      <div className="pay-card"><h2>Orders ({orders.length})</h2>
        <p className="pay-muted">One cashier desk for every seller plugin.
          Mark paid, reject proof, cancel and retry fulfillment are team
          actions. Refund is owner-only, and the money is always sent back
          manually — no provider returns it automatically.</p>
        <div className="pay-filters">
          <select aria-label="Filter by seller plugin" value={sourceFilter}
            onChange={(e) => setSourceFilter(e.target.value)}>
            <option value="">All seller plugins</option>
            {knownSources.map((src) => <option key={src} value={src}>{src}</option>)}
          </select>
          <input aria-label="Search orders" placeholder="Search buyer, email, product, order id…"
            value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
        {orders.some((o) => o.status === "expired") &&
          <p className="pay-err">Recovery: {orders.filter((o) => o.status === "expired").length} expired
            order(s). Late transfers match automatically for 72h after expiry; if a buyer
            paid and it still shows expired, verify the transfer and use Mark paid (recovery)
            on that order — do not ask them to pay again.</p>}
        {orders.length === 0 ? <p className="pay-muted">No orders yet.</p> :
         filteredOrders.length === 0 ? <p className="pay-muted">No orders match this filter/search.</p> : (
        <div className="pay-table-wrap"><table className="pay-table"><thead><tr>
          <th>Buyer</th><th>Source / Product</th><th>Method</th><th>Total</th><th>Status</th><th>Fulfillment</th><th>Created</th><th></th>
        </tr></thead><tbody>
          {filteredOrders.map((o) => <React.Fragment key={o.id}><tr>
            <td data-label="Buyer">{o.buyer_name || o.email || o.id.slice(0, 8)}
              {o.buyer_name && o.email && <span className="pay-sub">{o.email}</span>}</td>
            <td data-label="Source / Product">{o.product_title || o.product_ref || "Purchase"}
              <span className="pay-sub">{o.source_plugin || "unknown seller"}{o.product_ref ? ` · ${o.product_ref}` : ""}</span></td>
            <td data-label="Method">{["bank-transfer", "manual-bank", "moota"].includes(o.method ?? "")
              ? <>Bank transfer<span className="pay-sub">{(o.provider === "moota" || o.method === "moota")
                  ? "auto-verification (Moota)" : "manual confirmation"}</span></>
              : o.method === "xendit" ? "Xendit" : o.method === "mayar" ? "Mayar" : o.method === "stripe" ? "Stripe" : o.method === "singapay" ? "SingaPay" : "Not chosen"}</td>
            <td data-label="Total">{money(o)}</td>
            <td data-label="Status" className={`pay-badge pay-${o.status}`}>{o.status}
              {o.claimed_at && <span className="pay-sub">Buyer claimed paid</span>}
              {o.proof_url && <span className="pay-sub"><a href={o.proof_url} target="_blank" rel="noreferrer">View proof</a></span>}
            </td>
            <td data-label="Fulfillment">
              <span className={`pay-badge pay-ful-${o.fulfillment_status ?? "pending"}`}>
                {o.fulfillment_status ?? "pending"}</span>
              {o.fulfillment_status === "failed" && o.fulfillment_error &&
                <span className="pay-sub">{o.fulfillment_error}</span>}
            </td>
            <td data-label="Created">{dateTime(o.created_at)}</td>
            <td data-label=""><div className="pay-actions">
              {(o.status === "pending" || o.status === "expired") && o.method && o.method !== "unselected" &&
                (permissions.canMarkPaid === false
                  ? <span className="pay-note">Mark paid: team only</span>
                  : <button className="pay-btn pay-ghost" disabled={busy}
                      onClick={() => { if (window.confirm(`Confirm payment received for ${money(o)}${o.proof_url ? " and proof checked" : ""}? This fulfills the seller's product and emails the buyer a receipt.`))
                        void call("mark-paid", o.id); }}>
                      {o.status === "expired" ? "Mark paid (recovery)" : "Mark paid"}</button>)}
              {(o.status === "pending" || o.status === "expired") && (!o.method || o.method === "unselected") &&
                <span className="pay-note">Buyer has not chosen a payment method yet</span>}
              {o.status === "pending" &&
                <button className="pay-btn pay-ghost" disabled={busy}
                  onClick={() => { if (window.confirm("Cancel this pending order? The buyer will need a new order to pay."))
                    void call("cancel", o.id); }}>Cancel</button>}
              {o.status === "paid" && (o.fulfillment_status === "failed" || o.fulfillment_status === "pending") &&
                <button className="pay-btn pay-ghost" disabled={busy}
                  onClick={() => void call("retry-fulfillment", o.id)}>
                  {o.fulfillment_status === "pending" ? "Retry fulfillment (pending)" : "Retry fulfillment"}</button>}
              {o.proof_url && (o.status === "pending" || o.status === "expired") &&
                <button className="pay-btn pay-ghost" disabled={busy}
                  onClick={() => { if (window.confirm("Reject this proof? The buyer is emailed and can upload a new proof. The order stays open."))
                    void call("reject-proof", o.id); }}>Reject proof</button>}
              {o.status === "paid" &&
                (permissions.canRefund === false
                  ? <span className="pay-note">Refund: owner only</span>
                  : <button className="pay-btn pay-ghost" disabled={busy}
                      onClick={() => { if (window.confirm("Refund this order (owner only)? Access granted by it is revoked and the buyer emailed. The money is NOT returned automatically by the provider — you must send it back to the buyer manually yourself."))
                        void call("refund", o.id); }}>Refund + revoke (manual money back)</button>)}
              <button className="pay-btn pay-ghost" disabled={busy}
                onClick={() => void toggleAudit(o)}>
                {openAudit === o.id ? "Hide audit" : "Audit log"}</button>
            </div></td>
          </tr>
          {openAudit === o.id && <tr><td colSpan={8}>
            {(() => { const rows = auditByOrder[o.id] ?? o.audit ?? o.audit_log;
              if (!rows) return <p className="pay-muted">Loading audit log…</p>;
              if (rows === "unavailable") return <p className="pay-muted">Audit log is recorded for every money transition, but the orders route did not return it for this order yet.</p>;
              if (rows.length === 0) return <p className="pay-muted">No audit entries for this order.</p>;
              return <ul className="pay-audit">{rows.map((a, i) => <li key={a.id ?? i}>
                <strong>{a.action}</strong> · {fullDateTime(a.created_at)}
                {a.actor ? ` · by ${a.actor}` : ""}
                {a.method ? ` · ${a.method}` : ""}
                {a.total != null ? ` · ${formatIdr(a.total)}` : ""}
                {a.detail ? <span className="pay-sub">{a.detail}</span> : null}
              </li>)}</ul>; })()}
          </td></tr>}
          </React.Fragment>)}
        </tbody></table></div>)}
      </div>
    </div>
  );
}
export const pages: PluginAdminExports["pages"] = { "/payment": PaymentPage };
