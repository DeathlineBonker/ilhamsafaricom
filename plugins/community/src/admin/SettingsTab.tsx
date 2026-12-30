// Settings tab: community settings only. Categories live where
// they are used (batch 4): feed Overview, course Classroom,
// quest Quests — one CategoryManager in window.tsx.
import { useCallback, useEffect, useRef, useState } from "react";
import { call } from "./api";
import { MediaPicker } from "./MediaPicker";
import { WysiwygField } from "./WysiwygField";
import { ABOUT_MEDIA_MAX, COMMUNITY_LINKS_MAX, COMMUNITY_LINK_PLATFORMS, POSTING_GATES, parseAboutMedia, parseCommunityLinks, parseLevelConfig, validateLevelConfig, type AboutMediaItem, type CommunityLink, type CommunityLinkPlatform, type CommunitySummary, type LevelConfig, type PostingGate } from "../rules";
import { embedThumbnail, parseEmbedInput, providerLabels, uploadAccept } from "../media/registry";
import { uploadMediaWithRetry } from "../media/upload-client";
import type { EmbedProvider } from "../media/model";
import { dryRunPreview, parseDomainList } from "../automod";
import { DEFAULT_BRAND_COLOR, brandColorError, brandPalette } from "../brand";
import { Button } from "../../../../src/components/ui/button";
import { Card } from "../../../../src/components/ui/card";
import { Input } from "../../../../src/components/ui/input";
import { Label } from "../../../../src/components/ui/label";
import { NativeSelect } from "../../../../src/components/ui/native-select";
import { Textarea } from "../../../../src/components/ui/textarea";
import { confirmDialog } from "../confirm-dialog";
import {
  Badge, Disclosure, ErrorAlert, Field, GroupHeader, SectionHeader,
  StickySaveBar, WindowTabs, actionsClass, checkInputClass, checkLabelClass,
  formGridClass, formatNumber,
  mutedClass,
} from "./window";


// Analytics subtab (owner only; route 403s everyone else and this
// component never fetches for non-owners). Secrets are write-only:
// the server returns secretsSet booleans, never values.
const LINK_PLATFORM_LABELS: Record<CommunityLinkPlatform, string> = {
  website: "Website", facebook: "Facebook", instagram: "Instagram",
  threads: "Threads", linkedin: "LinkedIn", pinterest: "Pinterest",
  youtube: "YouTube", tiktok: "TikTok", telegram: "Telegram",
  custom: "Custom link",
};
const ANALYTICS_FIELDS: [string, string, boolean][] = [
  ["ga4Id", "GA4 measurement ID (G-…)", false],
  ["ga4ApiSecret", "GA4 API secret", true],
  ["metaDatasetId", "Meta dataset / pixel ID", false],
  ["metaToken", "Meta Conversions API token", true],
  ["metaTestCode", "Meta test event code (staging)", false],
  ["tiktokPixelId", "TikTok pixel ID", false],
  ["tiktokToken", "TikTok Events API token", true],
  ["tiktokTestCode", "TikTok test event code (staging)", false],
  ["googleAdsId", "Google Ads ID (AW-…)", false],
  ["googleAdsConversionLabel", "Google Ads purchase label", false],
  ["gtmId", "GTM container ID (GTM-…, GTM mode only)", false],
  ["searchConsoleVerification", "Search Console verification", false],
  ["bingVerification", "Bing verification", false],
];
function AnalyticsSettings({ notify }: { notify: (m: string) => void }) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [mode, setMode] = useState("direct");
  const [secretsSet, setSecretsSet] = useState<Record<string, boolean>>({});
  const [health, setHealth] = useState<any>(null);
  const [loaded, setLoaded] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => {
    let live = true;
    void call<any>("analytics", { action: "view" }).then((r) => {
      if (!live) return;
      const { secretsSet: _secrets, ...fields } = r.settings ?? {};
      setValues(fields); setMode(r.settings?.mode ?? "direct");
      setSecretsSet(r.settings?.secretsSet ?? {}); setHealth(r.health);
      setLoaded(true);
    }).catch(() => { if (live) setErr("Could not load analytics settings."); });
    return () => { live = false; };
  }, []);
  if (!loaded) return <Card><p className={mutedClass} role="status">
    {err || "Loading analytics…"}</p></Card>;
  const save = async () => {
    setErr("");
    try {
      const r = await call<any>("analytics",
        { action: "save", settings: { ...values, mode } });
      setSecretsSet(r.settings?.secretsSet ?? {});
      notify("Analytics settings saved. Providers activate only with complete ID + token.");
    } catch (e) { setErr(e instanceof Error ? e.message : "Save refused."); }
  };
  return (
    <Card>
      <SectionHeader title={<>Analytics &amp; marketing</>} />
      <p className={mutedClass}>
        One system: first-party funnel always on (aggregate, no content);
        third-party pixels only on public/conversion pages after consent,
        never in the member app. Direct providers XOR GTM — never both.
        Leave empty = off. Staging stays isolated without test codes.
      </p>
      {health?.outbox && <p className={mutedClass}>
        Outbox: {Object.entries(health.outbox).length
          ? Object.entries(health.outbox).map(([p, h]: [string, any]) =>
              `${p} pending ${h.pending ?? 0} · parked ${h.parked ?? 0}`)
              .join(" · ")
          : "nothing queued"}
        {health.report?.funnel
          ? ` · first-party events (30d): ${Object.values(health.report.funnel)
              .reduce((a: number, n: any) => a + (Number(n) || 0), 0)}`
          : ""}
      </p>}
      <Field label="Delivery mode" htmlFor="analytics-mode">
        <NativeSelect id="analytics-mode" value={mode}
          onChange={(e) => setMode(e.target.value)}>
          <option value="direct">Direct providers</option>
          <option value="gtm">Google Tag Manager</option>
        </NativeSelect>
      </Field>
      {ANALYTICS_FIELDS.map(([key, label, secret]) => (
        <Field key={key} label={label} htmlFor={`analytics-${key}`}>
          <Input id={`analytics-${key}`} type={secret ? "password" : "text"}
            autoComplete="off"
            placeholder={secret && secretsSet[key] ? "Saved — leave blank to keep" : ""}
            value={values[key] ?? ""}
            onChange={(e) => setValues((v) => ({ ...v, [key]: e.target.value }))} />
          {secret && secretsSet[key] && (
            <Button type="button" variant="outline" size="sm"
              onClick={() => setValues((v) => ({ ...v, [key]: null as never }))}>
              Clear saved secret on save
            </Button>)}
        </Field>
      ))}
      {err && <ErrorAlert>{err}</ErrorAlert>}
      <div className={actionsClass}>
        <Button type="button" onClick={() => void save()}>Save analytics</Button>
      </div>
    </Card>
  );
}

export function SettingsTab({ notify, onDirtyChange, summary: shellSummary, active = true }: {
  notify: (msg: string) => void;
  onDirtyChange: (dirty: boolean) => void;
  summary?: CommunitySummary | null;
  /** Keep-alive tab is visible again (Batch N stale refetch). */
  active?: boolean;
}) {
  const [summary, setSummary] = useState<(CommunitySummary & { pending_confirmation?: Record<string,string> }) | null>(null);
  // Business settings are owner-only: read the server capability
  // answer (canCashierSettings = business.decide row), not is_owner.
  const isOwner = summary?.decisions?.is_owner === true
    || summary?.is_owner === true;
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [descriptionPt, setDescriptionPt] = useState("");
  const [visibility, setVisibility] = useState("public");
  const [coverUrl, setCoverUrl] = useState("");
  // About gallery (max 6 slides): photo uploads, video uploads and
  // YouTube/Vimeo/Loom embeds, in slide order. Empty = About shows
  // the cover image as its one slide.
  const [aboutMedia, setAboutMedia] = useState<AboutMediaItem[]>([]);
  const [aboutVideoUrl, setAboutVideoUrl] = useState("");
  const [aboutMediaError, setAboutMediaError] = useState("");
  const [aboutUploading, setAboutUploading] = useState(false);
  const [logoUrl, setLogoUrl] = useState("");
  const [tagline, setTagline] = useState("");
  const [accentColor, setAccentColor] = useState("");
  const [links, setLinks] = useState<CommunityLink[]>([]);
  const [rulesText, setRulesText] = useState("");
  const [rulesPt, setRulesPt] = useState("");
  const [welcomeMessage, setWelcomeMessage] = useState("");
  const [joinMode, setJoinMode] = useState("open");
  const [quotas, setQuotas] = useState({ standard: 0, premium: 0, vip: 0 });
  const [referralEnabled, setReferralEnabled] = useState(true);
  const [referralDays, setReferralDays] = useState(30);
  const [watchedWords, setWatchedWords] = useState("");
  const [automodEnabled, setAutomodEnabled] = useState(true);
  const [blockedDomains, setBlockedDomains] = useState("");
  const [holdShorteners, setHoldShorteners] = useState(true);
  const [mentionLimit, setMentionLimit] = useState(5);
  const [dryRunText, setDryRunText] = useState("");
  const [dryRunTrusted, setDryRunTrusted] = useState(false);
  const [broadcastHours, setBroadcastHours] = useState(72);
  const [recapDay, setRecapDay] = useState(1);
  const [recapHour, setRecapHour] = useState(7);
  const [postingGate, setPostingGate] = useState<PostingGate>("first-post");
  const [raidMode, setRaidMode] = useState(false);
  // Gate Stage 3: level gates, saved immediately per tap (0 = off).
  const [levelGates, setLevelGates] = useState({ post: 0, comment: 0, leaderboard: 0 });
  const [gateBusy, setGateBusy] = useState("");
  // Stage 8 slice 2: owner level names/thresholds, explicit save.
  const [levels, setLevels] = useState<LevelConfig>(() => parseLevelConfig(null));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [admins, setAdmins] = useState<{user_id:string;email:string;display_name:string;is_admin?:number;is_owner?:number}[]>([]);
  // Transfer candidates: community admins by membership role
  // (server's LIVE is_admin field); no mirror decides this list.
  // Pagination phase 3: one server admin-list query
  // (admin-team.listAdmins). That action is not wired in
  // manage-routes yet, so until it is, fall back to paging the whole
  // member list @100 — complete, never just page one. Delete the
  // fallback in the same change that wires members "admin-list".
  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const r = await call<any>("members", { action: "admin-list" });
        const rows = Array.isArray(r) ? r : r?.admins;
        if (!Array.isArray(rows)) throw new Error("admin-list unavailable");
        if (live) setAdmins(rows);
        return;
      } catch { /* route not wired yet: complete fallback below */ }
      const found: typeof admins = [];
      for (let page = 1; ; page++) {
        const r = await call<any>("members", { action: "list", page, page_size: 100 });
        found.push(...(r.members ?? []).filter((m: any) => m.is_admin === 1));
        if (page * (r.page_size ?? 100) >= (r.total ?? 0)) break;
      }
      if (live) setAdmins(found);
    })().catch(() => { if (live) setError("Could not load transfer candidates."); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const ask = confirmDialog;
  // One group at a time; switching never drops unsaved edits (state
  // lives here, the sticky save bar stays visible across subtabs).
  // Deep link #settings/analytics (selection segment) opens that
  // subtab; the Analytics tab itself still renders owner-only.
  const [subtab, setSubtab] = useState(() => {
    const sel = window.location.hash.replace("#", "").split("?")[0]
      .split("/")[1];
    return ["general", "moderation", "levels", "analytics"]
      .includes(sel) ? sel : "general";
  });
  // Changed-field count vs the saved snapshot, for the sticky save bar.
  const changes = !summary ? 0 : [
    name !== summary.community.name,
    description !== summary.community.description || descriptionPt !== (summary.community.description_pt ?? ""),
    visibility !== summary.community.visibility,
    coverUrl !== summary.community.cover_url,
    JSON.stringify(aboutMedia) !== JSON.stringify(parseAboutMedia(summary.community.about_media_json)),
    logoUrl !== (summary.community.logo_url ?? ""),
    tagline !== (summary.community.tagline ?? ""),
    accentColor !== (summary.community.accent_color ?? ""),
    JSON.stringify(links) !== JSON.stringify(parseCommunityLinks(summary.community.links_json)),
    rulesPt !== (summary.community.rules_pt ?? ""),
    welcomeMessage !== (summary.community.welcome_message ?? ""),
    joinMode !== summary.community.join_mode,
    quotas.standard !== (summary.community.quota_standard ?? 0),
    quotas.premium !== (summary.community.quota_premium ?? 0),
    quotas.vip !== (summary.community.quota_vip ?? 0),
    referralEnabled !== (summary.community.referral_enabled !== 0),
    referralDays !== (summary.community.referral_reward_days ?? 30),
    watchedWords !== (summary.community.watched_words ?? ""),
    automodEnabled !== (summary.community.automod_enabled !== 0),
    blockedDomains !== (summary.community.automod_blocked_domains ?? ""),
    holdShorteners !== (summary.community.automod_hold_shorteners !== 0),
    mentionLimit !== (summary.community.automod_mention_limit ?? 5),
    broadcastHours !== (summary.community.broadcast_min_interval_hours ?? 72),
    recapDay !== (summary.community.recap_weekly_day ?? 1),
    recapHour !== (summary.community.recap_weekly_hour ?? 7),
    postingGate !== (summary.community.posting_gate ?? "first-post"),
    raidMode !== (summary.community.raid_mode === 1),
    ...(() => { const saved = parseLevelConfig(summary.community.level_config);
      return levels.titles.map((t, i) => t !== saved.titles[i] || levels.thresholds[i] !== saved.thresholds[i]); })(),
  ].filter(Boolean).length;
  const dirty = changes > 0;
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  const apply = useCallback((data: CommunitySummary) => {
      setSummary(data);
      setName(data.community.name);
      setDescription(data.community.description);
      setDescriptionPt(data.community.description_pt ?? "");
      setVisibility(data.community.visibility);
      setCoverUrl(data.community.cover_url); setAboutMedia(parseAboutMedia(data.community.about_media_json)); setLogoUrl(data.community.logo_url ?? ""); setTagline(data.community.tagline ?? ""); setAccentColor(data.community.accent_color ?? "");
      setLinks(parseCommunityLinks(data.community.links_json)); setRulesPt(data.community.rules_pt ?? ""); setWelcomeMessage(data.community.welcome_message ?? "");
      setJoinMode(data.community.join_mode);
      setQuotas({ standard: data.community.quota_standard ?? 0, premium: data.community.quota_premium ?? 0, vip: data.community.quota_vip ?? 0 });
      setReferralEnabled(data.community.referral_enabled !== 0);
      setReferralDays(data.community.referral_reward_days ?? 30);
      setWatchedWords(data.community.watched_words ?? "");
      setAutomodEnabled(data.community.automod_enabled !== 0);
      setBlockedDomains(data.community.automod_blocked_domains ?? "");
      setHoldShorteners(data.community.automod_hold_shorteners !== 0);
      setMentionLimit(data.community.automod_mention_limit ?? 5);
      setBroadcastHours(data.community.broadcast_min_interval_hours ?? 72);
      setRecapDay(data.community.recap_weekly_day ?? 1);
      setRecapHour(data.community.recap_weekly_hour ?? 7);
      setPostingGate(data.community.posting_gate ?? "first-post");
      setRaidMode(data.community.raid_mode === 1);
      setLevelGates({
        post: 0,
        comment: data.community.comment_min_level ?? 0,
        leaderboard: data.community.leaderboard_min_level ?? 0,
      });
      setLevels(parseLevelConfig(data.community.level_config));
  }, []);
  useEffect(() => {
    // Shell already loaded the summary (Stage 8 perf): reuse it.
    // Fall back to fetching when shell has none yet.
    if (shellSummary) apply(shellSummary);
    else void call<CommunitySummary>("summary", {}).then(apply)
      .catch(() => setError("Could not load settings."));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Batch N keep-alive: returning to Settings refetches instead of
  // showing stale values; unsaved edits are never clobbered — the
  // stale state is marked until they are saved or discarded.
  const [staleNote, setStaleNote] = useState(false);
  const dirtyRef = useRef(false);
  dirtyRef.current = dirty;
  const wasActive = useRef(active);
  useEffect(() => {
    const returned = active && !wasActive.current;
    wasActive.current = active;
    if (!returned) return;
    if (dirtyRef.current) { setStaleNote(true); return; }
    void call<CommunitySummary>("summary", {}).then((data) => {
      apply(data); setStaleNote(false);
    }).catch(() => setStaleNote(true));
  }, [active, apply]);

  // One tap = saved. Sends the saved name/description so unsaved edits
  // above are never silently persisted by a level-gate tap.
  const saveLevelGate = async (key: "post" | "comment" | "leaderboard", next: number) => {
    if (!summary || gateBusy) return;
    const prev = levelGates;
    setLevelGates({ ...prev, [key]: next });
    setGateBusy(key);
    try {
      const data = await call<CommunitySummary>("update", {
        name: summary.community.name, description: summary.community.description, description_pt: summary.community.description_pt ?? "",
        comment_min_level: key === "comment" ? next : prev.comment,
        leaderboard_min_level: key === "leaderboard" ? next : prev.leaderboard,
      });
      setSummary((cur) => cur ? { ...cur, community: data.community } : cur);
      notify(next === 0 ? "Level gate off — every member." : `Saved: Level ${next} and up.`);
    } catch (e) {
      setLevelGates(prev);
      setError(e instanceof Error ? e.message : "Could not save level gate.");
    } finally { setGateBusy(""); }
  };

  const levelsCheck = validateLevelConfig(levels);
  const levelsDirty = !!summary
    && JSON.stringify(levels) !== JSON.stringify(parseLevelConfig(summary.community.level_config));
  // The ONE save for every subtab (levels included when changed).
  const save = async () => {
    if (!isOwner) return; // Batch N: non-owner Settings is read-only.
    if (levelsDirty && !levelsCheck.ok) { setError(levelsCheck.error); setSubtab("levels"); return; }
    if (summary && visibility === "private" && summary.community.visibility !== "private") {
      if (!(await ask({ title: "Make the community private?", body: `Visitors will no longer read the feed; only the ${formatNumber(summary.member_count)} members see inside. Search engines will drop the pages.`, confirmLabel: "Make private", danger: true }))) return;
    }
    if (summary && joinMode === "invite" && summary.community.join_mode !== "invite") {
      if (!(await ask({ title: "Switch to invite-only joining?", body: "New people can no longer join free; they will need an invite link from Plans & Invites.", confirmLabel: "Invite only", danger: true }))) return;
    }
    setBusy(true);
    setError("");
    try {
      const data = await call<CommunitySummary>("update", {
        name, description, description_pt: descriptionPt, visibility, cover_url: coverUrl, about_media: aboutMedia, logo_url: logoUrl, tagline, accent_color: accentColor,
        links: links.filter((l) => l.label.trim() && l.url.trim()), rules_pt: rulesPt, welcome_message: welcomeMessage,
        join_mode: joinMode, quota_standard: quotas.standard, quota_premium: quotas.premium, quota_vip: quotas.vip, referral_enabled: referralEnabled, referral_reward_days: referralDays, watched_words: watchedWords, automod_enabled: automodEnabled, automod_blocked_domains: blockedDomains, automod_hold_shorteners: holdShorteners, automod_mention_limit: mentionLimit, broadcast_min_interval_hours: broadcastHours, recap_weekly_day: recapDay, recap_weekly_hour: recapHour,
        posting_gate: postingGate, raid_mode: raidMode,
        ...(levelsDirty && levelsCheck.ok ? { level_config: levelsCheck.config } : {}),
      });
      setSummary(data as never);
      setAboutMedia(parseAboutMedia(data.community.about_media_json));
      setLevels(parseLevelConfig(data.community.level_config));
      if ((data as { pending_confirmation?: unknown }).pending_confirmation) {
        setVisibility(summary?.community.visibility ?? visibility);
        setJoinMode(summary?.community.join_mode ?? joinMode);
        notify("Confirmation email sent — visibility/joining change applies only after you confirm from your inbox.");
      } else notify(levelsDirty ? "Settings saved — levels apply everywhere now." : "Settings saved.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  };

  const discard = () => {
    if (!summary) return;
    const c = summary.community;
    setName(c.name); setDescription(c.description); setDescriptionPt(c.description_pt ?? "");
    setVisibility(c.visibility); setCoverUrl(c.cover_url); setAboutMedia(parseAboutMedia(c.about_media_json)); setAboutVideoUrl(""); setAboutMediaError(""); setLogoUrl(c.logo_url ?? ""); setTagline(c.tagline ?? ""); setAccentColor(c.accent_color ?? ""); setJoinMode(c.join_mode);
    setLinks(parseCommunityLinks(c.links_json)); setRulesPt(c.rules_pt ?? ""); setWelcomeMessage(c.welcome_message ?? "");
    setQuotas({ standard: c.quota_standard ?? 0, premium: c.quota_premium ?? 0, vip: c.quota_vip ?? 0 });
    setReferralEnabled(c.referral_enabled !== 0); setReferralDays(c.referral_reward_days ?? 30);
    setWatchedWords(c.watched_words ?? ""); setAutomodEnabled(c.automod_enabled !== 0);
    setBlockedDomains(c.automod_blocked_domains ?? ""); setHoldShorteners(c.automod_hold_shorteners !== 0);
    setMentionLimit(c.automod_mention_limit ?? 5); setBroadcastHours(c.broadcast_min_interval_hours ?? 72);
    setRecapDay(c.recap_weekly_day ?? 1); setRecapHour(c.recap_weekly_hour ?? 7);
    setPostingGate(c.posting_gate ?? "first-post"); setRaidMode(c.raid_mode === 1);
    setLevels(parseLevelConfig(c.level_config));
    setError("");
  };

  // About gallery helpers: append respects the 6-slide cap, move
  // swaps neighbours (array order = slide order), remove drops the
  // item only — the uploaded file stays, same as replacing a cover.
  const appendAboutMedia = (item: AboutMediaItem) => {
    setAboutMediaError("");
    setAboutMedia((cur) => cur.length >= ABOUT_MEDIA_MAX ? cur : [...cur, item]);
  };
  const moveAboutMedia = (index: number, delta: number) =>
    setAboutMedia((cur) => {
      const target = index + delta;
      if (target < 0 || target >= cur.length) return cur;
      const next = [...cur];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  const addAboutVideoLink = () => {
    const parsed = parseEmbedInput(aboutVideoUrl, "about");
    if (!parsed.ok) {
      setAboutMediaError(parsed.error);
      return;
    }
    const ref = parsed.ref;
    appendAboutMedia({
      kind: "embed",
      provider: ref.provider as Extract<AboutMediaItem, { kind: "embed" }>["provider"],
      providerId: ref.providerId,
    });
    setAboutVideoUrl("");
  };

  // Batch N: never render fake defaults before summary arrives.
  if (!summary) return (
    <>
      {error
        ? <ErrorAlert>{error}{" "}
            <Button type="button" variant="outline" size="sm" onClick={() => {
              setError("");
              void call<CommunitySummary>("summary", {}).then(apply)
                .catch(() => setError("Could not load settings."));
            }}>Retry</Button>
          </ErrorAlert>
        : <p className={mutedClass} role="status">Loading settings…</p>}
    </>
  );
  return (
    <>
      <WindowTabs
        tabs={[["general", "General"], ["moderation", "Moderation"], ["levels", "Levels"], ...(isOwner ? [["analytics", "Analytics"] as [string, string]] : [])]}
        active={subtab} onChange={setSubtab} />
      {error && <ErrorAlert>{error}</ErrorAlert>}
      {staleNote && (
        <p className={mutedClass} role="status">
          Showing your unsaved edits — newer saved settings will load after you save or discard.
        </p>
      )}
      {subtab === "general" && (<>
      <Card>
        <SectionHeader title={<>Community settings{dirty && <> <Badge variant="gold">Unsaved</Badge></>}{!isOwner && <> <Badge variant="muted">Owner only</Badge></>}</>} />
        {!summary && !error && <p className={mutedClass} role="status">Loading settings…</p>}
        {summary && (
          <p className={mutedClass}>/community/{summary.community.slug} · slug locked at setup · {formatNumber(summary.member_count)} members</p>
        )}
        <GroupHeader>Identity</GroupHeader>
        <Field label="Community name" htmlFor="settings-name">
          <Input id="settings-name" disabled={!isOwner} value={name} maxLength={80}
            onChange={(e) => setName(e.target.value)} />
        </Field>
        {summary && (
          <WysiwygField surface="community-description" label="Description" disabled={!isOwner}
            placeholder="What is this community for? / for commands"
            value={description} valuePt={descriptionPt}
            onChange={(text, pt) => { setDescription(text); setDescriptionPt(pt); }} />
        )}
        <GroupHeader>Appearance</GroupHeader>
        <MediaPicker label="Cover image" value={coverUrl} onChange={setCoverUrl} disabled={!isOwner} guidance="Banner, recommended 1084×576." />
        <Field label={`About gallery (max ${ABOUT_MEDIA_MAX}, swipeable photos and videos on About)`}>
          {aboutMedia.length === 0 && (
            <p className={mutedClass}>No gallery yet — About shows the cover image as its one slide.</p>
          )}
          {aboutMedia.map((item, i) => {
            const thumb = item.kind === "image" ? item.src
              : item.kind === "embed"
                ? embedThumbnail({ _type: "media", _key: "", kind: "embed", provider: item.provider as EmbedProvider, providerId: item.providerId })
                : null;
            const label = item.kind === "image" ? "Photo"
              : item.kind === "video" ? "Video upload"
              : `${item.provider.charAt(0).toUpperCase()}${item.provider.slice(1)} video`;
            return (
              <div className="flex items-center gap-2" key={i}>
                {item.kind === "video"
                  ? <video src={item.src} preload="metadata" muted playsInline aria-hidden="true"
                      className="block aspect-video w-20 shrink-0 rounded-lg border object-cover" />
                  : thumb
                    ? <img src={thumb} alt="" className="block aspect-video w-20 shrink-0 rounded-lg border object-cover" />
                    : <span aria-hidden="true" className="grid aspect-video w-20 shrink-0 place-items-center rounded-lg border text-xs text-muted-foreground">Video</span>}
                <span className="min-w-0 flex-1 text-sm">{i + 1}. {label}</span>
                <Button type="button" variant="ghost" size="sm" disabled={!isOwner || i === 0}
                  aria-label={`Move gallery item ${i + 1} up`}
                  onClick={() => moveAboutMedia(i, -1)}>Up</Button>
                <Button type="button" variant="ghost" size="sm" disabled={!isOwner || i === aboutMedia.length - 1}
                  aria-label={`Move gallery item ${i + 1} down`}
                  onClick={() => moveAboutMedia(i, 1)}>Down</Button>
                <Button type="button" variant="ghost" size="sm" disabled={!isOwner}
                  aria-label={`Remove gallery item ${i + 1}`}
                  onClick={() => setAboutMedia((cur) => cur.filter((_, j) => j !== i))}>Remove</Button>
              </div>
            );
          })}
          {aboutMedia.length < ABOUT_MEDIA_MAX ? (<>
            <MediaPicker label="Add photo" value="" disabled={!isOwner}
              guidance="Recommended 1084×576, same as the cover."
              onChange={(url) => { if (url) appendAboutMedia({ kind: "image", src: url }); }} />
            <div className="flex items-center gap-2">
              <Input disabled={!isOwner} value={aboutVideoUrl} maxLength={4000}
                placeholder={`${providerLabels("about")} link or embed code`}
                aria-label="Video link for About gallery"
                onChange={(e) => setAboutVideoUrl(e.target.value)} />
              <Button type="button" variant="outline" size="sm"
                disabled={!isOwner || !aboutVideoUrl.trim()}
                onClick={addAboutVideoLink}>Add video link</Button>
            </div>
            {(() => {
              const parsed = aboutVideoUrl.trim()
                ? parseEmbedInput(aboutVideoUrl, "about") : null;
              return parsed?.ok
                ? <p className={mutedClass} role="status">{parsed.label} embed recognized</p>
                : null;
            })()}
            <div className="flex flex-col gap-2">
              <Label htmlFor="settings-about-video-upload">Add video upload</Label>
              <input id="settings-about-video-upload" type="file"
                accept={uploadAccept(["video"], true)}
                disabled={!isOwner || aboutUploading}
                aria-label="Upload video for About gallery"
                className="text-sm file:mr-3 file:min-h-9 file:rounded-md file:border file:border-input file:bg-background file:px-3 file:py-1 file:text-sm file:font-medium hover:file:bg-accent disabled:cursor-not-allowed disabled:opacity-50"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (!file) return;
                  setAboutUploading(true);
                  setAboutMediaError("");
                  uploadMediaWithRetry(file, { isStaff: true, kinds: ["video"] })
                    .then((media) => appendAboutMedia({ kind: "video", src: media.url }))
                    .catch((err) => setAboutMediaError(err instanceof Error ? err.message : "Upload failed."))
                    .finally(() => setAboutUploading(false));
                }} />
              {aboutUploading && <p className={mutedClass} role="status">Uploading video…</p>}
            </div>
          </>) : (
            <p className={mutedClass}>Gallery full — remove an item to add another.</p>
          )}
          {aboutMediaError && <ErrorAlert>{aboutMediaError}</ErrorAlert>}
        </Field>
        <MediaPicker label="Community logo" value={logoUrl} onChange={setLogoUrl} disabled={!isOwner} square guidance="Square logo, recommended 512×512. Empty uses the cover, then initials." />
        <Field label="Tagline" htmlFor="settings-tagline">
          <Input id="settings-tagline" disabled={!isOwner} value={tagline} maxLength={150}
            onChange={(e) => setTagline(e.target.value)} placeholder="Short description for the rail and search results" />
        </Field>
        <Field label="Brand color" htmlFor="settings-accent">
          {(() => {
            // One owner pick -> derived light/dark/email preview
            // from the brand owner (brand.ts), before saving.
            const palette = brandPalette(accentColor);
            const colorError = brandColorError(accentColor);
            const swatch = (label: string, bg: string, brand: string, onBrand: string, soft: string) => (
              <div aria-hidden="true" className="flex-1 rounded-lg border p-3" style={{ background: bg }}>
                <div className="text-xs font-semibold" style={{ color: brand }}>{label}</div>
                <span className="mt-2 inline-block rounded px-3 py-1 text-sm font-semibold" style={{ background: brand, color: onBrand }}>Button</span>
                <span className="ml-2 inline-block rounded px-2 py-1 text-xs" style={{ background: soft, color: brand }}>Badge</span>
              </div>
            );
            return (<>
          <div className="flex items-center gap-3">
            <input id="settings-accent" type="color" disabled={!isOwner} value={accentColor || DEFAULT_BRAND_COLOR}
              onChange={(e) => setAccentColor(e.target.value)} aria-label="Brand color picker" />
            <Input disabled={!isOwner} value={accentColor} maxLength={7} placeholder={`${DEFAULT_BRAND_COLOR} (empty = default)`}
              onChange={(e) => setAccentColor(e.target.value)} aria-label="Brand color hex" />
            {isOwner && accentColor && (
              <Button type="button" variant="ghost" size="sm" onClick={() => setAccentColor("")}>Reset to default</Button>
            )}
          </div>
          {colorError
            ? <p role="alert" className="text-sm text-destructive">{colorError}</p>
            : <p className={mutedClass}>{palette.isDefault
                ? "Using the system default. Pick a color and every surface follows — community, Manage, sign-in, pay, site and email."
                : "This one color drives every surface — community, Manage, sign-in, pay, site and email, light and dark."}</p>}
          <div className="flex gap-3" aria-label="Brand color preview: light, dark and email">
            {swatch("Light", palette.email.card, palette.light.brand, palette.light.onBrand, palette.light.soft)}
            {swatch("Dark", palette.email.darkCard, palette.dark.brand, palette.dark.onBrand, palette.dark.soft)}
            {swatch("Email", palette.email.bg, palette.email.accent, palette.email.buttonText, palette.light.soft)}
          </div>
            </>);
          })()}
        </Field>
        <Field label={`Community links (max ${COMMUNITY_LINKS_MAX}, shown in the footer and on About on mobile)`}>
          <p className={mutedClass}>Order here is the order shown. Website and custom links show their label; social platforms show their icon. A private community hides these from visitors.</p>
          {links.map((link, i) => (
            <div className="flex flex-col gap-2" key={i}>
              <div className="flex flex-wrap items-center gap-2">
                <NativeSelect disabled={!isOwner} value={link.platform}
                  aria-label={`Link ${i + 1} platform`}
                  onChange={(e) => {
                    const platform = e.target.value as CommunityLinkPlatform;
                    setLinks((cur) => cur.map((l, j) => j === i
                      ? { ...l, platform,
                          ...(platform === "website" || platform === "custom"
                            ? {} : { icon_url: undefined }) }
                      : l));
                  }}>
                  {COMMUNITY_LINK_PLATFORMS.map((platform) => (
                    <option key={platform} value={platform}>{LINK_PLATFORM_LABELS[platform]}</option>
                  ))}
                </NativeSelect>
                <Input disabled={!isOwner} value={link.label} maxLength={40} placeholder="Label"
                  aria-label={`Link ${i + 1} label`}
                  onChange={(e) => setLinks((cur) => cur.map((l, j) => j === i ? { ...l, label: e.target.value } : l))} />
                <Input disabled={!isOwner} value={link.url} maxLength={500} placeholder="https://…"
                  aria-label={`Link ${i + 1} URL`}
                  onChange={(e) => setLinks((cur) => cur.map((l, j) => j === i ? { ...l, url: e.target.value } : l))} />
                <Button type="button" variant="ghost" size="sm" disabled={!isOwner}
                  aria-label={`Remove link ${i + 1}`}
                  onClick={() => setLinks((cur) => cur.filter((_, j) => j !== i))}>Remove</Button>
              </div>
              {(link.platform === "website" || link.platform === "custom") && (
                <MediaPicker label={`Link ${i + 1} logo`} value={link.icon_url ?? ""}
                  disabled={!isOwner} square
                  guidance="Square logo, recommended 512×512. Empty shows a globe icon."
                  onChange={(url) => setLinks((cur) => cur.map((l, j) => j === i
                    ? { ...l, icon_url: url || undefined } : l))} />
              )}
            </div>
          ))}
          {isOwner && links.length < COMMUNITY_LINKS_MAX && (
            <Button type="button" variant="outline" size="sm"
              onClick={() => setLinks((cur) => [...cur, { platform: "custom", label: "", url: "" }])}>Add link</Button>
          )}
        </Field>
        {summary && (
          <WysiwygField surface="community-rules" label="Group rules" disabled={!isOwner}
            placeholder="Rules members agree to. Shown on About, linked before joining."
            value={rulesText} valuePt={rulesPt}
            onChange={(text, pt) => { setRulesText(text); setRulesPt(pt); }} />
        )}
        <Field label="Welcome message" htmlFor="settings-welcome">
          <Textarea id="settings-welcome" disabled={!isOwner} value={welcomeMessage} maxLength={2000} rows={4}
            onChange={(e) => setWelcomeMessage(e.target.value)}
            placeholder={"Welcome email body. {name} = member first name, {community} = community name. Empty = default."} />
        </Field>
        <GroupHeader>Membership</GroupHeader>
        <div className={formGridClass}>
          <Field label="Visibility" htmlFor="settings-visibility">
            <NativeSelect id="settings-visibility" value={visibility} disabled={!isOwner} onChange={(e) => setVisibility(e.target.value)}>
              <option value="public">Public</option>
              <option value="private">Private — members only</option>
            </NativeSelect>
          </Field>
          <Field label="Joining" htmlFor="settings-joining">
            <NativeSelect id="settings-joining" value={joinMode} disabled={!isOwner} onChange={(e) => setJoinMode(e.target.value)}>
              <option value="open">Open</option>
              <option value="invite">Invite only</option>
            </NativeSelect>
          </Field>
        </div>
        {isOwner && <p className={mutedClass}>Visibility/joining apply after email confirmation.</p>}
      </Card>

      <Card>
        <SectionHeader title="Broadcast email" />
        <div className={formGridClass}>
          <Field label="Broadcast email interval" htmlFor="settings-broadcast">
            <NativeSelect id="settings-broadcast" value={broadcastHours} disabled={!isOwner} onChange={(e)=>setBroadcastHours(Number(e.target.value))}>
              <option value={24}>At most daily</option><option value={72}>At most every 3 days</option><option value={168}>At most weekly</option></NativeSelect></Field>
        </div>
      </Card>

      <Card>
        <SectionHeader title={<>Email recap{!isOwner && <> <Badge variant="muted">Owner only</Badge></>}</>} />
        <p className={mutedClass}>Weekly plans get the recap on this day; daily plans get it every day at the same hour (Asia/Makassar). Cadence per plan lives in Plans.</p>
        <div className={formGridClass}>
          <Field label="Weekly recap day" htmlFor="settings-recap-day">
            <NativeSelect id="settings-recap-day" value={recapDay} disabled={!isOwner} onChange={(e)=>setRecapDay(Number(e.target.value))}>
              <option value={1}>Monday</option><option value={2}>Tuesday</option><option value={3}>Wednesday</option><option value={4}>Thursday</option><option value={5}>Friday</option><option value={6}>Saturday</option><option value={0}>Sunday</option></NativeSelect></Field>
          <Field label="Recap hour (Makassar)" htmlFor="settings-recap-hour">
            <NativeSelect id="settings-recap-hour" value={recapHour} disabled={!isOwner} onChange={(e)=>setRecapHour(Number(e.target.value))}>
              {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{String(h).padStart(2, "0")}:00</option>)}</NativeSelect></Field>
        </div>
      </Card>

      <Card>
        <SectionHeader title={<>Daily post quota{!isOwner && <> <Badge variant="muted">Owner only</Badge></>}</>} />
        <div className={formGridClass}>
          {([["standard", "Standard posts / day"], ["premium", "Premium posts / day"], ["vip", "VIP posts / day"]] as const).map(([key, label]) => (
            <Field label={label} htmlFor={`settings-quota-${key}`} key={key}>
              <Input id={`settings-quota-${key}`} type="number" min={0} max={1000} step={1} inputMode="numeric"
                value={quotas[key]} disabled={!isOwner}
                onChange={(e) => setQuotas((q) => ({ ...q, [key]: Math.max(0, Math.min(1000, Math.floor(Number(e.target.value) || 0))) }))} /></Field>
          ))}
        </div>
      </Card>

      <Card>
        <SectionHeader title={<>Referral reward{!isOwner && <> <Badge variant="muted">Owner only</Badge></>}</>} />
        <label className={checkLabelClass}>
          <input type="checkbox" className={checkInputClass} checked={referralEnabled} disabled={!isOwner} onChange={(e)=>setReferralEnabled(e.target.checked)} />
          <span><strong>Referral rewards on</strong></span>
        </label>
        <Field label="Reward days per paying referral" htmlFor="settings-referral-days">
          <Input id="settings-referral-days" type="number" min={1} max={365} step={1} inputMode="numeric" value={referralDays}
            disabled={!isOwner||!referralEnabled}
            onChange={(e)=>setReferralDays(Math.max(1,Math.min(365,Math.floor(Number(e.target.value)||30))))} /></Field>
      </Card>
      {isOwner && (
      <Card>
        <SectionHeader title="Ownership" />
        <p className={mutedClass}>Transfer to an admin; you stay admin.</p>
        {admins.filter(a=>!a.is_owner).map(a=>(
          <p key={a.user_id}>{a.display_name || a.email} ({a.email})
            <Button type="button" variant="ghost" size="sm" className="text-destructive hover:text-destructive" onClick={async()=>{
              if(!(await ask({title:"Transfer ownership?",body:`${a.email} becomes owner. This cannot be undone by you.`,confirmLabel:"Transfer ownership",danger:true})))return;
              try{ await call("members",{action:"transfer-owner",user_id:a.user_id}); notify("Ownership transferred."); }
              catch(e){ setError(e instanceof Error?e.message:"Transfer failed."); }
            }}>Make owner</Button></p>
        ))}
        {admins.filter(a=>!a.is_owner).length===0 && <p className={mutedClass}>No admin yet — promote one in Members.</p>}
      </Card>)}
      </>)}
      {subtab === "moderation" && (<>
      <Card>
        <SectionHeader title={<>Watched words{!isOwner && <> <Badge variant="muted">Owner only</Badge></>}</>} />
        <Field label="Watched words (held for review)" htmlFor="settings-watched-words">
          <Textarea id="settings-watched-words" disabled={!isOwner} value={watchedWords} maxLength={2000} rows={3} placeholder="judi online, pinjol ilegal"
            onChange={(e)=>setWatchedWords(e.target.value)} />
        </Field>
      </Card>

      <Card>
        <SectionHeader title={<>AutoMod{!isOwner && <> <Badge variant="muted">Owner only</Badge></>}</>} />
        <label className={checkLabelClass}>
          <input type="checkbox" className={checkInputClass} checked={automodEnabled} disabled={!isOwner} onChange={(e)=>setAutomodEnabled(e.target.checked)} />
          <span><strong>AutoMod on</strong></span>
        </label>
        <Field label="Blocked domains (subdomains included)" htmlFor="settings-blocked-domains">
          <Textarea id="settings-blocked-domains" value={blockedDomains} maxLength={4000} rows={3} placeholder={"spam.example\nscam-site.xyz"}
            disabled={!isOwner || !automodEnabled} onChange={(e)=>setBlockedDomains(e.target.value)} />
        </Field>
        <div className={formGridClass}>
          <label className={checkLabelClass}>
            <input type="checkbox" className={checkInputClass} checked={holdShorteners} disabled={!isOwner || !automodEnabled}
              onChange={(e)=>setHoldShorteners(e.target.checked)} />
            <span>Hold link shorteners (bit.ly, t.co, …)</span>
          </label>
          <Field label="Mention limit per item (0 = off)" htmlFor="settings-mention-limit">
            <NativeSelect id="settings-mention-limit" value={mentionLimit} disabled={!isOwner || !automodEnabled} onChange={(e)=>setMentionLimit(Number(e.target.value))}>
              <option value={0}>Off</option><option value={3}>3</option><option value={5}>5</option>
              <option value={10}>10</option><option value={20}>20</option></NativeSelect></Field>
        </div>
        <Disclosure title="Dry-run preview">
        <Field label="Sample post or comment" htmlFor="settings-dry-run">
          <Textarea id="settings-dry-run" value={dryRunText} maxLength={2000} rows={3}
          placeholder="Sample post…"
            onChange={(e)=>setDryRunText(e.target.value)} />
        </Field>
        <label className={checkLabelClass}>
          <input type="checkbox" className={checkInputClass} checked={dryRunTrusted} onChange={(e)=>setDryRunTrusted(e.target.checked)} />
          <span>Preview as trusted member</span>
        </label>
        {dryRunText.trim() && (() => {
          const v = dryRunPreview({ text: dryRunText, watchedWords, trusted: dryRunTrusted,
            config: { enabled: automodEnabled, blockedDomains: parseDomainList(blockedDomains),
              holdShorteners, mentionLimit, duplicateWindowHours: 24 } });
          return (
            <p className={mutedClass} role="status">
              {v.hold ? <>Held for review: <strong>{v.reasons.join("; ")}</strong></> : "Would publish (no hold)."}
              {" "}· {v.links} link{v.links === 1 ? "" : "s"} · {v.mentions} mentions
              {v.domains.length ? ` · domains: ${v.domains.join(", ")}` : ""}
              {" "}· duplicates not previewed.
            </p>
          );
        })()}
        </Disclosure>
      </Card>

      <Card>
        <SectionHeader title={<>Who can post{!isOwner && <> <Badge variant="muted">Owner only</Badge></>}</>} />
        <p className={mutedClass}>Until trusted (3 approvals) or Level 2: max 1 link, 2 @mentions. Staff/trusted publish immediately.</p>
        {POSTING_GATES.map((g) => (
          <label key={g.key} className="flex min-h-11 cursor-pointer items-start gap-3 py-2">
            <input type="radio" name="posting-gate" className={`${checkInputClass} mt-1`} checked={postingGate === g.key}
              disabled={!isOwner}
              onChange={() => setPostingGate(g.key)} />
            <span><strong>{g.label}</strong><br /><span className={mutedClass}>{g.tradeoff}</span></span>
          </label>
        ))}
        <label className="flex min-h-11 cursor-pointer items-start gap-3 py-2">
          <input type="checkbox" className={checkInputClass} checked={raidMode} disabled={!isOwner} onChange={(e) => setRaidMode(e.target.checked)} />
          <span><strong>Raid mode</strong><br /><span className={mutedClass}>Hold non-staff posts/comments; pause joins.</span></span>
        </label>
      </Card>
      </>)}
      {subtab === "levels" && (<>

      <Card>
        <SectionHeader title="Level gates" />
        <p className={mutedClass}>Minimum level per surface. Off = everyone. Staff bypass.{!isOwner && <> <Badge variant="muted">Owner only</Badge></>}</p>
        {([
          ["comment", "Who can comment"],
          ["leaderboard", "Who can see leaderboards"],
        ] as const).map(([key, label]) => (
          <div className="flex flex-wrap items-center justify-between gap-3 py-2" key={key}>
            <span className="text-sm font-medium">{label}</span>
            <span className="flex items-center gap-2" role="group" aria-label={label}>
              <Button type="button" variant="outline" size="icon" disabled={!isOwner || gateBusy === key || levelGates[key] <= 0}
                aria-label={`Lower ${label} level`}
                onClick={() => void saveLevelGate(key, levelGates[key] - 1)}>−</Button>
              <span>{levelGates[key] === 0 ? "Off" : `Level ${levelGates[key]}`}</span>
              <Button type="button" variant="outline" size="icon" disabled={!isOwner || gateBusy === key || levelGates[key] >= 9}
                aria-label={`Raise ${label} level`}
                onClick={() => void saveLevelGate(key, levelGates[key] + 1)}>+</Button>
            </span>
          </div>
        ))}
      </Card>

      <Card>
        <SectionHeader title={<>Levels{levelsDirty && <> <Badge variant="gold">Unsaved</Badge></>}{!isOwner && <> <Badge variant="muted">Owner only</Badge></>}</>} />
        <p className={mutedClass}>Thresholds must rise. Saving re-levels members immediately.</p>
        {levels.titles.map((title, i) => (
          <div className={formGridClass} key={i}>
            <Field label={`Level ${i + 1} name`} htmlFor={`settings-level-${i}-name`}>
              <Input id={`settings-level-${i}-name`} value={title} maxLength={40} disabled={!isOwner}
                aria-label={`Level ${i + 1} name`}
                onChange={(e) => setLevels((cur) => ({ ...cur, titles: cur.titles.map((t, j) => j === i ? e.target.value : t) }))} /></Field>
            <Field label={`Points to reach Level ${i + 1}`} htmlFor={`settings-level-${i}-points`}>
              <Input id={`settings-level-${i}-points`} type="number" min={0} step={1} inputMode="numeric"
                value={levels.thresholds[i]} disabled={!isOwner || i === 0}
                aria-label={`Points to reach Level ${i + 1}`}
                onChange={(e) => setLevels((cur) => ({ ...cur, thresholds: cur.thresholds.map((t, j) => j === i ? Math.floor(Number(e.target.value) || 0) : t) }))} /></Field>
          </div>
        ))}
        {!levelsCheck.ok && <ErrorAlert>{levelsCheck.error}</ErrorAlert>}
      </Card>
      </>)}
      {subtab === "analytics" && isOwner && <AnalyticsSettings notify={notify} />}
      {dirty && subtab !== "analytics" && (
        <StickySaveBar changes={changes} saving={busy}
          onSave={() => void save()} onDiscard={discard} />
      )}
    </>
  );
}
