// Plans & Invites tab (Admin Depth C): live plan preview, member counts,
// structured benefits editor, dirty state; invites with copy/expiry/max-uses/filter.
import { useCallback, useEffect, useState } from "react";
import { longDate, dateTime } from "../dates";
import { call } from "./api";
import { BENEFIT_CATEGORIES, BENEFIT_CATEGORY_LABELS, TIER_LABELS, TIER_SLOTS, parseBenefitHidden, planBenefitLines, soldPlanSlots } from "../rules";
import type { DerivedBenefits, InviteRow, OfferRow, TierRow, TierSlot } from "../rules";
import { Badge, EditorWindow, EmptyState, Row, SectionHeader, statusVariant, tierVariant, useConfirm, Skeleton } from "./ui";
import { COMMUNITY_PATH, formatIdr } from "../constants";

// One save model: offer price/active edits are a local draft, applied
// only by the footer Save together with benefits. Closing without Save
// discards them (dirty guard below); no mid-popup price save.
interface OfferDraft { id?: string; duration_days: number | null; price_idr: number; active: number }

interface InviteResult {
  invites: InviteRow[];
  total: number;
  page: number;
}

export function PlansTab({ notify, onDirtyChange, params, isOwner = false }: {
  notify: (msg: string) => void;
  isOwner?: boolean;
  onDirtyChange: (dirty: boolean) => void;
  params?: string;
}) {
  const initial = new URLSearchParams(params ?? "");
  const [tiers, setTiers] = useState<TierRow[]>([]);
  const [offers, setOffers] = useState<OfferRow[]>([]);
  const [derived, setDerived] = useState<Record<TierSlot, DerivedBenefits> | null>(null);
  const [offerDays, setOfferDays] = useState("30");
  const [offerPrice, setOfferPrice] = useState(0);
  const [saved, setSaved] = useState<Record<string, string>>({});
  const [invites, setInvites] = useState<InviteResult | null>(null);
  const [inviteTier, setInviteTier] = useState("premium");
  // Explicit invite access duration (A2): 30d default in UI, lifetime
  // only when deliberately picked.
  const [inviteDuration, setInviteDuration] = useState("30");
  const [inviteEmail, setInviteEmail] = useState("");
  const [maxUses, setMaxUses] = useState(1);
  const [expiresDays, setExpiresDays] = useState("30");
  const [filterStatus, setFilterStatus] = useState(initial.get("status") ?? "");
  const [search, setSearch] = useState(initial.get("q") ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [derivedError, setDerivedError] = useState("");
  const [revoking, setRevoking] = useState("");
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [copied, setCopied] = useState("");
  const [resending, setResending] = useState("");
  const [editingSlot, setEditingSlot] = useState("");
  const [offerDraft, setOfferDraft] = useState<OfferDraft[] | null>(null);
  const [offerDraftSlot, setOfferDraftSlot] = useState("");
  const [creatingInvite, setCreatingInvite] = useState(false);
  // Invite filter state lives in the URL hash (shareable, refresh-safe).
  useEffect(() => {
    const p = new URLSearchParams();
    if (filterStatus) p.set("status", filterStatus);
    if (search.trim()) p.set("q", search.trim());
    const qs = p.toString();
    window.history.replaceState(null, "", `#plans${qs ? `?${qs}` : ""}`);
  }, [filterStatus, search]);
  const [dialog, ask] = useConfirm();
  const savedOffers = offers.filter((o) => o.tier === offerDraftSlot)
    .map((o) => ({ id: o.id, duration_days: o.duration_days, price_idr: o.price_idr, active: o.active }));
  const offersDirty = !!offerDraft && JSON.stringify(offerDraft) !== JSON.stringify(savedOffers);
  const anyDirty = offersDirty || tiers.some((t) => saved[t.slot] !== JSON.stringify(t));
  useEffect(() => { onDirtyChange(anyDirty); }, [anyDirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  const loadInvites = useCallback(async (page = 1) => {
    try {
      setInvites(await call<InviteResult>("invites", {
        action: "list",
        status: filterStatus || undefined,
        search: search.trim() || undefined,
        page,
      }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load invites.");
    }
  }, [filterStatus, search]);

  const loadDerived = useCallback(async () => {
    try {
      const r = await call<{ benefits: Record<TierSlot, DerivedBenefits> }>(
        "resources", { action: "list" });
      setDerived(r.benefits);
      setDerivedError("");
    } catch (e) {
      setDerivedError(`Could not load system benefits preview${
        e instanceof Error ? ` (${e.message})` : ""} — manual benefits still show.`);
    }
  }, []);

  useEffect(() => {
    void call<{ tiers: TierRow[]; offers: OfferRow[] }>("tiers", { action: "list" })
      .then(({ tiers: rows, offers }) => {
        setOffers(offers ?? []);
        setTiers(rows);
        setSaved(Object.fromEntries(rows.map((t) => [t.slot, JSON.stringify(t)])));
      })
      .catch(() => setError("Could not load plans."));
    void loadDerived();
  }, [loadDerived]);
  useEffect(() => {
    const t = window.setTimeout(() => void loadInvites(), search ? 300 : 0);
    return () => window.clearTimeout(t);
  }, [loadInvites, search]);

  const tierError = (tier: TierRow): string => {
    const lines = tier.benefits.split("\n").map((l) => l.trim()).filter(Boolean);
    if (lines.some((l) => l.length > 120)) return "Each benefit must be 120 characters or less.";
    return "";
  };

  const openPlan = (slot: string) => {
    setEditingSlot(slot);
    setOfferDraftSlot(slot);
    setOfferDraft(offers.filter((o) => o.tier === slot)
      .map((o) => ({ id: o.id, duration_days: o.duration_days, price_idr: o.price_idr, active: o.active })));
    setOfferDays("30"); setOfferPrice(0); setError("");
  };

  // The one Save: benefits/active + offer prices, applied together.
  // Same API payloads as before (tiers update / offer-upsert /
  // offer-delete); only the timing changed — nothing saves mid-popup.
  const savePlan = async (tier: TierRow) => {
    if (busy) return;
    const invalid = tierError(tier);
    if (invalid) { setError(invalid); return; }
    const draft = offerDraftSlot === tier.slot ? offerDraft ?? [] : [];
    if (draft.some((o) => o.active === 1 && o.price_idr <= 0)) {
      setError("Offer price must be above Rp0 — enter a price, or deactivate the offer instead. Nothing was saved.");
      return;
    }
    const tierDirty = saved[tier.slot] !== JSON.stringify(tier);
    const wasActive = JSON.parse(saved[tier.slot] ?? "{}").active === 1;
    if (wasActive && !tier.active && tier.member_count > 0) {
      const ok = await ask({
        title: `Hide the ${TIER_LABELS[tier.slot]} plan?`,
        body: `${tier.member_count} member${tier.member_count === 1 ? " is" : "s are"} on this tier. They keep access, but new members cannot join this plan.`,
        confirmLabel: "Hide plan", danger: true,
      });
      if (!ok) return;
    }
    setBusy(true);
    let latestOffers: OfferRow[] | null = null;
    try {
      if (tierDirty) {
        const { tiers: rows } = await call<{ tiers: TierRow[] }>("tiers", {
          action: "update", slot: tier.slot,
          benefits: tier.benefits, active: tier.active === 1,
          benefit_hidden: parseBenefitHidden(tier.benefit_hidden),
        });
        // Merge only the saved tier; keep other cards' unsaved edits (audit M6).
        const fresh = rows.find((t) => t.slot === tier.slot);
        if (fresh) {
          setTiers((prev) => prev.map((t) => (t.slot === tier.slot ? fresh : t)));
          setSaved((prev) => ({ ...prev, [tier.slot]: JSON.stringify(fresh) }));
        }
      }
      for (const row of draft) {
        const before = offers.find((o) => o.id === row.id);
        if (row.id && before?.active === 1 && row.active !== 1) {
          const r = await call<{ offers: OfferRow[] }>("tiers", { action: "offer-delete", offer_id: row.id });
          latestOffers = r.offers;
        } else if (row.active === 1 && (!row.id || before?.active !== 1 || before?.price_idr !== row.price_idr)) {
          const r = await call<{ offers: OfferRow[] }>("tiers", {
            action: "offer-upsert", slot: tier.slot,
            duration_days: row.duration_days, price_idr: row.price_idr, active: true,
          });
          latestOffers = r.offers;
        }
        // A brand-new row deactivated before Save never reaches the API.
      }
      if (latestOffers) setOffers(latestOffers);
      const finalOffers = latestOffers ?? offers;
      setOfferDraft(finalOffers.filter((o) => o.tier === tier.slot)
        .map((o) => ({ id: o.id, duration_days: o.duration_days, price_idr: o.price_idr, active: o.active })));
      setError("");
      notify(`${TIER_LABELS[tier.slot]} plan saved.`);
    } catch (e) {
      // Partial save: keep the draft; rows already applied now match the
      // server (new rows adopt their server id), so Save retries the rest.
      if (latestOffers) {
        setOffers(latestOffers);
        const applied = latestOffers;
        setOfferDraft((prev) => prev?.map((row) => row.id ? row : {
          ...row,
          id: applied.find((o) => o.tier === tier.slot && o.duration_days === row.duration_days)?.id,
        }) ?? prev);
      }
      setError(e instanceof Error ? e.message : "Save failed.");
    } finally { setBusy(false); }
  };

  const createInvite = async (byEmail: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      const duration_days = inviteDuration === "lifetime" ? null : Number(inviteDuration);
      await call<InviteResult>("invites", byEmail
        ? { action: "email", tier: inviteTier, email: inviteEmail, duration_days, expires_days: expiresDays ? Number(expiresDays) : undefined }
        : { action: "create", tier: inviteTier, max_uses: maxUses, duration_days, expires_days: expiresDays ? Number(expiresDays) : undefined });
      await loadInvites(invites?.page ?? 1); // preserve filter/search/page (audit M5)
      if (byEmail) setInviteEmail("");
      setCreatingInvite(false);
      notify(byEmail ? "Email invite sent." : "Invite link created.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Invite failed.");
    } finally {
      setBusy(false);
    }
  };

  const patch = (slot: string, fields: Partial<TierRow>) =>
    setTiers(tiers.map((t) => (t.slot === slot ? { ...t, ...fields } : t)));
  const offerSummary = (slot: string, rows?: OfferDraft[]): string => {
    if (slot === "standard") return "Free";
    const active = (rows ?? offers.filter((o) => o.tier === slot))
      .filter((o) => o.active === 1 && o.price_idr > 0);
    if (!active.length) return "No offers yet — add duration + price";
    return active.map((o) => `${o.duration_days === null ? "Lifetime" : `${o.duration_days} days`} · ${formatIdr(o.price_idr)}`).join(" · ");
  };

  return (
    <>
      {dialog}
      <div className="cm-card">
        <SectionHeader title="Plans" />
        {!isOwner && <p className="cm-muted">Owner-only: prices and paid invites. You can view plans here.</p>}
        {error && <p className="cm-error">{error}</p>}
        {derivedError && <p className="cm-error">{derivedError}{" "}
          <button type="button" className="cm-ghost" onClick={() => void loadDerived()}>Retry</button></p>}
        {tiers.length === 0 && <Skeleton label="Loading plans…" />}
        {tiers.map((tier) => {
          const dirty = saved[tier.slot] !== JSON.stringify(tier)
            || (offerDraftSlot === tier.slot && offersDirty);
          const benefitCount = tier.benefits.split("\n").filter((l) => l.trim()).length;
          return (
            <Row
              key={tier.slot}
              onClick={() => openPlan(tier.slot)}
              title={TIER_LABELS[tier.slot]}
              badges={<>
                <Badge variant={tierVariant(tier.slot)}>{tier.member_count} members</Badge>
                {!tier.active && <Badge variant="muted">Hidden</Badge>}
                {dirty && <Badge variant="gold">Unsaved changes</Badge>}
              </>}
              meta={<>{offerSummary(tier.slot)} · {benefitCount} benefit{benefitCount === 1 ? "" : "s"}</>}
              actions={(
                <button type="button" className="cm-ghost"
                  onClick={(e) => { e.stopPropagation(); openPlan(tier.slot); }}>
                  {isOwner ? "Edit" : "View"}
                </button>
              )}
            />
          );
        })}
      </div>

      {(() => {
        const tier = tiers.find((t) => t.slot === editingSlot);
        if (!tier) return null;
        const dirty = saved[tier.slot] !== JSON.stringify(tier) || offersDirty;
        const draftOffers = offerDraftSlot === tier.slot ? offerDraft ?? [] : [];
        const benefits = tier.benefits.split("\n");
        const close = async () => {
          if (dirty && !(await ask({
            title: "Discard unsaved changes?",
            body: `Your edits to the ${TIER_LABELS[tier.slot]} plan are not saved yet.`,
            confirmLabel: "Discard changes", danger: true,
          }))) return;
          if (dirty) {
            const original = JSON.parse(saved[tier.slot]) as TierRow;
            setTiers((prev) => prev.map((t) => (t.slot === tier.slot ? original : t)));
          }
          setOfferDraft(null); setOfferDraftSlot("");
          setEditingSlot("");
        };
        return (
          <EditorWindow
            title={`${TIER_LABELS[tier.slot]} plan`}
            onClose={() => void close()}
            footer={<>
              <span className="cm-foot-note">{dirty ? "Unsaved changes" : "Saved"}</span>
              <button type="button" className="cm-ghost" onClick={() => void close()}>Cancel</button>
              <button type="button" disabled={!isOwner || !dirty || busy || !!tierError(tier)} title={!isOwner ? "Owner only" : undefined} onClick={() => void savePlan(tier)}>
                {busy ? "Saving…" : `Save ${TIER_LABELS[tier.slot]}`}
              </button>
            </>}
          >
            <p>
              <Badge variant={tierVariant(tier.slot)}>{tier.member_count} members</Badge>{" "}
              {!tier.active && <Badge variant="muted">Hidden from plans page</Badge>}
            </p>
            <fieldset disabled={!isOwner} style={{border:0,margin:0,padding:0}}><div className="cm-plan-grid">
              <div>
                <p className="cm-muted">30 days, 365 days, or lifetime. Prepaid, no auto-renew.</p>
                <label>System benefits shown</label>
                {BENEFIT_CATEGORIES.map((cat) => {
                  const hidden = parseBenefitHidden(tier.benefit_hidden);
                  return (
                    <label key={cat} className="cm-check">
                      <input type="checkbox" checked={!hidden.includes(cat)}
                        onChange={(e) => patch(tier.slot, { benefit_hidden: JSON.stringify(
                          e.target.checked ? hidden.filter((h) => h !== cat) : [...hidden, cat]) })} />
                      {" "}{BENEFIT_CATEGORY_LABELS[cat]}
                    </label>
                  );
                })}
                <label>Additional benefits</label>
                {benefits.map((line, i) => (
                  <div key={i} className="cm-benefit-row">
                    <input value={line} placeholder="Benefit" aria-label={`Benefit ${i + 1}`}
                      onChange={(e) => {
                        const next = [...benefits];
                        next[i] = e.target.value;
                        patch(tier.slot, { benefits: next.join("\n") });
                      }} />
                    <button type="button" className="cm-ghost" aria-label={`Remove benefit ${i + 1}`} onClick={() =>
                      patch(tier.slot, { benefits: benefits.filter((_, j) => j !== i).join("\n") })
                    }>✕</button>
                  </div>
                ))}
                <button type="button" className="cm-ghost"
                  onClick={() => patch(tier.slot, { benefits: [...benefits, ""].join("\n") })}>
                  + Add benefit
                </button>
                <label className="cm-check">
                  <input type="checkbox" checked={tier.active === 1} disabled={tier.slot === "standard"}
                    onChange={(e) => patch(tier.slot, { active: e.target.checked ? 1 : 0 })} />
                  {" "}{tier.slot === "standard" ? "Always on (free plan)" : "Sell this plan (shown on the plans page)"}
                </label>
                {tier.slot !== "standard" && tier.active !== 1 && <p className="cm-muted">Not sold: hidden from Plans and checkout. Existing members keep access.</p>}
                {tier.slot !== "standard" && (<div>
                  <label>Access offers (owner only)</label>
                  <p className="cm-muted">Prices save with the plan — footer Save.</p>
                  {draftOffers.length===0 && <p className="cm-muted">No offers yet — members cannot buy this plan.</p>}
                  {draftOffers.map((o,i)=>(
                    <div key={o.id ?? `new-${o.duration_days}`} className="cm-benefit-row">
                      <span>{o.duration_days===null?"Lifetime":`${o.duration_days} days`}{o.active?"":" (inactive)"}</span>
                      <input aria-label={`Price for ${o.duration_days===null?"lifetime":`${o.duration_days} days`}`}
                        type="number" min={1} step={1000} value={o.price_idr} disabled={o.active!==1}
                        onChange={(e)=>setOfferDraft(draftOffers.map((r,j)=>j===i
                          ? {...r, price_idr: Math.max(0,Math.floor(Number(e.target.value)||0))} : r))} />
                      {o.active===1
                        ? <button type="button" className="cm-ghost" onClick={()=>
                            setOfferDraft(o.id
                              ? draftOffers.map((r,j)=>j===i ? {...r, active:0} : r)
                              : draftOffers.filter((_,j)=>j!==i))}>
                            {o.id ? "Deactivate" : "Remove"}</button>
                        : <button type="button" className="cm-ghost" onClick={()=>
                            setOfferDraft(draftOffers.map((r,j)=>j===i ? {...r, active:1} : r))}>
                            Reactivate</button>}
                    </div>
                  ))}
                  <label>Period</label>
                  <select aria-label="Offer period" value={offerDays} onChange={e=>setOfferDays(e.target.value)}>
                    <option value="30">30 days</option>
                    <option value="365">365 days</option>
                    <option value="lifetime">Lifetime</option>
                  </select>
                  <label>Price (IDR)</label>
                  <input aria-label="Offer price IDR" type="number" min={1} step={1000} value={offerPrice} onChange={e=>setOfferPrice(Math.max(0,Math.floor(Number(e.target.value)||0)))} />
                  <button type="button" className="cm-ghost" onClick={()=>{
                    if (offerPrice <= 0) {
                      const m="Offer price must be above Rp0 — enter a price, or deactivate the offer instead. Nothing was saved.";
                      setError(m); notify(m); return;
                    }
                    const d = offerDays==="lifetime" ? null : Number(offerDays);
                    setError("");
                    setOfferDraft(draftOffers.some((r)=>r.duration_days===d)
                      ? draftOffers.map((r)=>r.duration_days===d ? {...r, price_idr:offerPrice, active:1} : r)
                      : [...draftOffers, {duration_days:d, price_idr:offerPrice, active:1}]);
                    setOfferPrice(0);
                  }}>Add offer</button>
                </div>)}
                {dirty && tierError(tier) && <p className="cm-error">{tierError(tier)}</p>}
              </div>
              <div className="cm-plan-preview" aria-label="Preview">
                <strong>{TIER_LABELS[tier.slot]}</strong>
                <p className="cm-plan-price">{offerSummary(tier.slot, draftOffers)}</p>
                <ul>
                  {planBenefitLines(tier.slot, derived, { hidden: tier.benefit_hidden, manual: tier.benefits, soldSlots: soldPlanSlots(tiers) })
                    .map((line, i) => <li key={`${line}-${i}`}>✓ {line}</li>)}
                </ul>
                <p className="cm-muted">Exactly the member Plans card. System benefits come from Access gates.</p>
                {!tier.active && <p className="cm-muted">Hidden from plans page</p>}
              </div>
            </div></fieldset>
          </EditorWindow>
        );
      })()}

      <div className="cm-card">
        <SectionHeader
          title={<>Invites{invites ? <span className="cm-muted"> ({invites.total})</span> : ""}</>}
          action={(
            <button type="button" className="cm-secondary" disabled={busy}
              onClick={() => setCreatingInvite(true)}>
              New invite
            </button>
          )}
        />
        {creatingInvite && (
        <EditorWindow
          title="New invite"
          onClose={() => setCreatingInvite(false)}
          footer={<>
            <button type="button" className="cm-ghost" disabled={busy}
              onClick={() => setCreatingInvite(false)}>Cancel</button>
            <button type="button" className="cm-secondary" disabled={busy || !inviteEmail.trim()}
              onClick={() => void createInvite(true)}>
              Send email invite
            </button>
            <button type="button" disabled={busy} onClick={() => void createInvite(false)}>
              Create invite link
            </button>
          </>}
        >
        <div className="cm-form-grid">
          <div className="cm-field">
            <label>Tier</label>
            <select value={inviteTier} onChange={(e) => setInviteTier(e.target.value)}>
              {TIER_SLOTS.map((slot) => { const retired = slot !== "standard" && tiers.find((t) => t.slot === slot)?.active !== 1; return <option key={slot} value={slot} disabled={retired || (!isOwner && slot !== "standard")}>{TIER_LABELS[slot]}{retired ? " (not sold)" : !isOwner && slot !== "standard" ? " (owner only)" : ""}</option>; })}
            </select>
          </div>
          <div className="cm-field">
            <label>Access duration</label>
            <select value={inviteDuration} onChange={(e) => setInviteDuration(e.target.value)} aria-label="Invite access duration">
              <option value="30">30 days</option>
              <option value="365">365 days</option>
              <option value="lifetime">Lifetime</option>
            </select>
          </div>
          <div className="cm-field">
            <label>Max uses (link invites)</label>
            <input type="number" min={1} max={1000} value={maxUses}
              onChange={(e) => setMaxUses(Math.max(1, Number(e.target.value) || 1))} />
          </div>
          <div className="cm-field">
            <label>Expires after days (optional)</label>
            <input type="number" min={1} max={365} value={expiresDays} placeholder="30 (0 = never)"
              onChange={(e) => setExpiresDays(e.target.value)} />
          </div>
          <div className="cm-field">
            <label>Email invite</label>
            <input type="email" value={inviteEmail} placeholder="person@example.com"
              onChange={(e) => setInviteEmail(e.target.value)} />
          </div>
        </div>
        <p className="cm-muted" style={{ marginTop: 16 }}>
          Shareable link, or send to one email.
        </p>
        </EditorWindow>
        )}

        <div className="cm-filters">
          <input placeholder="Search email or code" value={search}
            onChange={(e) => setSearch(e.target.value)} />
          <select value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)}>
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="revoked">Revoked</option>
          </select>
        </div>
        {invites && invites.invites.length > 0 && (
          <div className="cm-bulkbar">
            <label>
              <input type="checkbox" aria-label="Select active invites on page"
                checked={invites.invites.filter((i) => i.status === "active").every((i) => checked.has(i.id))}
                onChange={(e) => setChecked(e.target.checked
                  ? new Set(invites.invites.filter((i) => i.status === "active").map((i) => i.id))
                  : new Set())} />{" "}
              Select active
            </label>
            <strong>{checked.size} selected</strong>
            <button type="button" className="cm-secondary" disabled={!checked.size || busy} onClick={async () => {
              if (!(await ask({ title: `Revoke ${checked.size} invites?`, body: "Their links stop working immediately. This cannot be undone.", confirmLabel: "Revoke invites", danger: true }))) return;
              setBusy(true);
              try {
                const out = await call<{ count: number }>("invites", { action: "bulk-revoke", ids: [...checked] });
                notify(`Revoked ${out.count} invite${out.count === 1 ? "" : "s"}.`);
                setChecked(new Set());
                await loadInvites(invites.page);
              } catch { setError("Bulk revoke failed."); } finally { setBusy(false); }
            }}>Revoke selected</button>
          </div>
        )}
        {invites && invites.invites.length === 0 && <EmptyState>No invites match.</EmptyState>}
        {invites?.invites.map((inv) => {
          const link = `${window.location.origin}${COMMUNITY_PATH}/join?invite=${inv.code}`;
          const expired = inv.expires_at && new Date(inv.expires_at) <= new Date();
          const status = expired && inv.status === "active" ? "expired" : inv.status;
          return (
            <Row
              key={inv.id}
              title={<>
                {inv.status === "active" && !expired && (
                  <><input type="checkbox" aria-label={`Select invite ${inv.email ?? inv.code}`}
                    checked={checked.has(inv.id)}
                    onChange={() => setChecked((prev) => {
                      const next = new Set(prev);
                      if (next.has(inv.id)) next.delete(inv.id); else next.add(inv.id);
                      return next;
                    })} />{" "}</>
                )}
                {inv.email ?? "Invite link"}
              </>}
              badges={<>
                <Badge variant={tierVariant(inv.tier)}>{TIER_LABELS[inv.tier]}</Badge>
                <Badge variant={statusVariant(status)}>{status}</Badge>
              </>}
              meta={<>
                {inv.uses}/{inv.max_uses} used
                {inv.tier !== "standard"
                  ? ` · ${inv.duration_days === null ? "Lifetime access" : `${inv.duration_days} days access`}` : ""}
                {inv.expires_at ? ` · expires ${longDate(inv.expires_at)}` : ""}
              </>}
              actions={inv.status === "active" && !expired ? <>
                <button type="button" className="cm-ghost" onClick={() => {
                  void navigator.clipboard.writeText(link).then(() => {
                    setCopied(inv.id);
                    notify("Invite link copied.");
                    window.setTimeout(() => setCopied(""), 2000);
                  }).catch(() => setError("Copy failed — select the link manually."));
                }}>{copied === inv.id ? "Copied ✓" : "Copy link"}</button>
                {inv.email && (
                  <button type="button" className="cm-ghost" disabled={resending === inv.id} onClick={async () => {
                    setResending(inv.id);
                    try {
                      await call("invites", { action: "resend", id: inv.id });
                      notify(`Invite resent to ${inv.email}.`);
                    } catch (e) { setError(e instanceof Error ? e.message : "Resend failed."); }
                    finally { setResending(""); }
                  }}>{resending === inv.id ? "Sending…" : "Resend email"}</button>
                )}
                <button type="button" className="cm-danger" disabled={revoking === inv.id} onClick={async () => {
                  if (!(await ask({ title: "Revoke this invite?", body: "The link stops working immediately. This cannot be undone.", confirmLabel: "Revoke invite", danger: true }))) return;
                  setRevoking(inv.id);
                  try {
                    await call<InviteResult>("invites", { action: "revoke", id: inv.id });
                    await loadInvites(invites?.page ?? 1);
                    notify("Invite revoked.");
                  } catch { setError("Revoke failed."); } finally { setRevoking(""); }
                }}>Revoke</button>
              </> : undefined}
            />
          );
        })}
        {invites && invites.total > 25 && (
          <p className="cm-pager">
            <button type="button" className="cm-ghost" disabled={invites.page <= 1}
              onClick={() => void loadInvites(invites.page - 1)} aria-label="Previous page">‹</button>
            <span> Page {invites.page} </span>
            <button type="button" className="cm-ghost" disabled={invites.page * 25 >= invites.total}
              onClick={() => void loadInvites(invites.page + 1)} aria-label="Next page">›</button>
          </p>
        )}
      </div>
    </>
  );
}
