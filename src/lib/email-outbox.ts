// Email template + cron registration helpers for the personal
// website (Fase 4 repo split: the community/payment outbox
// engine lives in the nulis-in repo; contact form, Mailketing
// test email and the analytics cron are the consumers here).
import { escapeHtml } from "./format";
import {
  absoluteBrandUrl, brandInitials, brandPalette,
} from "./brand";
export {
  absoluteBrandUrl, brandInitials, brandLogoSrc, contrastRatio,
} from "./brand";
import { siteConfig } from "../../site.config";

/** Final-output link guard (Batch K): an inbox has no base URL, so
 *  every href/src in rendered email must be absolute https (or
 *  mailto). A link to one of THIS copy's canonical hosts (apex /
 *  www / dev subdomain) must carry the expected environment origin
 *  — a staging mail linking production (or the reverse) is as dead
 *  as a relative /pay path. External https links (event join,
 *  member-shared) stay legal. Returns violation strings; empty =
 *  sendable. The template throws on violations at render, and the
 *  drain quarantines legacy rows that predate the guard. */
export function emailLinkViolations(
  html: string, expectedOrigin?: string | null,
): string[] {
  const domain = siteConfig.domain.replace(/^www\./, "");
  const canonical = new Set([domain, `www.${domain}`, `dev.${domain}`,
    siteConfig.community.stagingHostname,
    siteConfig.community.productionHostname]);
  const norm = (host: string) => host.replace(/^www\./, "");
  let expectedHost = "";
  try {
    if (expectedOrigin) expectedHost = norm(new URL(expectedOrigin).hostname);
  } catch { /* unparsable expected origin: relative check still runs */ }
  const violations: string[] = [];
  for (const m of html.matchAll(/\b(?:href|src)\s*=\s*"([^"]*)"/gi)) {
    const raw = m[1].replace(/&amp;/g, "&").trim();
    if (!raw) { violations.push("empty href/src"); continue; }
    if (/^mailto:[^\s@]+@[^\s@]+\.[^\s@]+/i.test(raw)) continue;
    let url: URL;
    try { url = new URL(raw); } catch {
      violations.push(`relative link in email: ${raw.slice(0, 80)}`);
      continue;
    }
    if (canonical.has(url.hostname)) {
      if (url.protocol !== "https:")
        violations.push(`own-host link not https: ${raw.slice(0, 80)}`);
      else if (expectedHost && norm(url.hostname) !== expectedHost)
        violations.push(
          `wrong-environment link (expected ${expectedHost}): ${raw.slice(0, 80)}`);
    } else if (url.protocol !== "https:") {
      violations.push(`non-https link in email: ${raw.slice(0, 80)}`);
    }
  }
  return violations;
}
export function assertEmailLinksAbsolute(
  html: string, expectedOrigin?: string | null,
): void {
  const violations = emailLinkViolations(html, expectedOrigin);
  if (violations.length)
    throw new Error(`email link guard: ${violations.join("; ")}`);
}

/** The one warm-paper template wrapper for every queued email.
 *  Callers supply already-escaped bodyHtml/footerHtml; heading,
 *  brand, CTA label and URL are escaped here. Table layout with a
 *  VML button fallback so Outlook renders the same card, a hidden
 *  preheader for the inbox list, dark-mode overrides, and a footer
 *  carrying brand identity, the reason for the mail, and an
 *  unsubscribe hyperlink when the caller supplies one. No visible
 *  raw URL anywhere: every link is the button or labeled text.
 *  The plain-text projection is rendered from the same copy by the
 *  caller and stored beside the HTML; the Mailketing payload
 *  carries one content field, so html wins there and text is the
 *  fallback for text-only mail (see mailer.ts). */
export function renderEmailTemplate(opts: {
  brand?: string;
  brandLogo?: string;
  /** Where the brand header/footer links point; defaults to the
   *  CTA URL's origin. */
  brandUrl?: string;
  accentColor?: string;
  heading: string;
  /** Inbox-list preview text; defaults to the heading. */
  preheader?: string;
  bodyHtml: string;
  ctaLabel: string;
  ctaUrl: string;
  afterCtaHtml?: string;
  footerHtml?: string | null;
  /** Why the recipient gets this mail, one plain sentence. */
  footerReason?: string;
  unsubscribeUrl?: string | null;
  lang?: string;
}): string {
  // Colors come from the one brand owner (brand.ts): owner pick
  // or system default, derived button/eyebrow/dark palette. This
  // template owns layout only, never a copied palette.
  const e = brandPalette(opts.accentColor).email;
  const accent = e.accent;
  const buttonText = e.buttonText;
  const eyebrow = e.eyebrow;
  const brandUrl = opts.brandUrl
    || opts.ctaUrl.replace(/^(https?:\/\/[^/]+).*$/i, "$1");
  const logo = absoluteBrandUrl(opts.brandLogo, brandUrl);
  const preheader = (opts.preheader ?? opts.heading).replace(/\s+/g, " ").trim().slice(0, 140);
  // Logo only — the cover never doubles as the logo. No logo (or an
  // unsafe value) renders the monogram initial cell instead of a
  // broken image; alt="" because the brand name text follows and
  // must not be duplicated by screen readers / blocked-image alt.
  const brandMark = logo
    ? `<img src="${escapeHtml(logo)}" alt="" width="44" height="44" style="border:0;border-radius:10px;vertical-align:middle;width:44px;height:44px;max-width:44px;max-height:44px;object-fit:cover" />&nbsp;&nbsp;`
    : `<span aria-hidden="true" style="display:inline-block;width:44px;height:44px;line-height:44px;text-align:center;border-radius:10px;background:${accent};color:${buttonText};font-family:Helvetica,Arial,sans-serif;font-size:16px;font-weight:bold;letter-spacing:.05em;vertical-align:middle">${escapeHtml(brandInitials(opts.brand))}</span>&nbsp;&nbsp;`;
  const brandCell = opts.brand
    ? `<tr><td style="padding:28px 32px 0"><a href="${escapeHtml(brandUrl)}" style="text-decoration:none">` +
      brandMark +
      `<span class="e-brand" style="letter-spacing:.14em;font-size:12px;font-weight:bold;text-transform:uppercase;color:${eyebrow};font-family:Helvetica,Arial,sans-serif;vertical-align:middle">${escapeHtml(opts.brand)}</span></a></td></tr>\n`
    : "";
  const footerBits: string[] = [];
  if (opts.brand)
    footerBits.push(`<a href="${escapeHtml(brandUrl)}" style="color:${e.muted};text-decoration:underline">${escapeHtml(opts.brand)}</a>`);
  if (opts.footerReason) footerBits.push(escapeHtml(opts.footerReason));
  if (opts.unsubscribeUrl)
    footerBits.push(`<a href="${escapeHtml(opts.unsubscribeUrl)}" style="color:${e.muted};text-decoration:underline">Unsubscribe</a>`);
  const footer = (opts.footerHtml || footerBits.length)
    ? `<tr><td class="e-muted e-border" style="padding:20px 32px 28px;border-top:1px solid ${e.border};font-size:12px;line-height:1.6;color:${e.muted};font-family:Helvetica,Arial,sans-serif">` +
      (opts.footerHtml ? `${opts.footerHtml}\n` : "") +
      (footerBits.length ? `<p style="margin:0">${footerBits.join(" &middot; ")}</p>` : "") +
      `</td></tr>\n`
    : "";
  const html = `<!doctype html>
<html lang="${escapeHtml(opts.lang ?? "en")}" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<meta name="color-scheme" content="light dark" />
<meta name="supported-color-schemes" content="light dark" />
<title>${escapeHtml(opts.heading)}</title>
<!--[if mso]><xml><o:OfficeDocumentSettings><o:PixelsPerInch>96</o:PixelsPerInch></o:OfficeDocumentSettings></xml><![endif]-->
<style>
@media (prefers-color-scheme: dark) {
  .e-bg { background:${e.darkBg} !important; }
  .e-card { background:${e.darkCard} !important; }
  .e-text { color:${e.darkText} !important; }
  .e-muted { color:${e.darkMuted} !important; }
  .e-brand { color:${e.darkBrand} !important; }
  .e-border { border-color:${e.darkBorder} !important; }
  .e-link { color:${e.darkLink} !important; }
  /* Producer body copy carries light inline colors; the template
     owner remaps that one palette in dark instead of every
     producer growing its own dark classes. Scoped to the body
     cell so the CTA button text is never remapped. */
  .e-body [style*="color:#1c1a18"] { color:${e.darkText} !important; }
  .e-body [style*="color:#5e5953"] { color:${e.darkMuted} !important; }
  .e-body [style*="color:#3f5244"] { color:${e.darkLink} !important; }
  .e-muted a { color:${e.darkMuted} !important; }
}
a { text-decoration: underline; }
</style>
</head>
<body class="e-bg" style="margin:0;padding:0;background:${e.bg}">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${escapeHtml(preheader)}${"&#847;&zwnj;&nbsp;".repeat(12)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="e-bg" style="background:${e.bg}">
<tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" class="e-card e-text" style="width:100%;max-width:560px;background:${e.card};color:${e.text};font-family:Georgia,'Times New Roman',serif;border-radius:12px">
${brandCell}<tr><td style="padding:${opts.brand ? "18px" : "32px"} 32px 0"><h1 class="e-text" style="font-size:26px;line-height:1.25;margin:0;color:${e.text}">${escapeHtml(opts.heading)}</h1></td></tr>
<tr><td class="e-text e-body" style="padding:16px 32px 0;font-size:16px;line-height:1.6;color:${e.text}">${opts.bodyHtml}</td></tr>
<tr><td style="padding:24px 32px 28px">
<!--[if mso]><v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" href="${escapeHtml(opts.ctaUrl)}" style="width:240px;height:46px;v-text-anchor:middle" arcsize="10%" fillcolor="${accent}" strokecolor="${accent}"><v:textbox inset="0,0,0,0"><center style="font-family:Helvetica,Arial,sans-serif;font-size:15px;font-weight:bold;color:${buttonText}">${escapeHtml(opts.ctaLabel)}</center></v:textbox></v:roundrect><![endif]-->
<!--[if !mso]><!--><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" bgcolor="${accent}" style="border-radius:6px"><a href="${escapeHtml(opts.ctaUrl)}" style="display:inline-block;padding:13px 26px;font-family:Helvetica,Arial,sans-serif;font-size:15px;font-weight:bold;color:${buttonText};text-decoration:none;border-radius:6px">${escapeHtml(opts.ctaLabel)}</a></td></tr></table><!--<![endif]-->
</td></tr>
${opts.afterCtaHtml ? `<tr><td class="e-muted" style="padding:0 32px 24px;font-size:13px;line-height:1.6;color:${e.muted};font-family:Helvetica,Arial,sans-serif">${opts.afterCtaHtml}</td></tr>\n` : ""}${footer}</table>
</td></tr>
</table>
</body>
</html>`;
  // Final-output guard: no producer can queue a relative or
  // wrong-environment link again (Batch K). Expected origin is
  // the brand URL's origin — the environment this mail belongs to.
  assertEmailLinksAbsolute(html,
    /^https:\/\//i.test(brandUrl) ? brandUrl : opts.ctaUrl);
  return html;
}


// ---------- Cron registration (shared by both plugin hosts) ----------

export interface CronDbLike {
  prepare: (sql: string) => {
    bind: (...values: unknown[]) => { run: () => Promise<unknown> };
  };
}

/** Cron registration self-heal (kontrak tulang §3.1). EmDash runs
 *  plugin:activate only on first install and has no boot/deploy
 *  hook, so a plugin activated before its cron code existed never
 *  gets its schedule. createPlugin() runs on every isolate boot,
 *  so this upserts the one fixed row (plugin_id+task_name) into
 *  EmDash's core _emdash_cron_tasks. Heal-only WHERE: healthy rows
 *  untouched, missing/disabled/drifted rows repaired. Failure logs
 *  loud, the guard resets for the next boot, never throws into
 *  plugin loading. env.DB here is the named A0 exception. */
export function createCronSelfHeal(opts: {
  pluginId: string; taskName: string; schedule: string;
  label: string; failureHint: string;
}): (db?: CronDbLike) => Promise<boolean> {
  let attempted = false;
  return async (db?: CronDbLike): Promise<boolean> => {
    if (!db && attempted) return true;
    let database = db;
    if (!database) {
      try {
        const { env } = (await import("virtual:emdash/env")) as { env: Record<string, unknown> };
        database = env.DB as CronDbLike | undefined;
      } catch {
        database = undefined;
      }
    }
    if (!database) {
      // Build-time entrypoint import and unit tests have no D1
      // binding; that is not a runtime failure.
      console.warn(`[${opts.label}] cron self-heal skipped: DB binding unavailable (build/test?)`);
      return false;
    }
    attempted = true;
    const nextMinute = new Date(Math.floor(Date.now() / 60_000) * 60_000 + 60_000).toISOString();
    try {
      await database
        .prepare(
          `INSERT INTO _emdash_cron_tasks (id, plugin_id, task_name, schedule, is_oneshot, data, next_run_at, status, enabled)
           VALUES (?, ?, ?, ?, 0, NULL, ?, 'idle', 1)
           ON CONFLICT (plugin_id, task_name) DO UPDATE SET
             schedule = excluded.schedule,
             is_oneshot = 0,
             enabled = 1,
             next_run_at = excluded.next_run_at,
             status = CASE WHEN _emdash_cron_tasks.status = 'running' THEN 'running' ELSE 'idle' END,
             locked_at = CASE WHEN _emdash_cron_tasks.status = 'running' THEN _emdash_cron_tasks.locked_at ELSE NULL END
           WHERE _emdash_cron_tasks.enabled = 0
              OR _emdash_cron_tasks.schedule <> excluded.schedule
              OR _emdash_cron_tasks.is_oneshot <> 0`,
        )
        .bind(crypto.randomUUID(), opts.pluginId, opts.taskName, opts.schedule, nextMinute)
        .run();
      return true;
    } catch (err) {
      attempted = false;
      console.error(
        `[${opts.label}] CRON REGISTRATION FAILED for ${opts.pluginId}:${opts.taskName} — ${opts.failureHint}:`,
        err instanceof Error ? err.message : err,
      );
      return false;
    }
  };
}

/** Native registration on first activation; boot self-heal covers
 *  later deploys. Loud, not thrown: a throw disables the plugin. */
export async function registerCronOnActivate(
  ctx: any, opts: { taskName: string; schedule: string; label: string },
): Promise<void> {
  try {
    if (!ctx.cron || typeof ctx.cron.schedule !== "function")
      throw new Error("ctx.cron unavailable in plugin:activate");
    await ctx.cron.schedule(opts.taskName, { schedule: opts.schedule });
  } catch (err) {
    console.error(
      `[${opts.label}] CRON REGISTRATION FAILED in plugin:activate for ${opts.taskName}:`,
      err instanceof Error ? err.message : err,
    );
    ctx.log?.error?.("cron registration failed", { task: opts.taskName });
  }
}

/** One isolated cron step: a failure logs loud and never blocks
 *  the steps after it. */
export async function runCronStepLoud(
  label: string, name: string, run: () => Promise<unknown>,
): Promise<void> {
  try {
    await run();
  } catch (err) {
    console.error(`[${label}] cron sweep failed: ${name}:`,
      err instanceof Error ? err.message : err);
  }
}
