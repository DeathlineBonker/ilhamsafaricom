/** Payment dashboard: Moota plug-and-play settings + orders. Secrets write-only. */
import type { PluginAdminExports } from "emdash";
import { apiFetch, parseApiResponse } from "emdash/plugin-utils";
import * as React from "react";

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
@media (min-width:641px) and (max-width:1024px){.pay-root{padding:20px}}.pay-pending{color:#b7791f}.pay-paid{color:#1e8449}.pay-expired{opacity:.55}
`;
interface SettingsData { values: Record<string, string | null>; secretsSet: Record<string, boolean> }
interface Order { id: string; email: string; tier: string; total: number; status: string; method?: string; product_title?: string; created_at: string; paid_at: string | null }
const idr = (n: number) => "Rp" + n.toLocaleString("id-ID");

function PaymentPage() {
  const [loading, setLoading] = React.useState(true);
  const [values, setValues] = React.useState<Record<string, string>>({});
  const [secrets, setSecrets] = React.useState<Record<string, string>>({});
  const [secretsSet, setSecretsSet] = React.useState<Record<string, boolean>>({});
  const [orders, setOrders] = React.useState<Order[]>([]);
  const [msg, setMsg] = React.useState(""); const [err, setErr] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  const loadOrders = async () => {
    const d = await parseApiResponse<{ orders: Order[] }>(
      await apiFetch(ORDERS_API, { method: "POST", body: JSON.stringify({ action: "list" }) }));
    setOrders(d.orders ?? []);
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
  if (loading) return <div className="pay-root"><style>{css}</style><p>Loading payment…</p></div>;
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
      <h1>Payment<span className={`pay-status ${secretsSet.apiToken ? "pay-ok" : "pay-off"}`}>
        {secretsSet.apiToken ? "Moota connected" : "Moota not connected"}</span></h1>
      <p className="pay-muted">Members pick a method at checkout: manual bank transfer (you confirm with
        Mark paid) or, when connected, Moota automatic confirmation. Prices live in
        Community → Plans &amp; Invites (Price IDR).</p>
      <div className="pay-card"><h2>Moota</h2>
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
      <div className="pay-card"><h2>Xendit<span className={`pay-status ${secretsSet.xenditSecretKey ? "pay-ok" : "pay-off"}`}>
        {secretsSet.xenditSecretKey ? "connected" : "not connected"}</span></h2>
        <p className="pay-muted">Register and complete KYC at xendit.co, then paste the keys.
          Test keys (xnd_development_…) work for staging trials. Checkout shows Xendit
          only when both keys are saved.</p>
        {secret("xenditSecretKey", "Xendit secret key")}
        {secret("xenditWebhookToken", "Xendit webhook verification token")}
        <p className="pay-muted">Webhook URL for Xendit (Invoices): <code>/api/payment</code> on this site.</p>
        <div className="pay-row">
          <button className="pay-btn" disabled={busy} onClick={() => void save()}>Save settings</button>
          <button className="pay-btn pay-ghost" disabled={busy} onClick={() => void call("test-xendit")}>Test connection</button>
        </div>
      </div>
      <div className="pay-card"><h2>Mayar<span className={`pay-status ${secretsSet.mayarApiKey ? "pay-ok" : "pay-off"}`}>
        {secretsSet.mayarApiKey ? "connected" : "not connected"}</span></h2>
        <p className="pay-muted">Register and complete KYC at mayar.id, create a Read &amp; Write
          API key at web.mayar.id/api-keys, and invent a long random webhook token.
          Sandbox: key from web.mayar.io + API base https://api.mayar.io/hl/v2.
          Checkout shows Mayar only when key + token are saved.</p>
        {secret("mayarApiKey", "Mayar API key (Read & Write)")}
        {secret("mayarWebhookToken", "Mayar webhook token (invent a long random one)")}
        {field("mayarApiBase", "Mayar API base URL", "https://api.mayar.id/hl/v2")}
        <p className="pay-muted">Webhook URL for Mayar (Integration → Webhook):
          <code>/api/payment?provider=mayar&amp;token=YOUR_TOKEN</code> on this site.</p>
        <div className="pay-row">
          <button className="pay-btn" disabled={busy} onClick={() => void save()}>Save settings</button>
          <button className="pay-btn pay-ghost" disabled={busy} onClick={() => void call("test-mayar")}>Test connection</button>
        </div>
      </div>
      <div className="pay-card"><h2>Stripe<span className={`pay-status ${secretsSet.stripeSecretKey ? "pay-ok" : "pay-off"}`}>
        {secretsSet.stripeSecretKey ? "connected" : "not connected"}</span></h2>
        <p className="pay-muted">Register and complete KYC at stripe.com, then paste the secret key
          (Developers → API keys; sk_test_… works for staging) and add a webhook endpoint
          (Developers → Webhooks) for <code>checkout.session.completed</code>, then paste its
          signing secret (whsec_…). Checkout shows Stripe only when both are saved.
          Charges are in IDR.</p>
        {secret("stripeSecretKey", "Stripe secret key")}
        {secret("stripeWebhookSecret", "Stripe webhook signing secret")}
        <p className="pay-muted">Webhook URL for Stripe: <code>/api/payment</code> on this site.</p>
        <div className="pay-row">
          <button className="pay-btn" disabled={busy} onClick={() => void save()}>Save settings</button>
          <button className="pay-btn pay-ghost" disabled={busy} onClick={() => void call("test-stripe")}>Test connection</button>
        </div>
      </div>
      <div className="pay-card"><h2>SingaPay<span className={`pay-status ${secretsSet.singapayApiKey ? "pay-ok" : "pay-off"}`}>
        {secretsSet.singapayApiKey ? "connected" : "not connected"}</span></h2>
        <p className="pay-muted">Register and complete KYB at singapay.id (sandbox works before
          verification). From Developer Tools → Credentials paste Client ID, API key and
          Client Secret — not the HMAC Validation Key — plus the receiving account ID (ULID).
          Sandbox: API base https://sandbox-payment-b2b.singapay.id with sandbox credentials.
          Checkout shows SingaPay only when all four are saved.</p>
        {field("singapayClientId", "SingaPay Client ID")}
        {secret("singapayApiKey", "SingaPay API key")}
        {secret("singapayClientSecret", "SingaPay Client Secret")}
        {field("singapayAccountId", "SingaPay account ID (ULID)")}
        {field("singapayApiBase", "SingaPay API base URL", "https://payment-b2b.singapay.id")}
        <p className="pay-muted">Webhook URL for SingaPay (transaction notification):
          <code>/api/payment?provider=singapay</code> on this site — register it exactly,
          the path is part of the signature.</p>
        <div className="pay-row">
          <button className="pay-btn" disabled={busy} onClick={() => void save()}>Save settings</button>
          <button className="pay-btn pay-ghost" disabled={busy} onClick={() => void call("test-singapay")}>Test connection</button>
        </div>
      </div>
      <div className="pay-card"><h2>Bank account shown at checkout</h2>
        {field("bankName", "Bank name", "BCA")}
        {field("bankAccountNumber", "Account number")}
        {field("bankAccountName", "Account holder name")}
        <div className="pay-row"><button className="pay-btn" disabled={busy} onClick={() => void save()}>Save bank account</button></div>
      </div>
      {msg && <p className="pay-msg">{msg}</p>}{err && <p className="pay-err">{err}</p>}
      <div className="pay-card"><h2>Orders ({orders.length})</h2>
        {orders.some((o) => o.status === "expired") &&
          <p className="pay-err">Recovery: {orders.filter((o) => o.status === "expired").length} expired
            order(s). Late transfers match automatically for 72h after expiry; if a member
            paid and it still shows expired, verify the transfer and use Mark paid (recovery)
            on that order — do not ask them to pay again.</p>}
        {orders.length === 0 ? <p className="pay-muted">No orders yet.</p> : (
        <div className="pay-table-wrap"><table className="pay-table"><thead><tr>
          <th>Member</th><th>Product</th><th>Method</th><th>Total</th><th>Status</th><th>Created</th><th></th>
        </tr></thead><tbody>
          {orders.map((o) => <tr key={o.id}>
            <td>{o.email || o.id.slice(0, 8)}</td><td>{o.product_title || o.tier}</td><td>{o.method === "manual-bank" ? "Manual bank" : o.method === "xendit" ? "Xendit" : o.method === "mayar" ? "Mayar" : o.method === "stripe" ? "Stripe" : o.method === "singapay" ? "SingaPay" : "Moota"}</td><td>{idr(o.total)}</td>
            <td className={`pay-badge pay-${o.status}`}>{o.status}</td>
            <td>{o.created_at.slice(0, 16).replace("T", " ")}</td>
            <td>{o.status !== "paid" &&
              <button className="pay-btn pay-ghost" disabled={busy}
                onClick={() => void call("mark-paid", o.id)}>
                {o.status === "expired" ? "Mark paid (recovery)" : "Mark paid"}</button>}</td>
          </tr>)}
        </tbody></table></div>)}
      </div>
    </div>
  );
}
export const pages: PluginAdminExports["pages"] = { "/payment": PaymentPage };
