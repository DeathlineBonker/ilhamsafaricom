// Plans & Invites tab (Admin Depth C): live plan preview, member counts,
// structured benefits editor, dirty state; invites with copy/expiry/max-uses/filter.
import { useCallback, useEffect, useRef, useState } from "react";
import { dateTime, formatIdr, longDate } from "../../../../src/lib/format";
import { call } from "./api";
import { BENEFIT_CATEGORIES, BENEFIT_CATEGORY_LABELS, TIER_LABELS, TIER_SLOTS, parseBenefitHidden, planBenefitLines, soldPlanSlots } from "../rules";
import type { DerivedBenefits, InviteRow, OfferRow, TierRow, TierSlot } from "../rules";
import { Button } from "../../../../src/components/ui/button";
import { Card } from "../../../../src/components/ui/card";
import { Input } from "../../../../src/components/ui/input";
import { Label } from "../../../../src/components/ui/label";
import { NativeSelect } from "../../../../src/components/ui/native-select";
import { confirmDialog } from "../confirm-dialog";
import { replaceUrl } from "../url-state";
import {
  Badge, EditorWindow, EmptyState, ErrorAlert, Field, Row, SectionHeader,
  Skeleton, bulkBarClass, checkInputClass, checkLabelClass, filtersClass,
  footNoteClass, formGridClass, formatNumber, mutedClass, pagerClass,
  statusVariant, tierVariant,
} from "./window";
import { communityLinkBase } from "../constants";

// One save model: offer price/active edits are a local draft, applied
// only by the footer Save together with benefits. Closing without Save
// discards them (dirty guard below); no mid-popup price save.
interface OfferDraft { id?: string; duration_days: number | null; price_idr: number; active: number }

interface InviteResult {
  invites: InviteRow[];
  total: number;
  page: number;
  pages?: number;
  page_size?: number;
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
  const [invitePage, setInvitePage] = useState(
    Math.max(1, Number(initial.get("page")) || 1));
  const inviteSeq = useRef(0);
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
  // Invite filter + page state lives in the URL hash (shareable,
  // refresh-safe; pagination phase 3).
  useEffect(() => {
    const p = new URLSearchParams();
    if (filterStatus) p.set("status", filterStatus);
    if (search.trim()) p.set("q", search.trim());
    if (invitePage > 1) p.set("page", String(invitePage));
    const qs = p.toString();
    replaceUrl(`#plans${qs ? `?${qs}` : ""}`);
  }, [filterStatus, search, invitePage]);
  const ask = confirmDialog;
  const savedOffers = offers.filter((o) => o.tier === offerDraftSlot)
    .map((o) => ({ id: o.id, duration_days: o.duration_days, price_idr: o.price_idr, active: o.active }));
  const offersDirty = !!offerDraft && JSON.stringify(offerDraft) !== JSON.stringify(savedOffers);
  const anyDirty = offersDirty || tiers.some((t) => saved[t.slot] !== JSON.stringify(t));
  useEffect(() => { onDirtyChange(anyDirty); }, [anyDirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange(false), [onDirtyChange]);

  const loadInvites = useCallback(async (page = 1) => {
    const mine = ++inviteSeq.current;
    try {
      const out = await call<InviteResult>("invites", {
        action: "list",
        status: filterStatus || undefined,
        search: search.trim() || undefined,
        page,
      });
      if (inviteSeq.current !== mine) return; // stale search response
      setInvites(out);
      // Server clamps: adopt its page so URL/pager never claim a
      // page past the end (e.g. after revoking the last row).
      if (out.page !== page) setInvitePage(out.page);
    } catch (e) {
      if (inviteSeq.current === mine)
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
    const t = window.setTimeout(() => void loadInvites(invitePage), search ? 300 : 0);
    return () => window.clearTimeout(t);
  }, [loadInvites, search, invitePage]);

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
          recap_cadence: tier.recap_cadence,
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
      <Card>
        <SectionHeader title={<>Plans{!isOwner && <> <Badge variant="muted">Owner only</Badge></>}</>} />
        {error && !editingSlot && !creatingInvite && <ErrorAlert>{error}</ErrorAlert>}
        {derivedError && <ErrorAlert>{derivedError}{" "}
          <Button type="button" variant="outline" size="sm" onClick={() => void loadDerived()}>Retry</Button></ErrorAlert>}
        {tiers.length === 0 && !error && <Skeleton label="Loading plans…" />}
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
                <Badge variant={tierVariant(tier.slot)}>{formatNumber(tier.member_count)} members</Badge>
                {!tier.active && <Badge variant="muted">Hidden</Badge>}
                {dirty && <Badge variant="gold">Unsaved changes</Badge>}
              </>}
              meta={<>{offerSummary(tier.slot)} · {benefitCount} benefit{benefitCount === 1 ? "" : "s"}</>}
              actions={(
                <Button type="button" variant="ghost" size="sm"
                  onClick={(e) => { e.stopPropagation(); openPlan(tier.slot); }}>
                  {isOwner ? "Edit" : "View"}
                </Button>
              )}
            />
          );
        })}
      </Card>

      {(() => {
        const tier = tiers.find((t) => t.slot === editingSlot);
        if (!tier) return null;
        const dirty = saved[tier.slot] !== JSON.stringify(tier) || offersDirty;
        const draftOffers = offerDraftSlot === tier.slot ? offerDraft ?? [] : [];
        const benefits = tier.benefits.split("\n");
        const close = async () => {
          if (dirty && !(await ask({
            title: "Discard unsaved changes?",
            body: "Unsaved plan edits.",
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
              <span className={footNoteClass}>{dirty ? "Unsaved changes" : "Saved"}</span>
              <Button type="button" variant="ghost" size="sm" onClick={() => void close()}>Cancel</Button>
              <Button type="button" size="sm" disabled={!isOwner || !dirty || busy || !!tierError(tier)} title={!isOwner ? "Owner only" : undefined} onClick={() => void savePlan(tier)}>
                {busy ? "Saving…" : `Save ${TIER_LABELS[tier.slot]}`}
              </Button>
            </>}
          >
            <p>
              <Badge variant={tierVariant(tier.slot)}>{formatNumber(tier.member_count)} members</Badge>{" "}
              {!tier.active && <Badge variant="muted">Hidden from plans page</Badge>}
            </p>
            <fieldset disabled={!isOwner} style={{border:0,margin:0,padding:0}}><div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
              <div>
                <p className={mutedClass}>Prepaid. No auto-renew.</p>
                <p className="mt-4 text-sm font-medium">System benefits shown</p>
                {BENEFIT_CATEGORIES.map((cat) => {
                  const hidden = parseBenefitHidden(tier.benefit_hidden);
                  return (
                    <label key={cat} className={checkLabelClass}>
                      <input type="checkbox" className={checkInputClass} checked={!hidden.includes(cat)}
                        onChange={(e) => patch(tier.slot, { benefit_hidden: JSON.stringify(
                          e.target.checked ? hidden.filter((h) => h !== cat) : [...hidden, cat]) })} />
                      {" "}{BENEFIT_CATEGORY_LABELS[cat]}
                    </label>
                  );
                })}
                <p className="mt-4 text-sm font-medium">Email recap</p>
                <Label htmlFor="plans-recap-cadence">Recap cadence</Label>
                <NativeSelect id="plans-recap-cadence" value={tier.recap_cadence ?? "none"}
                  onChange={(e) => patch(tier.slot, { recap_cadence: e.target.value as TierRow["recap_cadence"] })}>
                  <option value="none">None</option>
                  <option value="weekly">Weekly</option>
                  <option value="daily">Daily</option>
                </NativeSelect>
                <p className={mutedClass}>Writing recap by category. Members choose their categories in Settings.</p>
                <p className="mt-4 text-sm font-medium">Additional benefits</p>
                {benefits.map((line, i) => (
                  <div key={i} className="flex items-center gap-2">
                    <Input value={line} placeholder="Benefit" aria-label={`Benefit ${i + 1}`} className="flex-1"
                      onChange={(e) => {
                        const next = [...benefits];
                        next[i] = e.target.value;
                        patch(tier.slot, { benefits: next.join("\n") });
                      }} />
                    <Button type="button" variant="ghost" size="sm" aria-label={`Remove benefit ${i + 1}`} onClick={() =>
                      patch(tier.slot, { benefits: benefits.filter((_, j) => j !== i).join("\n") })
                    }>✕</Button>
                  </div>
                ))}
                <Button type="button" variant="ghost" size="sm"
                  onClick={() => patch(tier.slot, { benefits: [...benefits, ""].join("\n") })}>
                  + Add benefit
                </Button>
                <label className={checkLabelClass}>
                  <input type="checkbox" className={checkInputClass} checked={tier.active === 1} disabled={tier.slot === "standard"}
                    onChange={(e) => patch(tier.slot, { active: e.target.checked ? 1 : 0 })} />
                  {" "}{tier.slot === "standard" ? "Always on (free plan)" : "Sell this plan (shown on the plans page)"}
                </label>
                {tier.slot !== "standard" && tier.active !== 1 && <p className={mutedClass}>Not sold. Existing members keep access.</p>}
                {tier.slot !== "standard" && (<div>
                  <p className="mt-4 flex items-center gap-2 text-sm font-medium">Access offers{!isOwner && <Badge variant="muted">Owner only</Badge>}</p>
                  {draftOffers.length===0 && <p className={mutedClass}>No offers — cannot be bought.</p>}
                  {draftOffers.map((o,i)=>(
                    <div key={o.id ?? `new-${o.duration_days}`} className="flex flex-wrap items-center gap-2">
                      <span>{o.duration_days===null?"Lifetime":`${o.duration_days} days`}{o.active?"":" (inactive)"}</span>
                      <Input aria-label={`Price for ${o.duration_days===null?"lifetime":`${o.duration_days} days`}`}
                        className="w-40" type="number" min={1} step={1000} value={o.price_idr} disabled={o.active!==1}
                        onChange={(e)=>setOfferDraft(draftOffers.map((r,j)=>j===i
                          ? {...r, price_idr: Math.max(0,Math.floor(Number(e.target.value)||0))} : r))} />
                      {o.active===1
                        ? <Button type="button" variant="ghost" size="sm" onClick={()=>
                            setOfferDraft(o.id
                              ? draftOffers.map((r,j)=>j===i ? {...r, active:0} : r)
                              : draftOffers.filter((_,j)=>j!==i))}>
                            {o.id ? "Deactivate" : "Remove"}</Button>
                        : <Button type="button" variant="ghost" size="sm" onClick={()=>
                            setOfferDraft(draftOffers.map((r,j)=>j===i ? {...r, active:1} : r))}>
                            Reactivate</Button>}
                    </div>
                  ))}
                  <Label htmlFor="plans-offer-period">Period</Label>
                  <NativeSelect id="plans-offer-period" value={offerDays} onChange={e=>setOfferDays(e.target.value)}>
                    <option value="30">30 days</option>
                    <option value="365">365 days</option>
                    <option value="lifetime">Lifetime</option>
                  </NativeSelect>
                  <Label htmlFor="plans-offer-price">Price (IDR)</Label>
                  <Input id="plans-offer-price" type="number" min={1} step={1000} value={offerPrice} onChange={e=>setOfferPrice(Math.max(0,Math.floor(Number(e.target.value)||0)))} />
                  <Button type="button" variant="ghost" size="sm" onClick={()=>{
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
                  }}>Add offer</Button>
                </div>)}
                {error && <ErrorAlert>{error}</ErrorAlert>}
                {dirty && tierError(tier) && <ErrorAlert>{tierError(tier)}</ErrorAlert>}
              </div>
              <div className="h-fit rounded-xl border bg-muted/40 p-4" aria-label="Preview">
                <strong>{TIER_LABELS[tier.slot]}</strong>
                <p className="mt-1 text-lg font-semibold">{offerSummary(tier.slot, draftOffers)}</p>
                <ul>
                  {planBenefitLines(tier.slot, derived ? { ...derived, [tier.slot]: { ...derived[tier.slot], recapCadence: tier.recap_cadence } } : derived, { hidden: tier.benefit_hidden, manual: tier.benefits, soldSlots: soldPlanSlots(tiers, [...offers.filter((o) => o.tier !== tier.slot), ...draftOffers.map((o) => ({ ...o, tier: tier.slot }))]) })
                    .map((line, i) => <li key={`${line}-${i}`}>✓ {line}</li>)}
                </ul>
                {!tier.active && <p className={mutedClass}>Hidden from plans page</p>}
              </div>
            </div></fieldset>
          </EditorWindow>
        );
      })()}

      <Card>
        <SectionHeader
          title={<>Invites{invites ? <span className={mutedClass}> ({formatNumber(invites.total)})</span> : ""}</>}
          action={(
            <Button type="button" variant="outline" size="sm" disabled={busy}
              onClick={() => setCreatingInvite(true)}>
              New invite
            </Button>
          )}
        />
        {creatingInvite && (
        <EditorWindow
          title="New invite"
          onClose={() => setCreatingInvite(false)}
          footer={<>
            <Button type="button" variant="ghost" size="sm" disabled={busy}
              onClick={() => setCreatingInvite(false)}>Cancel</Button>
            <Button type="button" variant="outline" size="sm" disabled={busy || !inviteEmail.trim()}
              onClick={() => void createInvite(true)}>
              Send email invite
            </Button>
            <Button type="button" size="sm" disabled={busy} onClick={() => void createInvite(false)}>
              Create invite link
            </Button>
          </>}
        >
        {error && <ErrorAlert>{error}</ErrorAlert>}
        <div className={formGridClass}>
          <Field label="Tier" htmlFor="plans-invite-tier">
            <NativeSelect id="plans-invite-tier" value={inviteTier} onChange={(e) => setInviteTier(e.target.value)}>
              {TIER_SLOTS.map((slot) => { const retired = slot !== "standard" && tiers.find((t) => t.slot === slot)?.active !== 1; return <option key={slot} value={slot} disabled={retired || (!isOwner && slot !== "standard")}>{TIER_LABELS[slot]}{retired ? " (not sold)" : !isOwner && slot !== "standard" ? " (owner only)" : ""}</option>; })}
            </NativeSelect>
          </Field>
          <Field label="Invite access duration" htmlFor="plans-invite-duration">
            <NativeSelect id="plans-invite-duration" value={inviteDuration} onChange={(e) => setInviteDuration(e.target.value)}>
              <option value="30">30 days</option>
              <option value="365">365 days</option>
              <option value="lifetime">Lifetime</option>
            </NativeSelect>
          </Field>
          <Field label="Max uses (link invites)" htmlFor="plans-invite-max-uses">
            <Input id="plans-invite-max-uses" type="number" min={1} max={1000} value={maxUses}
              onChange={(e) => setMaxUses(Math.max(1, Number(e.target.value) || 1))} />
          </Field>
          <Field label="Expires after days (optional)" htmlFor="plans-invite-expires">
            <Input id="plans-invite-expires" type="number" min={1} max={365} value={expiresDays} placeholder="30 (0 = never)"
              onChange={(e) => setExpiresDays(e.target.value)} />
          </Field>
          <Field label="Email invite" htmlFor="plans-invite-email">
            <Input id="plans-invite-email" type="email" value={inviteEmail} placeholder="person@example.com"
              onChange={(e) => setInviteEmail(e.target.value)} />
          </Field>
        </div>
        </EditorWindow>
        )}

        <div className={filtersClass}>
          <Label htmlFor="plans-invite-search">Search invites</Label>
          <Input id="plans-invite-search" placeholder="Search email or code" value={search}
            className="min-w-56 flex-1"
            onChange={(e) => { setSearch(e.target.value); setInvitePage(1); }} />
          <Label htmlFor="plans-invite-status">Status</Label>
          <NativeSelect id="plans-invite-status" value={filterStatus} onChange={(e) => { setFilterStatus(e.target.value); setInvitePage(1); }}>
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="revoked">Revoked</option>
          </NativeSelect>
        </div>
        {invites && invites.invites.length > 0 && (
          <div className={bulkBarClass}>
            <label>
              <input type="checkbox" className={checkInputClass} aria-label="Select active invites on page"
                checked={invites.invites.filter((i) => i.status === "active").every((i) => checked.has(i.id))}
                onChange={(e) => setChecked(e.target.checked
                  ? new Set(invites.invites.filter((i) => i.status === "active").map((i) => i.id))
                  : new Set())} />{" "}
              Select active
            </label>
            <strong>{formatNumber(checked.size)} selected</strong>
            <Button type="button" variant="outline" size="sm" disabled={!checked.size || busy} onClick={async () => {
              if (!(await ask({ title: `Revoke ${checked.size} invites?`, body: "Links stop working immediately.", confirmLabel: "Revoke invites", danger: true }))) return;
              setBusy(true);
              try {
                const out = await call<{ count: number }>("invites", { action: "bulk-revoke", ids: [...checked] });
                notify(`Revoked ${out.count} invite${out.count === 1 ? "" : "s"}.`);
                setChecked(new Set());
                await loadInvites(invites.page);
              } catch { setError("Bulk revoke failed."); } finally { setBusy(false); }
            }}>Revoke selected</Button>
          </div>
        )}
        {!invites && !error && <Skeleton label="Loading invites…" />}
        {invites && invites.invites.length === 0 && <EmptyState>No invites match.</EmptyState>}
        {invites?.invites.map((inv) => {
          // Pola C: invite link short on the community hostname.
          const link = `${window.location.origin}${communityLinkBase(window.location.hostname)}/join?invite=${inv.code}`;
          const expired = inv.expires_at && new Date(inv.expires_at) <= new Date();
          const status = expired && inv.status === "active" ? "expired" : inv.status;
          return (
            <Row
              key={inv.id}
              title={<>
                {inv.status === "active" && !expired && (
                  <><input type="checkbox" className={checkInputClass} aria-label={`Select invite ${inv.email ?? inv.code}`}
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
                {formatNumber(inv.uses)}/{formatNumber(inv.max_uses)} used
                {inv.tier !== "standard"
                  ? ` · ${inv.duration_days === null ? "Lifetime access" : `${inv.duration_days} days access`}` : ""}
                {inv.expires_at ? ` · expires ${longDate(inv.expires_at)}` : ""}
              </>}
              actions={inv.status === "active" && !expired ? <>
                <Button type="button" variant="ghost" size="sm" onClick={() => {
                  void navigator.clipboard.writeText(link).then(() => {
                    setCopied(inv.id);
                    notify("Invite link copied.");
                    window.setTimeout(() => setCopied(""), 2000);
                  }).catch(() => setError("Copy failed — select the link manually."));
                }}>{copied === inv.id ? "Copied ✓" : "Copy link"}</Button>
                {inv.email && (
                  <Button type="button" variant="ghost" size="sm" disabled={resending === inv.id} onClick={async () => {
                    setResending(inv.id);
                    try {
                      await call("invites", { action: "resend", id: inv.id });
                      notify(`Invite resent to ${inv.email}.`);
                    } catch (e) { setError(e instanceof Error ? e.message : "Resend failed."); }
                    finally { setResending(""); }
                  }}>{resending === inv.id ? "Sending…" : "Resend email"}</Button>
                )}
                <Button type="button" variant="ghost" size="sm" className="text-destructive hover:text-destructive" disabled={revoking === inv.id} onClick={async () => {
                  if (!(await ask({ title: "Revoke this invite?", body: "Link stops working immediately.", confirmLabel: "Revoke invite", danger: true }))) return;
                  setRevoking(inv.id);
                  try {
                    await call<InviteResult>("invites", { action: "revoke", id: inv.id });
                    await loadInvites(invites?.page ?? 1);
                    notify("Invite revoked.");
                  } catch { setError("Revoke failed."); } finally { setRevoking(""); }
                }}>Revoke</Button>
              </> : undefined}
            />
          );
        })}
        {invites && invites.total > (invites.page_size ?? 25) && (
          <p className={pagerClass}>
            <Button type="button" variant="ghost" size="sm" disabled={invites.page <= 1}
              onClick={() => setInvitePage(invites.page - 1)} aria-label="Previous page">‹</Button>
            <span> Page {invites.page} of {invites.pages ?? Math.max(1, Math.ceil(invites.total / (invites.page_size ?? 25)))} · {formatNumber(invites.total)} invites </span>
            <Button type="button" variant="ghost" size="sm"
              disabled={invites.page >= (invites.pages ?? Math.ceil(invites.total / (invites.page_size ?? 25)))}
              onClick={() => setInvitePage(invites.page + 1)} aria-label="Next page">›</Button>
          </p>
        )}
      </Card>
    </>
  );
}
