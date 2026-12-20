/**
 * Mailketing dashboard: credentials + test email.
 * Token is a `secret` setting: encrypted at rest, never returned here.
 * Self-contained styling, same language as the Community dashboard.
 */
import type { PluginAdminExports } from "emdash";
import { apiFetch, parseApiResponse } from "emdash/plugin-utils";
import * as React from "react";
import pluginAdminCss from "../../../src/styles/plugin-admin.css?raw";
import { siteConfig } from "../../../site.config";

const SETTINGS_API = "/_emdash/api/admin/plugins/mailketing/settings";
const TEST_API = "/api/mailketing-settings";

interface SettingsData {
  values: { fromEmail?: string | null; fromName?: string | null };
  secretsSet: { apiToken?: boolean };
}

const css = `
.mk-root{max-width:720px;margin:0 auto;padding:24px}
.mk-root h1{font-size:22px;margin:0 0 4px}
.mk-muted{opacity:.65;font-size:13px}
.mk-card{border:1px solid rgba(127,127,127,.3);border-radius:12px;padding:20px;margin-top:16px}
.mk-card h2{font-size:16px;margin:0 0 4px}
.mk-status{display:inline-block;font-size:12px;font-weight:700;padding:3px 10px;border-radius:999px;margin-left:8px;vertical-align:middle}
.mk-status--ok{background:rgba(30,132,73,.15);color:#1e8449}
.mk-status--off{background:rgba(192,57,43,.12);color:#c0392b}
.mk-status--warn{background:rgba(183,121,31,.15);color:#b7791f}
.mk-root label{display:block;font-size:13px;font-weight:600;margin:16px 0 4px}
.mk-root input{width:100%;box-sizing:border-box;padding:10px 12px;border-radius:8px;border:1px solid rgba(127,127,127,.45);background:transparent;color:inherit;font:inherit}
.mk-row{display:flex;gap:10px;align-items:center;margin-top:18px;flex-wrap:wrap}
.mk-btn{padding:9px 20px;border-radius:8px;border:0;cursor:pointer;font-weight:700;font:inherit;background:#1c1a18;color:#fbf9f5}
.mk-btn:disabled{opacity:.45;cursor:default}
.mk-btn--ghost{background:transparent;color:inherit;border:1px solid rgba(127,127,127,.45)}
.mk-ok{color:#1e8449;font-size:13px;font-weight:600}
.mk-error{color:#c0392b;font-size:13px;margin-top:12px}
.mk-token{display:flex;gap:8px}
.mk-token input{flex:1}
` + pluginAdminCss;

function MailketingSettingsPage() {
  const [loading, setLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState("");
  const [apiToken, setApiToken] = React.useState("");
  const [showToken, setShowToken] = React.useState(false);
  const [tokenSet, setTokenSet] = React.useState(false);
  const [fromEmail, setFromEmail] = React.useState("");
  const [fromName, setFromName] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  const [saved, setSaved] = React.useState(false);
  const [saveError, setSaveError] = React.useState("");
  const [testTo, setTestTo] = React.useState("");
  const [testing, setTesting] = React.useState(false);
  const [testResult, setTestResult] = React.useState("");
  const [testError, setTestError] = React.useState("");
  // Honest status: a saved token proves nothing. Only a test email that
  // travelled the EmDash pipeline (same door as the outboxes) proves
  // provider selection + credentials + transport together.
  const [pipelineProven, setPipelineProven] = React.useState(false);

  React.useEffect(() => {
    void (async () => {
      try {
        const data = await parseApiResponse<SettingsData>(await apiFetch(SETTINGS_API));
        setFromEmail(data.values.fromEmail ?? "");
        setFromName(data.values.fromName ?? "");
        setTokenSet(data.secretsSet.apiToken ?? false);
      } catch (e) {
        setLoadError(e instanceof Error ? e.message : "Could not load settings.");
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const save = async () => {
    setSaving(true); setSaved(false); setSaveError("");
    const values: Record<string, string> = {
      fromEmail: fromEmail.trim(),
      fromName: fromName.trim(),
    };
    if (apiToken.trim()) values.apiToken = apiToken.trim();
    try {
      const data = await parseApiResponse<SettingsData>(
        await apiFetch(SETTINGS_API, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ values }),
        }),
      );
      setTokenSet(data.secretsSet.apiToken ?? false);
      setApiToken("");
      setSaved(true);
      setPipelineProven(false);
    } catch (e) {
      setSaveError(e instanceof Error ? e.message : "Could not save. Try again.");
    } finally {
      setSaving(false);
    }
  };

  const sendTest = async () => {
    setTesting(true); setTestResult(""); setTestError("");
    try {
      const data = await parseApiResponse<{ messageId?: string | null; via?: string }>(
        await apiFetch(TEST_API, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ to: testTo.trim() }),
        }),
      );
      setPipelineProven(data.via === "pipeline");
      setTestResult(`Sent to ${testTo.trim()} via the email pipeline${data.messageId ? ` (ID: ${data.messageId})` : ""}`);
    } catch (e) {
      setPipelineProven(false);
      setTestError(e instanceof Error ? e.message : "Could not send. Check the token and sender.");
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="mk-root">
      <style>{css}</style>
      <h1>
        Mailketing
        <span className={`mk-status ${pipelineProven ? "mk-status--ok" : tokenSet ? "mk-status--warn" : "mk-status--off"}`}>
          {pipelineProven ? "Pipeline proven ✓" : tokenSet ? "Credentials saved — not yet proven" : "Not configured"}
        </span>
      </h1>
      <p className="mk-muted">Transactional email through Mailketing. Paste credentials once.</p>

      {loading && <p className="mk-muted">Loading…</p>}
      {loadError && <p className="mk-error">{loadError}</p>}

      {!loading && !loadError && (
        <div className="mk-card">
          <h2>Credentials</h2>
          <p className="mk-muted">Mailketing dashboard → Settings → API Email. Sender domain must be verified there.</p>
          <label htmlFor="mk-token">API token</label>
          <div className="mk-token">
            <input
              id="mk-token"
              type={showToken ? "text" : "password"}
              value={apiToken}
              placeholder={tokenSet ? "Token saved — paste a new one to replace it" : "Paste API token"}
              autoComplete="off"
              onChange={(e) => { setApiToken(e.target.value); setSaved(false); }}
            />
            <button type="button" className="mk-btn mk-btn--ghost" onClick={() => setShowToken(!showToken)}>
              {showToken ? "Hide" : "Show"}
            </button>
          </div>
          <label htmlFor="mk-from">From email</label>
          <input id="mk-from" type="email" value={fromEmail} placeholder={siteConfig.mailFromEmail}
            onChange={(e) => { setFromEmail(e.target.value); setSaved(false); }} />
          <label htmlFor="mk-name">From name</label>
          <input id="mk-name" value={fromName} placeholder={siteConfig.mailFromName}
            onChange={(e) => { setFromName(e.target.value); setSaved(false); }} />
          <div className="mk-row">
            <button type="button" className="mk-btn" disabled={saving} onClick={() => void save()}>
              {saving ? "Saving…" : "Save"}
            </button>
            {saved && <span className="mk-ok">Saved ✓</span>}
          </div>
          {saveError && <p className="mk-error">{saveError}</p>}
        </div>
      )}

      <div className="mk-card">
        <h2>Test email</h2>
        <p className="mk-muted">Sends through the EmDash email pipeline — the same door the community and payment outboxes use. Success proves the provider is selected in Settings → Email and the credentials work; a saved token alone proves neither.</p>
        <label htmlFor="mk-to">Recipient</label>
        <input id="mk-to" type="email" value={testTo} placeholder="you@example.com"
          onChange={(e) => setTestTo(e.target.value)} />
        <div className="mk-row">
          <button type="button" className="mk-btn" disabled={testing || !testTo.trim()} onClick={() => void sendTest()}>
            {testing ? "Sending…" : "Send test email"}
          </button>
          {testResult && <span className="mk-ok">{testResult}</span>}
        </div>
        {testError && <p className="mk-error">{testError}</p>}
      </div>
    </div>
  );
}

export const pages: PluginAdminExports["pages"] = {
  "/settings": MailketingSettingsPage,
};
