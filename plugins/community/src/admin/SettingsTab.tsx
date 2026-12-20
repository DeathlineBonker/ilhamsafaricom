// Settings tab (Admin Depth C): identity, visibility, cover, join rules,
// moderation default, feed categories.
import { useEffect, useState } from "react";
import { call } from "./api";
import { MediaPicker } from "./MediaPicker";
import { WysiwygField } from "./WysiwygField";
import { COMMUNITY_LINKS_MAX, POSTING_GATES, parseCommunityLinks, parseLevelConfig, validateLevelConfig, type Category, type CategoryKind, type CommunityLink, type CommunitySummary, type LevelConfig, type PostingGate } from "../rules";
import { dryRunPreview, parseDomainList } from "../automod";
import { Button } from "../../../../src/components/ui/button";
import { Card } from "../../../../src/components/ui/card";
import { Input } from "../../../../src/components/ui/input";
import { Label } from "../../../../src/components/ui/label";
import { NativeSelect } from "../../../../src/components/ui/native-select";
import { Textarea } from "../../../../src/components/ui/textarea";
import { confirmDialog } from "../confirm-dialog";
import {
  Badge, Disclosure, EmptyState, ErrorAlert, Field, Row, SectionHeader,
  StickySaveBar, WindowTabs, actionsClass, checkInputClass, checkLabelClass,
  fieldClass, filtersClass, formGridClass, formatNumber, inlineEditClass,
  mutedClass,
} from "./window";

export function SettingsTab({ notify, onDirtyChange, summary: shellSummary }: {
  notify: (msg: string) => void;
  onDirtyChange: (dirty: boolean) => void;
  summary?: CommunitySummary | null;
}) {
  const [summary, setSummary] = useState<(CommunitySummary & { pending_confirmation?: Record<string,string> }) | null>(null);
  // Business settings are owner-only: read the server capability
  // answer (canCashierSettings = business.decide row), not is_owner.
  const isOwner = summary?.decisions?.is_owner === true;
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [descriptionPt, setDescriptionPt] = useState("");
  const [visibility, setVisibility] = useState("public");
  const [coverUrl, setCoverUrl] = useState("");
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
  const [postingGate, setPostingGate] = useState<PostingGate>("first-post");
  const [raidMode, setRaidMode] = useState(false);
  // Gate Stage 3: level gates, saved immediately per tap (0 = off).
  const [levelGates, setLevelGates] = useState({ post: 0, comment: 0, leaderboard: 0 });
  const [gateBusy, setGateBusy] = useState("");
  // Stage 8 slice 2: owner level names/thresholds, explicit save.
  const [levels, setLevels] = useState<LevelConfig>(() => parseLevelConfig(null));
  const [categories, setCategories] = useState<Category[]>([]);
  // One taxonomy manager, three kinds (phase C): feed categories keep
  // gate/slowmode; course/quest topics are labels only.
  const [catKind, setCatKind] = useState<CategoryKind>("feed");
  const loadCategories = (kind: CategoryKind) =>
    void call<Category[]>("categories", { action: "list", kind }).then(setCategories)
      .catch(() => setError("Could not load categories."));
  const [newCategory, setNewCategory] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [deletingCat, setDeletingCat] = useState("");
  const [catSearch, setCatSearch] = useState("");
  const [renaming, setRenaming] = useState("");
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
  const [renameLabel, setRenameLabel] = useState("");
  const ask = confirmDialog;
  // One group at a time; switching never drops unsaved edits (state
  // lives here, the sticky save bar stays visible across subtabs).
  const [subtab, setSubtab] = useState("general");
  // Changed-field count vs the saved snapshot, for the sticky save bar.
  const changes = !summary ? 0 : [
    name !== summary.community.name,
    description !== summary.community.description || descriptionPt !== (summary.community.description_pt ?? ""),
    visibility !== summary.community.visibility,
    coverUrl !== summary.community.cover_url,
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
    postingGate !== (summary.community.posting_gate ?? "first-post"),
    raidMode !== (summary.community.raid_mode === 1),
    ...(() => { const saved = parseLevelConfig(summary.community.level_config);
      return levels.titles.map((t, i) => t !== saved.titles[i] || levels.thresholds[i] !== saved.thresholds[i]); })(),
  ].filter(Boolean).length;
  const dirty = changes > 0;
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  useEffect(() => {
    // Shell already loaded the summary (Stage 8 perf): reuse it, only
    // fetch categories. Fall back to fetching when shell has none yet.
    const apply = (data: CommunitySummary) => {
      setSummary(data);
      setName(data.community.name);
      setDescription(data.community.description);
      setDescriptionPt(data.community.description_pt ?? "");
      setVisibility(data.community.visibility);
      setCoverUrl(data.community.cover_url); setLogoUrl(data.community.logo_url ?? ""); setTagline(data.community.tagline ?? ""); setAccentColor(data.community.accent_color ?? "");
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
      setPostingGate(data.community.posting_gate ?? "first-post");
      setRaidMode(data.community.raid_mode === 1);
      setLevelGates({
        post: 0,
        comment: data.community.comment_min_level ?? 0,
        leaderboard: data.community.leaderboard_min_level ?? 0,
      });
      setLevels(parseLevelConfig(data.community.level_config));
    };
    if (shellSummary) apply(shellSummary);
    else void call<CommunitySummary>("summary", {}).then(apply)
      .catch(() => setError("Could not load settings."));
    void call<Category[]>("categories", { action: "list", kind: "feed" }).then(setCategories).catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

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
        name, description, description_pt: descriptionPt, visibility, cover_url: coverUrl, logo_url: logoUrl, tagline, accent_color: accentColor,
        links: links.filter((l) => l.label.trim() && l.url.trim()), rules_pt: rulesPt, welcome_message: welcomeMessage,
        join_mode: joinMode, quota_standard: quotas.standard, quota_premium: quotas.premium, quota_vip: quotas.vip, referral_enabled: referralEnabled, referral_reward_days: referralDays, watched_words: watchedWords, automod_enabled: automodEnabled, automod_blocked_domains: blockedDomains, automod_hold_shorteners: holdShorteners, automod_mention_limit: mentionLimit, broadcast_min_interval_hours: broadcastHours,
        posting_gate: postingGate, raid_mode: raidMode,
        ...(levelsDirty && levelsCheck.ok ? { level_config: levelsCheck.config } : {}),
      });
      setSummary(data as never);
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
    setVisibility(c.visibility); setCoverUrl(c.cover_url); setLogoUrl(c.logo_url ?? ""); setTagline(c.tagline ?? ""); setAccentColor(c.accent_color ?? ""); setJoinMode(c.join_mode);
    setLinks(parseCommunityLinks(c.links_json)); setRulesPt(c.rules_pt ?? ""); setWelcomeMessage(c.welcome_message ?? "");
    setQuotas({ standard: c.quota_standard ?? 0, premium: c.quota_premium ?? 0, vip: c.quota_vip ?? 0 });
    setReferralEnabled(c.referral_enabled !== 0); setReferralDays(c.referral_reward_days ?? 30);
    setWatchedWords(c.watched_words ?? ""); setAutomodEnabled(c.automod_enabled !== 0);
    setBlockedDomains(c.automod_blocked_domains ?? ""); setHoldShorteners(c.automod_hold_shorteners !== 0);
    setMentionLimit(c.automod_mention_limit ?? 5); setBroadcastHours(c.broadcast_min_interval_hours ?? 72);
    setPostingGate(c.posting_gate ?? "first-post"); setRaidMode(c.raid_mode === 1);
    setLevels(parseLevelConfig(c.level_config));
    setError("");
  };

  return (
    <>
      <WindowTabs
        tabs={[["general", "General"], ["moderation", "Moderation"], ["levels", "Levels"], ["categories", "Categories"]]}
        active={subtab} onChange={setSubtab} />
      {error && <ErrorAlert>{error}</ErrorAlert>}
      {subtab === "general" && (<>
      <Card className="mt-5 p-5">
        <SectionHeader title={<>Community settings{dirty && <> <Badge variant="gold">Unsaved</Badge></>}{!isOwner && <> <Badge variant="muted">Owner only</Badge></>}</>} />
        {!summary && !error && <p className={mutedClass} role="status">Loading settings…</p>}
        {summary && (
          <p className={mutedClass}>/community/{summary.community.slug} · slug locked at setup · {formatNumber(summary.member_count)} members</p>
        )}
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
        <MediaPicker label="Cover image" value={coverUrl} onChange={setCoverUrl} disabled={!isOwner} guidance="Banner, recommended 1084×576." />
        <MediaPicker label="Community logo" value={logoUrl} onChange={setLogoUrl} disabled={!isOwner} square guidance="Square logo, recommended 512×512. Empty uses the cover, then initials." />
        <Field label="Tagline" htmlFor="settings-tagline">
          <Input id="settings-tagline" disabled={!isOwner} value={tagline} maxLength={150}
            onChange={(e) => setTagline(e.target.value)} placeholder="Short description for the rail and search results" />
        </Field>
        <Field label="Accent color" htmlFor="settings-accent">
          <div className="flex items-center gap-3">
            <input id="settings-accent" type="color" disabled={!isOwner} value={accentColor || "#3f5244"}
              onChange={(e) => setAccentColor(e.target.value)} aria-label="Accent color picker" />
            <Input disabled={!isOwner} value={accentColor} maxLength={7} placeholder="#3f5244 (empty = default)"
              onChange={(e) => setAccentColor(e.target.value)} aria-label="Accent color hex" />
            {accentColor && <span aria-hidden="true" className="rounded px-3 py-1 text-sm text-white" style={{ background: accentColor }}>Preview</span>}
          </div>
        </Field>
        <Field label={`Community links (max ${COMMUNITY_LINKS_MAX}, shown in rail and About)`}>
          {links.map((link, i) => (
            <div className="flex items-center gap-2" key={i}>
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
          ))}
          {isOwner && links.length < COMMUNITY_LINKS_MAX && (
            <Button type="button" variant="outline" size="sm"
              onClick={() => setLinks((cur) => [...cur, { label: "", url: "" }])}>Add link</Button>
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

      <Card className="mt-5 p-5">
        <SectionHeader title="Broadcast email" />
        <div className={formGridClass}>
          <Field label="Broadcast email interval" htmlFor="settings-broadcast">
            <NativeSelect id="settings-broadcast" value={broadcastHours} disabled={!isOwner} onChange={(e)=>setBroadcastHours(Number(e.target.value))}>
              <option value={24}>At most daily</option><option value={72}>At most every 3 days</option><option value={168}>At most weekly</option></NativeSelect></Field>
        </div>
      </Card>

      <Card className="mt-5 p-5">
        <SectionHeader title={<>Daily post quota{!isOwner && <> <Badge variant="muted">Owner only</Badge></>}</>} />
        <p className={mutedClass}>Posts/day per plan (Asia/Makassar). 0 = unlimited. Staff exempt; comments not counted.</p>
        <div className={formGridClass}>
          {([["standard", "Standard posts / day"], ["premium", "Premium posts / day"], ["vip", "VIP posts / day"]] as const).map(([key, label]) => (
            <Field label={label} htmlFor={`settings-quota-${key}`} key={key}>
              <Input id={`settings-quota-${key}`} type="number" min={0} max={1000} step={1} inputMode="numeric"
                value={quotas[key]} disabled={!isOwner}
                onChange={(e) => setQuotas((q) => ({ ...q, [key]: Math.max(0, Math.min(1000, Math.floor(Number(e.target.value) || 0))) }))} /></Field>
          ))}
        </div>
      </Card>

      <Card className="mt-5 p-5">
        <SectionHeader title={<>Referral reward{!isOwner && <> <Badge variant="muted">Owner only</Badge></>}</>} />
        <p className={mutedClass}>Referrer gets free days when a referred member first pays. No payout; self-referral excluded.</p>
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
      <Card className="mt-5 p-5">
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
      <Card className="mt-5 p-5">
        <SectionHeader title="Watched words" />
        <Field label="Watched words (held for review)" htmlFor="settings-watched-words">
          <Textarea id="settings-watched-words" value={watchedWords} maxLength={2000} rows={3} placeholder="judi online, pinjol ilegal"
            onChange={(e)=>setWatchedWords(e.target.value)} />
        </Field>
      </Card>

      <Card className="mt-5 p-5">
        <SectionHeader title="AutoMod" />
        <p className={mutedClass}>Holds for review — never deletes/bans. Blocked domains hold everyone; other holds spare trusted. Staff publish.</p>
        <label className={checkLabelClass}>
          <input type="checkbox" className={checkInputClass} checked={automodEnabled} onChange={(e)=>setAutomodEnabled(e.target.checked)} />
          <span><strong>AutoMod on</strong></span>
        </label>
        <Field label="Blocked domains (subdomains included)" htmlFor="settings-blocked-domains">
          <Textarea id="settings-blocked-domains" value={blockedDomains} maxLength={4000} rows={3} placeholder={"spam.example\nscam-site.xyz"}
            disabled={!automodEnabled} onChange={(e)=>setBlockedDomains(e.target.value)} />
        </Field>
        <div className={formGridClass}>
          <label className={checkLabelClass}>
            <input type="checkbox" className={checkInputClass} checked={holdShorteners} disabled={!automodEnabled}
              onChange={(e)=>setHoldShorteners(e.target.checked)} />
            <span>Hold link shorteners (bit.ly, t.co, …)</span>
          </label>
          <Field label="Mention limit per item (0 = off)" htmlFor="settings-mention-limit">
            <NativeSelect id="settings-mention-limit" value={mentionLimit} disabled={!automodEnabled} onChange={(e)=>setMentionLimit(Number(e.target.value))}>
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

      <Card className="mt-5 p-5">
        <SectionHeader title="Who can post" />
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
          <input type="checkbox" className={checkInputClass} checked={raidMode} onChange={(e) => setRaidMode(e.target.checked)} />
          <span><strong>Raid mode</strong><br /><span className={mutedClass}>Hold non-staff posts/comments; pause joins.</span></span>
        </label>
      </Card>
      </>)}
      {subtab === "levels" && (<>

      <Card className="mt-5 p-5">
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

      <Card className="mt-5 p-5">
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
      {subtab === "categories" && (<>

      <Card className="mt-5 p-5">
        <SectionHeader title={<>{catKind === "feed" ? "Feed categories" : catKind === "course" ? "Course topics" : "Quest topics"}<span className={mutedClass}> ({formatNumber(categories.length)})</span></>} />
        <WindowTabs
          tabs={[["feed", "Feed categories"], ["course", "Course topics"], ["quest", "Quest topics"]]}
          active={catKind}
          onChange={(id) => { setCatKind(id as CategoryKind); setCatSearch(""); setRenaming(""); loadCategories(id as CategoryKind); }} />
        <p className={mutedClass}>{catKind === "feed"
          ? "Audience/level/read-only: Access tab."
          : "Labels for organizing courses and quests. Topics never gate access."}</p>
        <div className={filtersClass}>
          <Label htmlFor="settings-cat-search">Search categories</Label>
          <Input id="settings-cat-search" placeholder="Search categories" value={catSearch} className="min-w-48 flex-1"
            onChange={(e) => setCatSearch(e.target.value)} />
          <Label htmlFor="settings-cat-new">{catKind === "feed" ? "New category" : "New topic"}</Label>
          <Input id="settings-cat-new" placeholder={catKind === "feed" ? "New category" : "New topic"} value={newCategory} maxLength={60} className="min-w-48 flex-1"
            onChange={(e) => setNewCategory(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && newCategory.trim()) {
                void call<Category[]>("categories", { action: "create", label: newCategory, kind: catKind })
                  .then((rows) => { setCategories(rows); setNewCategory(""); notify(catKind === "feed" ? "Category added." : "Topic added."); })
                  .catch(() => setError("Could not add category."));
              }
            }} />
          <Button type="button" variant="outline" size="sm" disabled={!newCategory.trim()} onClick={() => {
            void call<Category[]>("categories", { action: "create", label: newCategory, kind: catKind })
              .then((rows) => { setCategories(rows); setNewCategory(""); notify(catKind === "feed" ? "Category added." : "Topic added."); })
              .catch(() => setError("Could not add category."));
          }}>{catKind === "feed" ? "Add category" : "Add topic"}</Button>
        </div>
        {categories.length === 0 && <EmptyState>{catKind === "feed" ? "No categories yet." : "No topics yet."}</EmptyState>}
        {categories
          .filter((c) => c.label.toLowerCase().includes(catSearch.trim().toLowerCase()))
          .map((c) => {
            const idx = categories.findIndex((x) => x.id === c.id);
            const move = (direction: "up" | "down") =>
              void call<Category[]>("categories", { action: "reorder", id: c.id, direction })
                .then(setCategories).catch(() => setError("Could not reorder."));
            return (
              <Row
                key={c.id}
                title={renaming === c.id ? (
                  <span className={inlineEditClass}>
                    <Input aria-label="Category name" value={renameLabel} maxLength={60} autoFocus className="min-w-40 flex-1"
                      onChange={(e) => setRenameLabel(e.target.value)}
                      onKeyDown={(e) => { if (e.key === "Escape") setRenaming(""); }} />
                    <Button type="button" variant="outline" size="sm" disabled={!renameLabel.trim()} onClick={() => {
                      void call<Category[]>("categories", { action: "rename", id: c.id, label: renameLabel.trim() })
                        .then((rows) => { setCategories(rows); setRenaming(""); notify("Category renamed."); })
                        .catch((e) => setError(e instanceof Error ? e.message : "Rename failed."));
                    }}>Save</Button>
                    <Button type="button" variant="ghost" size="sm" onClick={() => setRenaming("")}>Cancel</Button>
                  </span>
                ) : c.label}
                badges={<>
                  <Badge variant="muted">{formatNumber(c.post_count ?? 0)} {catKind === "feed" ? "posts" : catKind === "course" ? "courses" : "quests"}</Badge>
                  {catKind === "feed" && (
                    <Badge variant="neutral">{c.gate_tier === "free" || !c.gate_tier ? "Free" : c.gate_tier === "member" ? "Members" : c.gate_tier === "premium" ? "Premium" : "VIP"}{(c.gate_level ?? 0) > 0 ? ` · Level ${c.gate_level}` : ""}{c.gate_read_only ? " · Read-only" : ""}</Badge>
                  )}
                </>}
                meta={<>/{c.slug}</>}
                actions={<>
                  <Button type="button" variant="ghost" size="sm" aria-label={`Move ${c.label} up`} disabled={idx <= 0}
                    onClick={() => move("up")}>↑</Button>
                  <Button type="button" variant="ghost" size="sm" aria-label={`Move ${c.label} down`} disabled={idx >= categories.length - 1}
                    onClick={() => move("down")}>↓</Button>
                  <Button type="button" variant="ghost" size="sm" onClick={() => { setRenaming(c.id); setRenameLabel(c.label); }}>Rename</Button>
                  {catKind === "feed" && (
                  <NativeSelect aria-label={`Slowmode for ${c.label}`} value={String(c.slowmode_seconds ?? 0)}
                    onChange={(e) => void call<Category[]>("categories", { action: "slowmode", id: c.id, slowmode_seconds: Number(e.target.value) })
                      .then((rows) => { setCategories(rows); notify("Slowmode saved."); })
                      .catch(() => setError("Could not save slowmode."))}>
                    <option value="0">Slowmode off</option>
                    <option value="60">Slowmode 1m</option>
                    <option value="300">Slowmode 5m</option>
                    <option value="900">Slowmode 15m</option>
                    <option value="3600">Slowmode 1h</option>
                  </NativeSelect>
                  )}
                  <Button type="button" variant="ghost" size="sm" className="text-destructive hover:text-destructive" disabled={deletingCat === c.id} onClick={async () => {
                    const n = c.post_count ?? 0;
                    if (!(await ask({ title: `Delete ${catKind === "feed" ? "category" : "topic"} "${c.label}"?`, body: n > 0 ? (catKind === "feed" ? `${n} post${n === 1 ? "" : "s"} in it become uncategorized.` : `${n} ${catKind}${n === 1 ? "" : "s"} lose this topic.`) + " This cannot be undone." : "This cannot be undone.", confirmLabel: catKind === "feed" ? "Delete category" : "Delete topic", danger: true }))) return;
                    setDeletingCat(c.id);
                    try {
                      setCategories(await call<Category[]>("categories", { action: "delete", id: c.id }));
                      notify("Category deleted.");
                    } catch { setError("Could not delete category."); } finally { setDeletingCat(""); }
                  }}>Delete</Button>
                </>}
              />
            );
          })}
      </Card>
      </>)}
      {dirty && (
        <StickySaveBar changes={changes} saving={busy}
          onSave={() => void save()} onDiscard={discard} />
      )}
    </>
  );
}
