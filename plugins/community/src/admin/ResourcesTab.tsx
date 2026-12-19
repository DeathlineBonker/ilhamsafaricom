// Access matrix (v17): every resource x tier on one screen. Audience
// + level per resource, bulk apply to a selection, and the derived
// plan benefits that members will actually see on Plans.
import { useCallback, useEffect, useMemo, useState } from "react";
import { call } from "./api";
import { TIER_LABELS, TIER_SLOTS, planBenefitLines, soldPlanSlots } from "../rules";
import type { DerivedBenefits, ResourceGateRow, ResourceKind, TierRow, TierSlot } from "../rules";
import { Badge, Disclosure, EmptyState, SectionHeader, Skeleton, useConfirm } from "./ui";

interface ResourceList {
  resources: ResourceGateRow[];
  benefits: Record<TierSlot, DerivedBenefits>;
}

const KIND_LABEL: Record<ResourceKind, string> = {
  course: "Courses", module: "Modules", lesson: "Lessons", quest: "Quests",
  event: "Events", category: "Categories", post: "Posts (latest 200)",
};
const AUDIENCES = [
  ["free", "Free (visitor)"], ["member", "Members (Standard+)"],
  ["premium", "Premium"], ["vip", "VIP"],
] as const;
const INHERITABLE: ResourceKind[] = ["module", "lesson", "post"];

export function ResourcesTab({ notify, isOwner = false }: {
  notify: (msg: string) => void;
  onDirtyChange: (dirty: boolean) => void;
  isOwner?: boolean;
}) {
  const [data, setData] = useState<ResourceList | null>(null);
  const [tiers, setTiers] = useState<TierRow[]>([]);
  const [error, setError] = useState("");
  const [tiersError, setTiersError] = useState("");
  const [search, setSearch] = useState("");
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [bulkAudience, setBulkAudience] = useState("premium");
  const [bulkLevel, setBulkLevel] = useState(0);
  const [busy, setBusy] = useState(false);
  const [dialog, ask] = useConfirm();

  const loadTiers = useCallback(async () => {
    try {
      const r = await call<{ tiers: TierRow[] }>("tiers", { action: "list" });
      setTiers(r.tiers);
      setTiersError("");
    } catch (e) {
      setTiersError(`Could not load plans for benefit preview${
        e instanceof Error ? ` (${e.message})` : ""}.`);
    }
  }, []);

  useEffect(() => {
    void call<ResourceList>("resources", { action: "list" })
      .then(setData)
      .catch(() => setError("Could not load resources."));
    void loadTiers();
  }, [loadTiers]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.resources ?? []).filter((r) => !q || r.title.toLowerCase().includes(q));
  }, [data, search]);

  const apply = async (body: Record<string, unknown>, msg: string) => {
    if (busy) return;
    setBusy(true);
    try {
      const next = await call<ResourceList>("resources", body);
      setData(next);
      notify(msg);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save gate.");
    } finally {
      setBusy(false);
    }
  };

  const setOne = (r: ResourceGateRow, patch: Partial<ResourceGateRow> & { audience?: string }) => {
    const audience = patch.audience
      ?? (INHERITABLE.includes(r.kind) && r.stored_gate_tier === null
        ? "inherit" : r.stored_gate_tier ?? r.gate_tier ?? "member");
    void apply({
      action: "set", kind: r.kind, id: r.id,
      gate_tier: audience === "inherit" ? null : audience,
      gate_level: patch.gate_level ?? r.stored_gate_level ?? r.gate_level,
      gate_read_only: patch.read_only ?? r.read_only ?? false,
    }, `${r.title}: access updated.`);
  };

  const toggle = (key: string) => setChecked((prev) => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });

  const groups = (Object.keys(KIND_LABEL) as ResourceKind[])
    .map((kind) => ({ kind, rows: visible.filter((r) => r.kind === kind) }))
    .filter((g) => g.rows.length > 0);

  // Opening a gate to Free is the owner's business decision: confirm
  // first, naming the consequence. Cancel = no API call and the
  // select returns to its previous value.
  const changeAudience = async (
    r: ResourceGateRow, audience: string, current: string, el: HTMLSelectElement,
  ) => {
    if (audience === "free" && current !== "free") {
      el.value = current;
      const ok = await ask({
        title: `Make "${r.title || "(untitled)"}" free?`,
        body: "Everyone can access it — visitors without an account included, "
          + "no membership or payment needed. You can change the gate back any time.",
        confirmLabel: "Make free",
        danger: true,
      });
      if (!ok) return;
    }
    setOne(r, { audience });
  };

  const applyBulk = async () => {
    if (bulkAudience === "free") {
      const ok = await ask({
        title: `Make ${checked.size} resource${checked.size === 1 ? "" : "s"} free?`,
        body: "Everyone can access them — visitors without an account included, "
          + "no membership or payment needed. You can change the gates back any time.",
        confirmLabel: "Make free",
        danger: true,
      });
      if (!ok) return;
    }
    const items = [...checked].map((key) => {
      const [kind, id] = key.split(/:(.*)/s).filter(Boolean);
      return { kind, id };
    });
    await apply({
      action: "bulk-set", items,
      gate_tier: bulkAudience, gate_level: bulkLevel,
    }, `Access applied to ${items.length} resources.`);
    setChecked(new Set());
  };

  return (
    <>
      {dialog}
      <div className="cm-card">
        <SectionHeader title="Access — resource × tier" />
        <p className="cm-muted">
          One gate per resource: who can open it (audience) and the minimum
          level. Changes save immediately and the Plans page benefits below
          update from these real gates — what is promised is what unlocks.
        </p>
        {!isOwner && <p className="cm-muted">Access gates are owner-only — you can view them here, but changing who can open paid value needs the community owner.</p>}
        {error && <p className="cm-error">{error}</p>}
        {tiersError && <p className="cm-error">{tiersError}{" "}
          <button type="button" className="cm-ghost" onClick={() => void loadTiers()}>Retry</button></p>}
        {!data && !error && <Skeleton label="Loading resources…" />}
        {data && (
          <>
            <div className="cm-filters">
              <input placeholder="Search resources" value={search}
                onChange={(e) => setSearch(e.target.value)} aria-label="Search resources" />
            </div>
            {checked.size > 0 && (
              <div className="cm-bulkbar">
                <strong>{checked.size} selected</strong>
                <select value={bulkAudience} onChange={(e) => setBulkAudience(e.target.value)}
                  aria-label="Bulk audience">
                  {AUDIENCES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                </select>
                <select value={bulkLevel} onChange={(e) => setBulkLevel(Number(e.target.value))}
                  aria-label="Bulk level">
                  {Array.from({ length: 10 }, (_, i) => (
                    <option key={i} value={i}>{i === 0 ? "Any level" : `Level ${i}+`}</option>
                  ))}
                </select>
                <button type="button" className="cm-secondary" disabled={busy}
                  onClick={() => void applyBulk()}>Apply to selected</button>
                <button type="button" className="cm-ghost" onClick={() => setChecked(new Set())}>
                  Clear
                </button>
              </div>
            )}
            {groups.map(({ kind, rows }) => {
              const list = rows.map((r) => {
                    const key = `${r.kind}:${r.id}`;
                    const inheriting = INHERITABLE.includes(r.kind)
                      && (r.gate_mode === "inherit" || (r.kind === "post" && r.stored_gate_tier === null));
                    const audienceValue = inheriting ? "inherit"
                      : r.stored_gate_tier ?? r.gate_tier ?? "member";
                    return (
                      <div className="cm-row" key={key}>
                        <div className="cm-row-main">
                          <div className="cm-row-title">
                            <input type="checkbox" disabled={!isOwner} checked={checked.has(key)}
                              onChange={() => toggle(key)}
                              aria-label={`Select ${r.title}`} />
                            {r.title || "(untitled)"}
                            {r.status && r.status !== "published" && (
                              <Badge variant="muted">{r.status}</Badge>
                            )}
                            {r.read_only && <Badge variant="gold">Read-only</Badge>}
                            {(r.effective_gate_tier && r.effective_gate_tier !== (r.stored_gate_tier ?? r.effective_gate_tier)
                              || (r.effective_gate_level ?? 0) !== (r.stored_gate_level ?? 0)) && (
                              <Badge variant="muted">
                                Effective: {AUDIENCES.find(([v]) => v === r.effective_gate_tier)?.[1] ?? r.effective_gate_tier}
                                {(r.effective_gate_level ?? 0) > 0 ? ` · Level ${r.effective_gate_level}+` : ""}
                              </Badge>
                            )}
                          </div>
                        </div>
                        <div className="cm-row-actions">
                          <select
                            value={audienceValue}
                            disabled={busy || !isOwner} title={!isOwner ? "Owner only" : undefined}
                            aria-label={`Audience for ${r.title}`}
                            onChange={(e) => {
                              const el = e.currentTarget;
                              void changeAudience(r, e.target.value, audienceValue, el);
                            }}>
                            {INHERITABLE.includes(r.kind) && (
                              <option value="inherit">
                                Inherit{r.kind === "post" ? " category" : " parent"}
                              </option>
                            )}
                            {AUDIENCES.map(([v, label]) => (
                              <option key={v} value={v}>{label}</option>
                            ))}
                          </select>
                          <select
                            value={r.stored_gate_level ?? r.gate_level}
                            disabled={busy || inheriting || !isOwner} title={!isOwner ? "Owner only" : undefined}
                            aria-label={`Level for ${r.title}`}
                            onChange={(e) => setOne(r, { gate_level: Number(e.target.value) })}>
                            {Array.from({ length: 10 }, (_, i) => (
                              <option key={i} value={i}>{i === 0 ? "Any level" : `Level ${i}+`}</option>
                            ))}
                          </select>
                          {r.kind === "category" && (
                            <label className="cm-check">
                              <input type="checkbox" checked={!!r.read_only} disabled={busy || !isOwner}
                                onChange={(e) => setOne(r, { read_only: e.target.checked })} />
                              {" "}Read-only
                            </label>
                          )}
                        </div>
                      </div>
                    );
              });
              // One kind only: nothing to fold. Otherwise each kind
              // starts closed; an active search opens the matches.
              return groups.length === 1 ? (
                <div key={kind}>
                  <h4>{KIND_LABEL[kind]} ({rows.length})</h4>
                  {list}
                </div>
              ) : (
                <Disclosure key={`${kind}:${search.trim() ? "search" : "all"}`}
                  title={`${KIND_LABEL[kind]} (${rows.length})`}
                  defaultOpen={!!search.trim()}>
                  {list}
                </Disclosure>
              );
            })}
            {visible.length === 0 && <EmptyState>No resources match.</EmptyState>}
          </>
        )}
      </div>
      {data && (
        <div className="cm-card">
          <Disclosure title="What Plans will promise"
            hint="Derived automatically from the gates above">
          <p className="cm-muted">
            Derived automatically from the gates above, plus your supplementary
            benefit text in Plans &amp; Invites.
          </p>
          {TIER_SLOTS.map((slot) => {
            const tier = tiers.find((t) => t.slot === slot);
            const list = planBenefitLines(slot, data.benefits,
              { hidden: tier?.benefit_hidden, manual: tier?.benefits, soldSlots: soldPlanSlots(tiers) });
            return (
            <div key={slot}>
              <h4>{TIER_LABELS[slot]}</h4>
              {list.length
                ? <ul>{list.map((line, i) => <li key={`${line}-${i}`}>✓ {line}</li>)}</ul>
                : <p className="cm-muted">No gated resources unlock at this tier yet.</p>}
            </div>
            );
          })}
          </Disclosure>
        </div>
      )}
    </>
  );
}
