import type { APIRoute } from "astro";
import { siteConfig } from "../../../site.config";
import {
  sendSiteEmail,
  SiteEmailNotConfiguredError,
} from "../../../plugins/mailketing/src/door";
import { checkRateLimits, clientIp, getEnv, tooManyRequests } from "../../../plugins/community/src/ratelimit";
import { validateContactInput } from "../../utils/contact-form";
import { apiFail, apiOk, csrfGuard } from "../../lib/api";
import { renderEmailTemplate } from "../../lib/email-outbox";
import { escapeHtml, fullDateTime } from "../../lib/format";
import { attributionFromCookies, recordLead } from "../../../plugins/analytics/src/public";

// Public contact form: visitor message -> site inbox through the
// Mailketing plugin's one site door (sendSiteEmail: EmDash pipeline
// when locals carry it, declared direct fallback for anonymous
// visitors). Sender address goes in the body as a mailto hyperlink
// because the Mailketing API has no reply-to field (see mailer.ts).
const CONTACT_INBOX = siteConfig.contactEmail;
export const prerender = false;

const fail = (message: string, status: number) => apiFail(message, status);

// The shared template may grow optional preheader/footerReason fields
// (email contract 2026-12-22); pass them defensively.
const renderTemplate = renderEmailTemplate as (
  opts: Parameters<typeof renderEmailTemplate>[0]
    & { preheader?: string; footerReason?: string; brandUrl?: string },
) => string;

/** Subject from visitor input: strip CRLF/control chars and cap the
 *  length here; the mailer sanitizes again as the final gate. */
function contactSubject(name: string, locale: string): string {
  const cleanName = name
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80)
    .trim();
  return `${siteConfig.community.name} — contact form (${locale.toUpperCase()}): ${cleanName}`;
}

export const POST: APIRoute = async ({ request, locals }) => {
  const denied = csrfGuard(request);
  if (denied) return denied;
  const limit = await checkRateLimits(await getEnv().catch(() => null), "join", { ip: clientIp(request) });
  if (!limit.success) return tooManyRequests(limit.retryAfter);
  let body: unknown;
  try { body = await request.json(); } catch { return fail("Invalid request.", 400); }
  const parsed = validateContactInput(body);
  if (!parsed.ok) return fail(parsed.error, 400);
  const { name, email, message, locale } = parsed.value;
  // Environment origin door (Batch K): staging contact mail must
  // link staging, never the production domain from site.config.
  const origin = await import("../../../plugins/community/src/email")
    .then((m) => m.resolveOrigin(new URL(request.url).origin))
    .catch(() => `https://${siteConfig.domain}`);
  const sentAt = fullDateTime(new Date().toISOString());
  const reason = `Sent from the contact form on ${siteConfig.domain}.`;
  const detailRows: { label: string; value: string; href?: string }[] = [
    { label: "From", value: name },
    { label: "Email", value: email, href: `mailto:${email}` },
    { label: "Language", value: locale === "id" ? "Bahasa Indonesia" : "English" },
    ...(sentAt ? [{ label: "Sent", value: sentAt }] : []),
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
  const messageHtml = message
    .split(/\n{2,}/)
    .map((para) => `<p style="font-size:16px;line-height:1.6;margin:0 0 12px">${escapeHtml(para.trim()).replaceAll("\n", "<br />")}</p>`)
    .join("");
  try {
    await sendSiteEmail(
      locals,
      {
        to: CONTACT_INBOX,
        subject: contactSubject(name, locale),
        html: renderTemplate({
          brand: siteConfig.community.name,
          heading: `New contact message from ${name}`,
          preheader: message.slice(0, 120),
          footerReason: reason,
          brandUrl: origin,
          bodyHtml: rowsHtml + messageHtml,
          ctaLabel: `Reply to ${name.split(/\s+/)[0]}`,
          ctaUrl: `mailto:${email}`,
        }),
        text: [
          `New contact message from ${name}`,
          "",
          ...detailRows.map((r) => `${r.label}: ${r.value}`),
          "",
          message,
          "",
          reason,
        ].join("\n"),
      },
      "site-contact",
    );
    const leadEventId = `lead:${crypto.randomUUID()}`;
    const attribution = attributionFromCookies(request.headers.get("cookie"));
    await recordLead({ eventId: leadEventId, email,
      consent: (attribution as any)?.consent ?? undefined,
      hostname: new URL(request.url).hostname }).catch(() => {});
    return apiOk({ event_id: leadEventId });
  } catch (err) {
    if (err instanceof SiteEmailNotConfiguredError) {
      console.error("[contact] email not configured:", err.message);
      return fail(`Email is not configured yet. Write to ${CONTACT_INBOX} instead.`, 503);
    }
    console.error("[contact] send failed:", err instanceof Error ? err.message : err);
    return fail(`Sending failed. Write to ${CONTACT_INBOX} instead.`, 502);
  }
};
