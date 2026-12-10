/**
 * Mailketing Plugin — Admin page.
 *
 * Settings form (API token + sender) backed by EmDash's built-in plugin
 * settings API, plus a test-email sender. The API token is a `secret`
 * setting: encrypted at rest, never returned to the browser. This page only
 * learns whether one is set (`secretsSet.apiToken`) and sends a new value
 * when the admin types one in.
 */

import { Banner, Button, Input, Loader, SensitiveInput } from "@cloudflare/kumo";
import type { PluginAdminExports } from "emdash";
import { apiFetch, parseApiResponse } from "emdash/plugin-utils";
import * as React from "react";

// Built-in EmDash plugin settings API (GET/PUT). Handles secret encryption
// and masking; see `plugins/mailketing/src/constants.ts` SETTINGS_SCHEMA.
const SETTINGS_API = "/_emdash/api/admin/plugins/mailketing/settings";
// Same-origin test-email endpoint (src/pages/api/mailketing-settings.ts).
const TEST_API = "/api/mailketing-settings";

interface PluginSettingsData {
  values: {
    fromEmail?: string | null;
    fromName?: string | null;
  };
  secretsSet: {
    apiToken?: boolean;
  };
}

interface TestEmailData {
  messageId?: string | null;
}

function MailketingSettingsPage() {
  const [isLoading, setIsLoading] = React.useState(true);
  const [loadError, setLoadError] = React.useState<string | null>(null);

  const [apiToken, setApiToken] = React.useState("");
  const [tokenSet, setTokenSet] = React.useState(false);
  const [fromEmail, setFromEmail] = React.useState("");
  const [fromName, setFromName] = React.useState("");

  const [isSaving, setIsSaving] = React.useState(false);
  const [saved, setSaved] = React.useState(false);
  const [saveError, setSaveError] = React.useState<string | null>(null);

  const [testTo, setTestTo] = React.useState("");
  const [isTesting, setIsTesting] = React.useState(false);
  const [testMessageId, setTestMessageId] = React.useState<string | null>(null);
  const [testError, setTestError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await apiFetch(SETTINGS_API);
        const data = await parseApiResponse<PluginSettingsData>(response);
        if (cancelled) return;
        setFromEmail(data.values.fromEmail ?? "");
        setFromName(data.values.fromName ?? "");
        setTokenSet(data.secretsSet.apiToken ?? false);
      } catch (err) {
        if (!cancelled) {
          setLoadError(err instanceof Error ? err.message : "Failed to load settings");
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSave = async () => {
    setIsSaving(true);
    setSaved(false);
    setSaveError(null);
    // Only send a token when the admin typed a new one; omitting it keeps
    // the stored token untouched.
    const values: Record<string, string> = { fromEmail: fromEmail.trim(), fromName: fromName.trim() };
    const newToken = apiToken.trim();
    if (newToken) values.apiToken = newToken;
    try {
      const response = await apiFetch(SETTINGS_API, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ values }),
      });
      const data = await parseApiResponse<PluginSettingsData>(response);
      setFromEmail(data.values.fromEmail ?? "");
      setFromName(data.values.fromName ?? "");
      setTokenSet(data.secretsSet.apiToken ?? false);
      setApiToken("");
      setSaved(true);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "Failed to save settings");
    } finally {
      setIsSaving(false);
    }
  };

  const handleTestEmail = async () => {
    setIsTesting(true);
    setTestMessageId(null);
    setTestError(null);
    try {
      const response = await apiFetch(TEST_API, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ to: testTo.trim() }),
      });
      const data = await parseApiResponse<TestEmailData>(response);
      setTestMessageId(data.messageId ?? null);
    } catch (err) {
      setTestError(err instanceof Error ? err.message : "Failed to send test email");
    } finally {
      setIsTesting(false);
    }
  };

  return (
    <div className="space-y-6">
      <h1 className="text-3xl font-bold">Mailketing</h1>
      <p className="text-muted-foreground text-sm">
        Send transactional email through the Mailketing API. Paste your credentials once here;
        they are stored in the site settings, not in environment secrets.
      </p>

      {isLoading && (
        <div className="flex items-center gap-2">
          <Loader size="sm" />
          <span className="text-muted-foreground text-sm">Loading settings…</span>
        </div>
      )}

      {loadError && (
        <Banner variant="error" title="Could not load settings" description={loadError} />
      )}

      {!isLoading && !loadError && (
        <div className="rounded-lg border bg-kumo-base p-6">
          <h2 className="mb-1 text-lg font-semibold">Credentials</h2>
          <p className="text-muted-foreground mb-4 text-sm">
            From Mailketing Dashboard → Settings → API Email. The sender domain must be verified
            in Mailketing.
          </p>

          <div className="space-y-4">
            <SensitiveInput
              label="API token"
              description={
                tokenSet
                  ? "A token is saved. Leave this empty to keep it, or paste a new one to replace it."
                  : "No token saved yet. Paste your Mailketing API token."
              }
              value={apiToken}
              onValueChange={(value) => {
                setApiToken(value);
                setSaved(false);
              }}
              placeholder="Paste API token"
              className="max-w-md"
            />

            <Input
              label="From email"
              description="Default sender email address."
              type="email"
              value={fromEmail}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                setFromEmail(e.target.value);
                setSaved(false);
              }}
              placeholder="noreply@ilhamsafari.com"
              className="max-w-md"
            />

            <Input
              label="From name"
              description="Default sender display name."
              value={fromName}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
                setFromName(e.target.value);
                setSaved(false);
              }}
              placeholder="Ilham Safari"
              className="max-w-md"
            />

            <div className="flex items-center gap-3">
              <Button onClick={() => void handleSave()} loading={isSaving} disabled={isSaving}>
                {isSaving ? "Saving…" : "Save settings"}
              </Button>
              {saved && <span className="text-muted-foreground text-sm">Saved</span>}
            </div>

            {saveError && (
              <Banner variant="error" title="Could not save settings" description={saveError} />
            )}
          </div>
        </div>
      )}

      <div className="rounded-lg border bg-kumo-base p-6">
        <h2 className="mb-1 text-lg font-semibold">Test email</h2>
        <p className="text-muted-foreground mb-4 text-sm">
          Send one test email through Mailketing using the saved credentials.
        </p>

        <div className="space-y-4">
          <Input
            label="Recipient"
            description="The test email is sent to this address."
            type="email"
            value={testTo}
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => setTestTo(e.target.value)}
            placeholder="you@example.com"
            className="max-w-md"
          />

          <div className="flex items-center gap-3">
            <Button
              variant="secondary"
              onClick={() => void handleTestEmail()}
              loading={isTesting}
              disabled={isTesting || !testTo.trim()}
            >
              {isTesting ? "Sending…" : "Send test email"}
            </Button>
            {testMessageId && (
              <span className="text-muted-foreground text-sm">
                Sent{testMessageId ? ` (ID: ${testMessageId})` : ""}
              </span>
            )}
          </div>

          {testError && (
            <Banner variant="error" title="Could not send test email" description={testError} />
          )}
        </div>
      </div>
    </div>
  );
}

export const pages: PluginAdminExports["pages"] = {
  "/settings": MailketingSettingsPage,
};
