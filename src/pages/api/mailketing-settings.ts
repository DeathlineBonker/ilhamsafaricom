import type { APIRoute } from "astro";
import { siteConfig } from "../../../site.config";
import { apiFail, apiOk, csrfGuard } from "../../lib/api";
import {
  sendSiteEmail,
  SiteEmailNotConfiguredError,
} from "../../../plugins/mailketing/src/door";
import { validateTestEmailInput } from "../../../plugins/mailketing/src/settings";
import { renderEmailTemplate } from "../../lib/email-outbox";
import { absoluteBrandUrl } from "../../../plugins/community/src/brand";
import { escapeHtml, fullDateTime } from "../../lib/format";

// The shared template may grow optional preheader/footerReason
// fields (email contract 2026-12-22); pass them defensively.
const renderTemplate = renderEmailTemplate as (
  opts: Parameters<typeof renderEmailTemplate>[0]
    & { preheader?: string; footerReason?: string; brandUrl?: string },
) => string;

// EmDash RBAC: role 50 is Admin. Only admins may send a test email.
const ADMIN_ROLE = 50;

const json = (data: unknown, status: number): Response => apiOk(data, status);
const error = (code: string, message: string, status: number): Response =>
  apiFail(message, status, { code });

export const prerender = false;

// Test email MUST go through the EmDash email pipeline (requirePipeline)
// — the same exclusive email:deliver door the community/payment outbox
// drains use — so a success proves provider selection + credentials +
// transport together. The old direct-mailer test could pass while the
// outbox queue was dead (kontrak tulang cron/email §3.2).
export const POST: APIRoute = async ({ locals, request }) => {
  const user = locals.user;
  if (!user) {
    return error("UNAUTHORIZED", "Sign in as an admin to send a test email.", 401);
  }
  if (user.role < ADMIN_ROLE) {
    return error("FORBIDDEN", "Only an admin can send a test email.", 403);
  }
  const denied = csrfGuard(request);
  if (denied) return denied;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return error("INVALID_REQUEST", "Request body must be valid JSON.", 400);
  }
  const parsed = validateTestEmailInput(body);
  if (!parsed.ok) {
    return error("INVALID_REQUEST", parsed.error, 400);
  }

  // The test proves the REAL design: same polished template, brand
  // and sender identity members see, plus who sent it and when.
  const brandInfo = await import("../../../plugins/community/src/email")
    .then((m) => m.communityBrand())
    .catch(() => ({ name: siteConfig.community.name, logo: "", accent: "" }));
  const brand = brandInfo.name?.trim() || siteConfig.community.name;
  // Environment origin door (Batch K): a staging test email links
  // staging, never the production domain from site.config.
  const siteUrl = await import("../../../plugins/community/src/email")
    .then((m) => m.resolveOrigin(new URL(request.url).origin))
    .catch(() => `https://${siteConfig.domain}`);
  // One brand door: shared absolutize; empty logo = monogram.
  const brandLogo = absoluteBrandUrl(brandInfo.logo, siteUrl) || undefined;
  const sender = user as { name?: unknown; email?: unknown };
  const sentBy = (typeof sender.name === "string" && sender.name.trim())
    || (typeof sender.email === "string" && sender.email.trim())
    || "an admin";
  const sentAt = fullDateTime(new Date().toISOString());
  const reason = `You received this because ${sentBy} sent a test email from the ${brand} admin.`;
  const bodyText = "This is a test email sent from the Mailketing dashboard through the EmDash email pipeline. "
    + "If you can read this, the same door the community and payment outboxes use is working — "
    + "and this is the design members see.";
  const detailRows = [
    { label: "Sent by", value: sentBy },
    ...(sentAt ? [{ label: "Sent", value: sentAt }] : []),
    { label: "Brand", value: brand },
    { label: "Site", value: new URL(siteUrl).hostname, href: siteUrl },
  ];
  const rowsHtml = `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;border-collapse:collapse;margin:20px 0;font-family:Helvetica,Arial,sans-serif;font-size:14px">`
    + detailRows.map((r) => {
        const value = r.href
          ? `<a href="${escapeHtml(r.href)}" style="color:#3f5244;text-decoration:underline">${escapeHtml(r.value)}</a>`
          : escapeHtml(r.value);
        return `<tr><td style="padding:7px 12px 7px 0;color:#5e5953;vertical-align:top;white-space:nowrap">${escapeHtml(r.label)}</td>`
          + `<td style="padding:7px 0;color:#1c1a18;vertical-align:top"><strong>${value}</strong></td></tr>`;
      }).join("")
    + `</table>`;

  try {
    const result = await sendSiteEmail(
      locals,
      {
        to: parsed.value.to,
        subject: `${brand} — test email`,
        html: renderTemplate({
          brand,
          brandLogo,
          brandUrl: siteUrl,
          accentColor: brandInfo.accent?.trim() || undefined,
          heading: "Test email — it works",
          preheader: `Test email from ${brand}, sent by ${sentBy}.`,
          footerReason: reason,
          bodyHtml: `<p style="font-size:16px;line-height:1.6;margin:0">${escapeHtml(bodyText)}</p>` + rowsHtml,
          ctaLabel: `Open ${brand}`,
          ctaUrl: siteUrl,
        }),
        text: [
          "Test email — it works",
          "",
          bodyText,
          "",
          ...detailRows.map((r) => `${r.label}: ${r.value}`),
          "",
          `Open ${brand}: ${siteUrl}`,
          "",
          reason,
        ].join("\n"),
      },
      "mailketing-test",
      { requirePipeline: true },
    );
    return json({ messageId: result.messageId ?? null, via: result.via }, 200);
  } catch (err) {
    if (err instanceof SiteEmailNotConfiguredError) {
      console.error("[mailketing-test] not configured:", err.message);
      return error("NOT_CONFIGURED", err.message, 400);
    }
    const message = err instanceof Error ? err.message : "Failed to send test email.";
    console.error("[mailketing-test] send failed:", message);
    return error("SEND_FAILED", message, 502);
  }
};
