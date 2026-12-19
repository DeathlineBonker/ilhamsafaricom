// Settings tab (Admin Depth C): identity, visibility, cover, join rules,
// moderation default, feed categories.
import { useEffect, useState } from "react";
import { call } from "./api";
import { MediaPicker } from "./MediaPicker";
import { WysiwygField } from "./WysiwygField";
import { POSTING_GATES, parseLevelConfig, validateLevelConfig, type Category, type CommunitySummary, type LevelConfig, type PostingGate } from "../rules";
import { dryRunPreview, parseDomainList } from "../automod";
import { Badge, Disclosure, EmptyState, Row, SectionHeader, StickySaveBar, WindowTabs, useConfirm } from "./ui";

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
  const [newCategory, setNewCategory] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [deletingCat, setDeletingCat] = useState("");
  const [catSearch, setCatSearch] = useState("");
  const [renaming, setRenaming] = useState("");
  const [admins, setAdmins] = useState<{user_id:string;email:string;display_name:string;is_admin?:number;is_owner?:number}[]>([]);
  // Transfer candidates: community admins by membership role
  // (server's LIVE is_admin field); no mirror decides this list.
  useEffect(()=>{ void call<any>("members",{action:"list",page_size:100}).then(r=>setAdmins((r.members??[]).filter((m:any)=>m.is_admin===1))).catch(()=>{}); },[]);
  const [renameLabel, setRenameLabel] = useState("");
  const [dialog, ask] = useConfirm();
  // One group at a time; switching never drops unsaved edits (state
  // lives here, the sticky save bar stays visible across subtabs).
  const [subtab, setSubtab] = useState("general");
  // Changed-field count vs the saved snapshot, for the sticky save bar.
  const changes = !summary ? 0 : [
    name !== summary.community.name,
    description !== summary.community.description || descriptionPt !== (summary.community.description_pt ?? ""),
    visibility !== summary.community.visibility,
    coverUrl !== summary.community.cover_url,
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
      setCoverUrl(data.community.cover_url);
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
    void call<Category[]>("categories", { action: "list" }).then(setCategories).catch(() => undefined);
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
      if (!(await ask({ title: "Make the community private?", body: `Visitors will no longer read the feed; only the ${summary.member_count} members see inside. Search engines will drop the pages.`, confirmLabel: "Make private", danger: true }))) return;
    }
    if (summary && joinMode === "invite" && summary.community.join_mode !== "invite") {
      if (!(await ask({ title: "Switch to invite-only joining?", body: "New people can no longer join free; they will need an invite link from Plans & Invites.", confirmLabel: "Invite only", danger: true }))) return;
    }
    setBusy(true);
    setError("");
    try {
      const data = await call<CommunitySummary>("update", {
        name, description, description_pt: descriptionPt, visibility, cover_url: coverUrl,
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
    setVisibility(c.visibility); setCoverUrl(c.cover_url); setJoinMode(c.join_mode);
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
      {dialog}
      <WindowTabs className="cm-settings-subtabs"
        tabs={[["general", "General"], ["moderation", "Moderation"], ["levels", "Levels"], ["categories", "Categories"]]}
        active={subtab} onChange={setSubtab} />
      {error && <p className="cm-error">{error}</p>}
      {subtab === "general" && (<>
      <div className="cm-card">
        <SectionHeader title={<>Community settings{dirty && <> <Badge variant="gold">Unsaved</Badge></>}</>} />
        {summary && (
          <p className="cm-muted">/community/{summary.community.slug} · slug locked at setup · {summary.member_count} members</p>
        )}
        <label htmlFor="cm-name">Community name</label>
        <input id="cm-name" disabled={!isOwner} value={name} maxLength={80}
          onChange={(e) => setName(e.target.value)} />
        <label>Description</label>
        {summary && (
          <WysiwygField surface="community-description" label="Description"
            placeholder="What is this community for? Type / for commands"
            value={description} valuePt={descriptionPt}
            onChange={(text, pt) => { setDescription(text); setDescriptionPt(pt); }} />
        )}
        <MediaPicker label="Cover image" value={coverUrl} onChange={setCoverUrl} />
        <div className="cm-form-grid">
          <div className="cm-field">
            <label>Visibility</label>
            <select value={visibility} disabled={!isOwner} onChange={(e) => setVisibility(e.target.value)}>
              <option value="public">Public — anyone can read the feed</option>
              <option value="private">Private — only members see inside</option>
            </select>
          </div>
          <div className="cm-field">
            <label>Joining</label>
            <select value={joinMode} disabled={!isOwner} onChange={(e) => setJoinMode(e.target.value)}>
              <option value="open">Open — anyone can join free</option>
              <option value="invite">Invite only</option>
            </select>
          </div>
        </div>
        {!isOwner
          ? <p className="cm-muted">Business settings are owner-only; staff can change raid mode, watched words, and AutoMod.</p>
          : <p className="cm-muted">Changing visibility or joining sends a confirmation email; it applies only after you confirm.</p>}
      </div>

      <div className="cm-card">
        <SectionHeader title="Broadcast email" />
        <div className="cm-form-grid">
          <div className="cm-field"><label>Broadcast email interval</label>
            <select value={broadcastHours} disabled={!isOwner} onChange={(e)=>setBroadcastHours(Number(e.target.value))}>
              <option value={24}>At most daily</option><option value={72}>At most every 3 days</option><option value={168}>At most weekly</option></select></div>
        </div>
      </div>

      <div className="cm-card">
        <SectionHeader title="Daily post quota" />
        <p className="cm-muted">Max new posts per member per day, per plan — 0 = unlimited.</p>
        <Disclosure title="How it works">
          <p className="cm-muted">Owner only. Counted per Asia/Makassar day; staff are exempt and comments are not counted. Premium and VIP held content is also reviewed first in the moderation queue.</p>
        </Disclosure>
        <div className="cm-form-grid">
          {([["standard", "Standard posts / day"], ["premium", "Premium posts / day"], ["vip", "VIP posts / day"]] as const).map(([key, label]) => (
            <div className="cm-field" key={key}><label>{label} (0 = unlimited)</label>
              <input type="number" min={0} max={1000} step={1} inputMode="numeric"
                value={quotas[key]} disabled={!isOwner}
                onChange={(e) => setQuotas((q) => ({ ...q, [key]: Math.max(0, Math.min(1000, Math.floor(Number(e.target.value) || 0))) }))} /></div>
          ))}
        </div>
        {!isOwner && <p className="cm-muted">Only the community owner can change the daily post quota.</p>}
      </div>

      <div className="cm-card">
        <SectionHeader title="Referral reward" />
        <p className="cm-muted">When a referred member first pays, the referrer gets free days of the same plan.</p>
        <Disclosure title="How it works">
          <p className="cm-muted">Owner only. Members share their invite link; when a new member who joined through it first pays for Premium or VIP, the member who shared gets this many days of the same plan, added to their expiry. No payout. One person counts once; self-referral never counts.</p>
        </Disclosure>
        <label style={{display:"flex",gap:10,alignItems:"center",padding:"8px 0",cursor:"pointer"}}>
          <input type="checkbox" checked={referralEnabled} disabled={!isOwner} onChange={(e)=>setReferralEnabled(e.target.checked)} />
          <span><strong>Referral rewards on</strong></span>
        </label>
        <div className="cm-field"><label>Reward days per paying referral</label>
          <input type="number" min={1} max={365} step={1} inputMode="numeric" value={referralDays}
            disabled={!isOwner||!referralEnabled}
            onChange={(e)=>setReferralDays(Math.max(1,Math.min(365,Math.floor(Number(e.target.value)||30))))} /></div>
        {!isOwner && <p className="cm-muted">Only the community owner can change referral rewards.</p>}
      </div>
      {isOwner && (
      <div className="cm-card">
        <SectionHeader title="Ownership" />
        <p className="cm-muted">You are the community owner. Transfer ownership to a community admin; you stay an admin afterwards.</p>
        {admins.filter(a=>!a.is_owner).map(a=>(
          <p key={a.user_id}>{a.display_name || a.email} ({a.email})
            <button type="button" className="cm-danger" onClick={async()=>{
              if(!(await ask({title:"Transfer ownership?",body:`${a.email} becomes owner. This cannot be undone by you.`,confirmLabel:"Transfer ownership",danger:true})))return;
              try{ await call("members",{action:"transfer-owner",user_id:a.user_id}); notify("Ownership transferred."); }
              catch(e){ setError(e instanceof Error?e.message:"Transfer failed."); }
            }}>Make owner</button></p>
        ))}
        {admins.filter(a=>!a.is_owner).length===0 && <p className="cm-muted">No community admin to transfer to yet — raise a member to admin in Members first.</p>}
      </div>)}
      </>)}
      {subtab === "moderation" && (<>
      <div className="cm-card">
        <SectionHeader title="Watched words" />
        <label>Watched words (one per line or comma — held for review)</label>
        <textarea value={watchedWords} maxLength={2000} rows={3} placeholder="judi online, pinjol ilegal"
          onChange={(e)=>setWatchedWords(e.target.value)} />
      </div>

      <div className="cm-card">
        <SectionHeader title="AutoMod" />
        <p className="cm-muted">Holds suspicious posts/comments for review — never deletes or bans.</p>
        <Disclosure title="How it works">
          <p className="cm-muted">Blocked domains hold even trusted members; shorteners, mention floods, and duplicates (same text within 24h) spare trusted members. Staff always publish.</p>
        </Disclosure>
        <label style={{display:"flex",gap:10,alignItems:"center",padding:"8px 0",cursor:"pointer"}}>
          <input type="checkbox" checked={automodEnabled} onChange={(e)=>setAutomodEnabled(e.target.checked)} />
          <span><strong>AutoMod on</strong></span>
        </label>
        <label>Blocked domains (one per line — subdomains included)</label>
        <textarea value={blockedDomains} maxLength={4000} rows={3} placeholder={"spam.example\nscam-site.xyz"}
          disabled={!automodEnabled} onChange={(e)=>setBlockedDomains(e.target.value)} />
        <div className="cm-form-grid">
          <label style={{display:"flex",gap:10,alignItems:"center",padding:"8px 0",cursor:"pointer"}}>
            <input type="checkbox" checked={holdShorteners} disabled={!automodEnabled}
              onChange={(e)=>setHoldShorteners(e.target.checked)} />
            <span>Hold link shorteners (bit.ly, t.co, …)</span>
          </label>
          <div className="cm-field"><label>Mention limit per item (0 = off)</label>
            <select value={mentionLimit} disabled={!automodEnabled} onChange={(e)=>setMentionLimit(Number(e.target.value))}>
              <option value={0}>Off</option><option value={3}>3</option><option value={5}>5</option>
              <option value={10}>10</option><option value={20}>20</option></select></div>
        </div>
        <Disclosure title="Dry-run preview" hint="Test a sample against the settings above (unsaved included) — nothing is posted">
        <label>Sample post or comment</label>
        <textarea value={dryRunText} maxLength={2000} rows={3}
          placeholder="Paste a sample post, e.g. check bit.ly/xyz @a @b @c @d @e @f"
          onChange={(e)=>setDryRunText(e.target.value)} />
        <label style={{display:"flex",gap:10,alignItems:"center",padding:"8px 0",cursor:"pointer"}}>
          <input type="checkbox" checked={dryRunTrusted} onChange={(e)=>setDryRunTrusted(e.target.checked)} />
          <span>Preview as trusted member</span>
        </label>
        {dryRunText.trim() && (() => {
          const v = dryRunPreview({ text: dryRunText, watchedWords, trusted: dryRunTrusted,
            config: { enabled: automodEnabled, blockedDomains: parseDomainList(blockedDomains),
              holdShorteners, mentionLimit, duplicateWindowHours: 24 } });
          return (
            <p className="cm-muted" role="status">
              {v.hold ? <>Held for review: <strong>{v.reasons.join("; ")}</strong></> : "Would publish (no hold)."}
              {" "}· {v.links} link{v.links === 1 ? "" : "s"} · {v.mentions} mentions
              {v.domains.length ? ` · domains: ${v.domains.join(", ")}` : ""}
              {" "}· duplicate check needs the live feed, not previewed.
            </p>
          );
        })()}
        </Disclosure>
      </div>

      <div className="cm-card">
        <SectionHeader title="Who can post" />
        <p className="cm-muted">Trusted members and staff always publish immediately.</p>
        <Disclosure title="How it works">
          <p className="cm-muted">New members can always comment to help others first. Trusted means 3 approved items, or trusted by you. Until trusted or Level 2, members are sandboxed: max 1 link and 2 @mentions per item, excess waits for review.</p>
        </Disclosure>
        {POSTING_GATES.map((g) => (
          <label key={g.key} style={{ display: "flex", gap: 10, justifyContent: "flex-start", alignItems: "flex-start", padding: "10px 0", cursor: "pointer" }}>
            <input type="radio" name="posting-gate" checked={postingGate === g.key}
              disabled={!isOwner}
              onChange={() => setPostingGate(g.key)} style={{ marginTop: 3 }} />
            <span><strong>{g.label}</strong><br /><span className="cm-muted">{g.tradeoff}</span></span>
          </label>
        ))}
        <label style={{ display: "flex", gap: 10, justifyContent: "flex-start", alignItems: "flex-start", padding: "10px 0", cursor: "pointer" }}>
          <input type="checkbox" checked={raidMode} onChange={(e) => setRaidMode(e.target.checked)} style={{ marginTop: 3 }} />
          <span><strong>Raid mode</strong><br /><span className="cm-muted">Emergency brake: hold every non-staff post/comment for approval, and pause new joins.</span></span>
        </label>
        <Disclosure title="How it works">
          <p className="cm-muted">Raid mode holds links too. If Turnstile keys are configured (TURNSTILE_SITE_KEY + TURNSTILE_SECRET_KEY), new joins pass one verification instead of pausing. Turn it off when the raid passes.</p>
        </Disclosure>
      </div>
      </>)}
      {subtab === "levels" && (<>

      <div className="cm-card">
        <SectionHeader title="Level gates" />
        <p className="cm-muted">Minimum member level (XP) per surface — each tap saves immediately.</p>
        <Disclosure title="How it works">
          <p className="cm-muted">Off = every member. Staff always bypass. Owner-only (gate decision).</p>
        </Disclosure>
        {([
          ["comment", "Who can comment"],
          ["leaderboard", "Who can see leaderboards"],
        ] as const).map(([key, label]) => (
          <div className="cm-level-gate" key={key}>
            <span className="cm-level-gate__label">{label}</span>
            <span className="cm-stepper" role="group" aria-label={label}>
              <button type="button" disabled={!isOwner || gateBusy === key || levelGates[key] <= 0}
                aria-label={`Lower ${label} level`}
                onClick={() => void saveLevelGate(key, levelGates[key] - 1)}>−</button>
              <span>{levelGates[key] === 0 ? "Off" : `Level ${levelGates[key]}`}</span>
              <button type="button" disabled={!isOwner || gateBusy === key || levelGates[key] >= 9}
                aria-label={`Raise ${label} level`}
                onClick={() => void saveLevelGate(key, levelGates[key] + 1)}>+</button>
            </span>
          </div>
        ))}
      </div>

      <div className="cm-card">
        <SectionHeader title={<>Levels{levelsDirty && <> <Badge variant="gold">Unsaved</Badge></>}</>} />
        <p className="cm-muted">Name and points needed for each level; saving applies everywhere at once.</p>
        <Disclosure title="How it works">
          <p className="cm-muted">Level 1 always starts at 0 and thresholds must rise level by level. Saving applies to leaderboard, gates, and profiles, and members re-level immediately, with no notification spam. Owner-only.</p>
        </Disclosure>
        {levels.titles.map((title, i) => (
          <div className="cm-form-grid" key={i}>
            <div className="cm-field"><label>Level {i + 1} name</label>
              <input value={title} maxLength={40} disabled={!isOwner}
                aria-label={`Level ${i + 1} name`}
                onChange={(e) => setLevels((cur) => ({ ...cur, titles: cur.titles.map((t, j) => j === i ? e.target.value : t) }))} /></div>
            <div className="cm-field"><label>Points to reach Level {i + 1}</label>
              <input type="number" min={0} step={1} inputMode="numeric"
                value={levels.thresholds[i]} disabled={!isOwner || i === 0}
                aria-label={`Points to reach Level ${i + 1}`}
                onChange={(e) => setLevels((cur) => ({ ...cur, thresholds: cur.thresholds.map((t, j) => j === i ? Math.floor(Number(e.target.value) || 0) : t) }))} /></div>
          </div>
        ))}
        {!levelsCheck.ok && <p className="cm-error">{levelsCheck.error}</p>}
        {!isOwner && <p className="cm-muted">Only the community owner can change level names and thresholds.</p>}
      </div>
      </>)}
      {subtab === "categories" && (<>

      <div className="cm-card">
        <SectionHeader title={<>Feed categories<span className="cm-muted"> ({categories.length})</span></>} />
        <p className="cm-muted">Audience, level, and read-only per category live in the Access tab.</p>
        <div className="cm-filters">
          <input aria-label="Search categories" placeholder="Search categories" value={catSearch}
            onChange={(e) => setCatSearch(e.target.value)} />
          <input id="cm-cat" aria-label="New category" placeholder="New category" value={newCategory} maxLength={60}
            onChange={(e) => setNewCategory(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && newCategory.trim()) {
                void call<Category[]>("categories", { action: "create", label: newCategory })
                  .then((rows) => { setCategories(rows); setNewCategory(""); notify("Category added."); })
                  .catch(() => setError("Could not add category."));
              }
            }} />
          <button type="button" className="cm-secondary" disabled={!newCategory.trim()} onClick={() => {
            void call<Category[]>("categories", { action: "create", label: newCategory })
              .then((rows) => { setCategories(rows); setNewCategory(""); notify("Category added."); })
              .catch(() => setError("Could not add category."));
          }}>Add category</button>
        </div>
        {categories.length === 0 && <EmptyState>No categories yet. Add the first one above.</EmptyState>}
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
                  <span className="cm-inline-edit">
                    <input aria-label="Category name" value={renameLabel} maxLength={60} autoFocus
                      onChange={(e) => setRenameLabel(e.target.value)}
                      onKeyDown={(e) => { if (e.key === "Escape") setRenaming(""); }} />
                    <button type="button" className="cm-secondary" disabled={!renameLabel.trim()} onClick={() => {
                      void call<Category[]>("categories", { action: "rename", id: c.id, label: renameLabel.trim() })
                        .then((rows) => { setCategories(rows); setRenaming(""); notify("Category renamed."); })
                        .catch((e) => setError(e instanceof Error ? e.message : "Rename failed."));
                    }}>Save</button>
                    <button type="button" className="cm-ghost" onClick={() => setRenaming("")}>Cancel</button>
                  </span>
                ) : c.label}
                badges={<>
                  <Badge variant="muted">{c.post_count ?? 0} posts</Badge>
                  <Badge variant="neutral">{c.gate_tier === "free" || !c.gate_tier ? "Free" : c.gate_tier === "member" ? "Members" : c.gate_tier === "premium" ? "Premium" : "VIP"}{(c.gate_level ?? 0) > 0 ? ` · Level ${c.gate_level}` : ""}{c.gate_read_only ? " · Read-only" : ""}</Badge>
                </>}
                meta={<>/{c.slug}</>}
                actions={<>
                  <button type="button" className="cm-ghost" aria-label={`Move ${c.label} up`} disabled={idx <= 0}
                    onClick={() => move("up")}>↑</button>
                  <button type="button" className="cm-ghost" aria-label={`Move ${c.label} down`} disabled={idx >= categories.length - 1}
                    onClick={() => move("down")}>↓</button>
                  <button type="button" className="cm-ghost" onClick={() => { setRenaming(c.id); setRenameLabel(c.label); }}>Rename</button>
                  <select aria-label={`Slowmode for ${c.label}`} value={String(c.slowmode_seconds ?? 0)}
                    onChange={(e) => void call<Category[]>("categories", { action: "slowmode", id: c.id, slowmode_seconds: Number(e.target.value) })
                      .then((rows) => { setCategories(rows); notify("Slowmode saved."); })
                      .catch(() => setError("Could not save slowmode."))}>
                    <option value="0">Slowmode off</option>
                    <option value="60">Slowmode 1m</option>
                    <option value="300">Slowmode 5m</option>
                    <option value="900">Slowmode 15m</option>
                    <option value="3600">Slowmode 1h</option>
                  </select>
                  <button type="button" className="cm-danger" disabled={deletingCat === c.id} onClick={async () => {
                    const n = c.post_count ?? 0;
                    if (!(await ask({ title: `Delete category "${c.label}"?`, body: n > 0 ? `${n} post${n === 1 ? "" : "s"} in it become uncategorized. This cannot be undone.` : "This cannot be undone.", confirmLabel: "Delete category", danger: true }))) return;
                    setDeletingCat(c.id);
                    try {
                      setCategories(await call<Category[]>("categories", { action: "delete", id: c.id }));
                      notify("Category deleted.");
                    } catch { setError("Could not delete category."); } finally { setDeletingCat(""); }
                  }}>Delete</button>
                </>}
              />
            );
          })}
      </div>
      </>)}
      {dirty && (
        <StickySaveBar changes={changes} saving={busy}
          onSave={() => void save()} onDiscard={discard} />
      )}
    </>
  );
}
