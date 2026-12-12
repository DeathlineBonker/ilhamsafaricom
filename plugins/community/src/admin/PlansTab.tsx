// Plans & Invites tab (Admin Depth C): live plan preview, member counts,
// structured benefits editor, dirty state; invites with copy/expiry/max-uses/filter.
import { useCallback, useEffect, useState } from "react";
import { call } from "./api";
import { TIER_LABELS, TIER_SLOTS } from "../rules";
import type { InviteRow, TierRow } from "../rules";
import { Badge, EmptyState, Row, SectionHeader, statusVariant, tierVariant, useConfirm } from "./ui";

interface InviteResult {
  invites: InviteRow[];
  total: number;
  page: number;
}

export function PlansTab({ notify, onDirtyChange }: {
  notify: (msg: string) => void;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [tiers, setTiers] = useState<TierRow[]>([]);
  const [saved, setSaved] = useState<Record<string, string>>({});
  const [invites, setInvites] = useState<InviteResult | null>(null);
  const [inviteTier, setInviteTier] = useState("premium");
  const [inviteEmail, setInviteEmail] = useState("");
  const [maxUses, setMaxUses] = useState(1);
  const [expiresDays, setExpiresDays] = useState("");
  const [filterStatus, setFilterStatus] = useState("");
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [revoking, setRevoking] = useState("");
  const [dialog, ask] = useConfirm();
  const anyDirty = tiers.some((t) => saved[t.slot] !== JSON.stringify(t));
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

  useEffect(() => {
    void call<TierRow[]>("tiers", { action: "list" })
      .then((rows) => {
        setTiers(rows);
        setSaved(Object.fromEntries(rows.map((t) => [t.slot, JSON.stringify(t)])));
      })
      .catch(() => setError("Could not load plans."));
  }, []);
  useEffect(() => {
    const t = window.setTimeout(() => void loadInvites(), search ? 300 : 0);
    return () => window.clearTimeout(t);
  }, [loadInvites, search]);

  const saveTier = async (tier: TierRow) => {
    try {
      const rows = await call<TierRow[]>("tiers", {
        action: "update", slot: tier.slot,
        price_label: tier.price_label, benefits: tier.benefits, active: tier.active === 1,
      });
      // Merge only the saved tier; keep other cards' unsaved edits (audit M6).
      const fresh = rows.find((t) => t.slot === tier.slot);
      if (fresh) {
        setTiers((prev) => prev.map((t) => (t.slot === tier.slot ? fresh : t)));
        setSaved((prev) => ({ ...prev, [tier.slot]: JSON.stringify(fresh) }));
      }
      notify(`${TIER_LABELS[tier.slot]} plan saved.`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed.");
    }
  };

  const createInvite = async (byEmail: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      await call<InviteResult>("invites", byEmail
        ? { action: "email", tier: inviteTier, email: inviteEmail, expires_days: expiresDays ? Number(expiresDays) : undefined }
        : { action: "create", tier: inviteTier, max_uses: maxUses, expires_days: expiresDays ? Number(expiresDays) : undefined });
      await loadInvites(invites?.page ?? 1); // preserve filter/search/page (audit M5)
      if (byEmail) setInviteEmail("");
      notify(byEmail ? "Email invite sent." : "Invite link created.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Invite failed.");
    } finally {
      setBusy(false);
    }
  };

  const patch = (slot: string, fields: Partial<TierRow>) =>
    setTiers(tiers.map((t) => (t.slot === slot ? { ...t, ...fields } : t)));

  return (
    <>
      {dialog}
      <div className="cm-card">
        <SectionHeader title="Plans" />
        {error && <p className="cm-error">{error}</p>}
        {tiers.map((tier) => {
          const dirty = saved[tier.slot] !== JSON.stringify(tier);
          const benefits = tier.benefits.split("\n");
          return (
            <div key={tier.slot} className="cm-tier">
              <h3>
                {TIER_LABELS[tier.slot]}
                <Badge variant={tierVariant(tier.slot)}>{tier.member_count} members</Badge>
                {dirty && <Badge variant="gold">Unsaved changes</Badge>}
                {!tier.active && <Badge variant="muted">Hidden</Badge>}
              </h3>
              <div className="cm-plan-grid">
                <div>
                  <label>Price label</label>
                  <input value={tier.price_label} maxLength={40} placeholder="Free"
                    onChange={(e) => patch(tier.slot, { price_label: e.target.value })} />
                  <label>Benefits</label>
                  {benefits.map((line, i) => (
                    <div key={i} className="cm-benefit-row">
                      <input value={line} placeholder="Benefit"
                        onChange={(e) => {
                          const next = [...benefits];
                          next[i] = e.target.value;
                          patch(tier.slot, { benefits: next.join("\n") });
                        }} />
                      <button type="button" className="cm-ghost" onClick={() =>
                        patch(tier.slot, { benefits: benefits.filter((_, j) => j !== i).join("\n") })
                      }>✕</button>
                    </div>
                  ))}
                  <button type="button" className="cm-ghost"
                    onClick={() => patch(tier.slot, { benefits: [...benefits, ""].join("\n") })}>
                    + Add benefit
                  </button>
                  <label className="cm-check">
                    <input type="checkbox" checked={tier.active === 1}
                      onChange={(e) => patch(tier.slot, { active: e.target.checked ? 1 : 0 })} />
                    {" "}Active (shown on the plans page)
                  </label>
                  <button type="button" disabled={!dirty} onClick={() => void saveTier(tier)}>
                    Save {TIER_LABELS[tier.slot]}
                  </button>
                </div>
                <div className="cm-plan-preview" aria-label="Preview">
                  <strong>{TIER_LABELS[tier.slot]}</strong>
                  <p className="cm-plan-price">{tier.price_label || "Free"}</p>
                  <ul>
                    {benefits.filter(Boolean).map((line, i) => <li key={i}>✓ {line}</li>)}
                  </ul>
                  {!tier.active && <p className="cm-muted">Hidden from plans page</p>}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      <div className="cm-card">
        <SectionHeader title={<>Invites{invites ? <span className="cm-muted"> ({invites.total})</span> : ""}</>} />
        <div className="cm-form-grid">
          <div className="cm-field">
            <label>Tier</label>
            <select value={inviteTier} onChange={(e) => setInviteTier(e.target.value)}>
              {TIER_SLOTS.map((slot) => <option key={slot} value={slot}>{TIER_LABELS[slot]}</option>)}
            </select>
          </div>
          <div className="cm-field">
            <label>Max uses (link invites)</label>
            <input type="number" min={1} max={1000} value={maxUses}
              onChange={(e) => setMaxUses(Math.max(1, Number(e.target.value) || 1))} />
          </div>
          <div className="cm-field">
            <label>Expires after days (optional)</label>
            <input type="number" min={1} max={365} value={expiresDays} placeholder="Never"
              onChange={(e) => setExpiresDays(e.target.value)} />
          </div>
          <div className="cm-field">
            <label>Email invite</label>
            <input type="email" value={inviteEmail} placeholder="person@example.com"
              onChange={(e) => setInviteEmail(e.target.value)} />
          </div>
        </div>
        <div className="cm-actions">
          <button type="button" disabled={busy} onClick={() => void createInvite(false)}>
            Create invite link
          </button>
          <button type="button" className="cm-secondary" disabled={busy || !inviteEmail.trim()} onClick={() => void createInvite(true)}>
            Send email invite
          </button>
        </div>

        <div className="cm-filters">
          <input placeholder="Search email or code" value={search}
            onChange={(e) => setSearch(e.target.value)} />
          <select value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)}>
            <option value="">All statuses</option>
            <option value="active">Active</option>
            <option value="revoked">Revoked</option>
          </select>
        </div>
        {invites && invites.invites.length === 0 && <EmptyState>No invites match.</EmptyState>}
        {invites?.invites.map((inv) => {
          const link = `${window.location.origin}/community/sdq/join?invite=${inv.code}`;
          const expired = inv.expires_at && new Date(inv.expires_at) <= new Date();
          const status = expired && inv.status === "active" ? "expired" : inv.status;
          return (
            <Row
              key={inv.id}
              title={inv.email ?? "Invite link"}
              badges={<>
                <Badge variant={tierVariant(inv.tier)}>{TIER_LABELS[inv.tier]}</Badge>
                <Badge variant={statusVariant(status)}>{status}</Badge>
              </>}
              meta={<>
                {inv.uses}/{inv.max_uses} used
                {inv.expires_at ? ` · expires ${inv.expires_at.slice(0, 10)}` : ""}
              </>}
              actions={inv.status === "active" && !expired ? <>
                <button type="button" className="cm-ghost" onClick={() => {
                  void navigator.clipboard.writeText(link).then(() => notify("Invite link copied."));
                }}>Copy link</button>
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
              onClick={() => void loadInvites(invites.page - 1)}>← Prev</button>
            <span> Page {invites.page} </span>
            <button type="button" className="cm-ghost"
              onClick={() => void loadInvites(invites.page + 1)}>Next →</button>
          </p>
        )}
      </div>
    </>
  );
}
