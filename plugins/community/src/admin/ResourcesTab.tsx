// Access matrix (v17): every resource x tier on one screen. Audience
// + level per resource, bulk apply to a selection, and the derived
// plan benefits that members will actually see on Plans.
import { useCallback, useEffect, useRef, useState } from "react";
import { call } from "./api";
import { TIER_LABELS, TIER_SLOTS, planBenefitLines, soldPlanSlots } from "../rules";
import type { DerivedBenefits, OfferRow, ResourceGateRow, ResourceKind, TierRow, TierSlot } from "../rules";
import { Button } from "../../../../src/components/ui/button";
import { Card } from "../../../../src/components/ui/card";
import { Input } from "../../../../src/components/ui/input";
import { Label } from "../../../../src/components/ui/label";
import { NativeSelect } from "../../../../src/components/ui/native-select";
import { confirmDialog } from "../confirm-dialog";
import {
  Badge, Disclosure, EmptyState, ErrorAlert, Row, SectionHeader, Skeleton,
  bulkBarClass, checkInputClass, checkLabelClass, filtersClass,
  formatNumber, mutedClass, pagerClass,
} from "./window";

interface ResourceGroupMeta {
  total: number; page: number; pages: number; page_size: number;
}
interface ResourceList {
  resources: ResourceGateRow[];
  benefits: Record<TierSlot, DerivedBenefits>;
  groups?: Partial<Record<ResourceKind, ResourceGroupMeta>>;
  group?: ResourceKind | null;
}

const KIND_LABEL: Record<ResourceKind, string> = {
  course: "Courses", module: "Modules", lesson: "Lessons", quest: "Quests",
  event: "Events", category: "Categories", post: "Posts",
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
  const [offers, setOffers] = useState<OfferRow[]>([]);
  const [error, setError] = useState("");
  const [tiersError, setTiersError] = useState("");
  const [search, setSearch] = useState("");
  const [pages, setPages] = useState<Partial<Record<ResourceKind, number>>>({});
  const loadSeq = useRef(0);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [bulkAudience, setBulkAudience] = useState("premium");
  const [bulkLevel, setBulkLevel] = useState(0);
  const [busy, setBusy] = useState(false);
  const ask = confirmDialog;

  const loadTiers = useCallback(async () => {
    try {
      const r = await call<{ tiers: TierRow[]; offers?: OfferRow[] }>("tiers", { action: "list" });
      setTiers(r.tiers);
      setOffers(r.offers ?? []);
      setTiersError("");
    } catch (e) {
      setTiersError(`Could not load plans for benefit preview${
        e instanceof Error ? ` (${e.message})` : ""}.`);
    }
  }, []);

  // Per-group server paging/search (pagination phase 3): sends
  // q + pages (or group + page for one group's pager) through the
  // existing resources list action. NOTE: manage-routes currently
  // ignores these params and returns page 1 of every group; wiring
  // listResources({group,page,pages,q}) there activates this.
  const load = useCallback(async (
    nextPages: Partial<Record<ResourceKind, number>>, q: string,
  ) => {
    const mine = ++loadSeq.current;
    try {
      const out = await call<ResourceList>("resources", {
        action: "list", q: q.trim() || undefined, pages: nextPages, page_size: 25,
      });
      if (loadSeq.current !== mine) return;
      setData(out);
      setError("");
    } catch {
      if (loadSeq.current === mine) setError("Could not load resources.");
    }
  }, []);

  const loadGroup = async (kind: ResourceKind, page: number) => {
    const nextPages = { ...pages, [kind]: page };
    setPages(nextPages);
    const mine = ++loadSeq.current;
    try {
      const out = await call<ResourceList>("resources", {
        action: "list", group: kind, page,
        q: search.trim() || undefined, page_size: 25,
      });
      if (loadSeq.current !== mine) return;
      setData((prev) => {
        // Route not wired yet: it returns every group page 1 with no
        // group echo — take it whole instead of merging wrongly.
        if (!prev || out.group !== kind) return out;
        return {
          ...out,
          resources: [
            ...prev.resources.filter((r) => r.kind !== kind),
            ...out.resources,
          ],
          groups: { ...prev.groups, ...out.groups },
        };
      });
    } catch {
      if (loadSeq.current === mine) setError("Could not load resources.");
    }
  };

  useEffect(() => { void loadTiers(); }, [loadTiers]);
  useEffect(() => {
    const t = window.setTimeout(() => void load(pages, search), search ? 300 : 0);
    return () => window.clearTimeout(t);
    // pages changes go through loadGroup; search resets them below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, load]);

  const visible = data?.resources ?? [];

  const apply = async (body: Record<string, unknown>, msg: string) => {
    if (busy) return;
    setBusy(true);
    try {
      await call<ResourceList>("resources", body);
      // Reload the current search/pages view (mutation response is
      // page 1 of every group; benefits refresh with the reload).
      await load(pages, search);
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
    .map((kind) => ({
      kind,
      rows: visible.filter((r) => r.kind === kind),
      meta: data?.groups?.[kind],
    }))
    .filter((g) => g.rows.length > 0 || (g.meta?.total ?? 0) > 0);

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
      <Card>
        <SectionHeader title={<>Access — resource × tier{!isOwner && <> <Badge variant="muted">Owner only</Badge></>}</>} />
        <p className={mutedClass}>The one gate matrix: one gate per resource, saves immediately. Classroom, Events and Quests editors save gates through this same door; Plans benefits follow.</p>
        {error && <ErrorAlert>{error}</ErrorAlert>}
        {tiersError && <ErrorAlert>{tiersError}{" "}
          <Button type="button" variant="outline" size="sm" onClick={() => void loadTiers()}>Retry</Button></ErrorAlert>}
        {!data && !error && <Skeleton label="Loading resources…" />}
        {data && (
          <>
            <div className={filtersClass}>
              <Label htmlFor="resources-search">Search</Label>
              <Input id="resources-search" placeholder="Search resources" value={search}
                className="min-w-56 flex-1"
                onChange={(e) => { setSearch(e.target.value); setPages({}); }} />
            </div>
            {checked.size > 0 && (
              <div className={bulkBarClass}>
                <strong>{formatNumber(checked.size)} selected</strong>
                <Label htmlFor="resources-bulk-audience">Audience</Label>
                <NativeSelect id="resources-bulk-audience" value={bulkAudience} onChange={(e) => setBulkAudience(e.target.value)}>
                  {AUDIENCES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                </NativeSelect>
                <Label htmlFor="resources-bulk-level">Level</Label>
                <NativeSelect id="resources-bulk-level" value={bulkLevel} onChange={(e) => setBulkLevel(Number(e.target.value))}>
                  {Array.from({ length: 10 }, (_, i) => (
                    <option key={i} value={i}>{i === 0 ? "Any level" : `Level ${i}+`}</option>
                  ))}
                </NativeSelect>
                <Button type="button" variant="outline" size="sm" disabled={busy}
                  onClick={() => void applyBulk()}>Apply to selected</Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => setChecked(new Set())}>
                  Clear
                </Button>
              </div>
            )}
            {groups.map(({ kind, rows, meta }) => {
              const list = rows.map((r) => {
                    const key = `${r.kind}:${r.id}`;
                    const inheriting = INHERITABLE.includes(r.kind)
                      && (r.gate_mode === "inherit" || (r.kind === "post" && r.stored_gate_tier === null));
                    const audienceValue = inheriting ? "inherit"
                      : r.stored_gate_tier ?? r.gate_tier ?? "member";
                    return (
                      <Row key={key}
                        title={<>
                            <input type="checkbox" className={checkInputClass} disabled={!isOwner} checked={checked.has(key)}
                              onChange={() => toggle(key)}
                              aria-label={`Select ${r.title}`} />
                            {r.title || "(untitled)"}
                          </>}
                        badges={<>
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
                          </>}
                        actions={<>
                          <NativeSelect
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
                          </NativeSelect>
                          <NativeSelect
                            value={r.stored_gate_level ?? r.gate_level}
                            disabled={busy || inheriting || !isOwner} title={!isOwner ? "Owner only" : undefined}
                            aria-label={`Level for ${r.title}`}
                            onChange={(e) => setOne(r, { gate_level: Number(e.target.value) })}>
                            {Array.from({ length: 10 }, (_, i) => (
                              <option key={i} value={i}>{i === 0 ? "Any level" : `Level ${i}+`}</option>
                            ))}
                          </NativeSelect>
                          {r.kind === "category" && (
                            <label className={checkLabelClass}>
                              <input type="checkbox" className={checkInputClass} checked={!!r.read_only} disabled={busy || !isOwner}
                                onChange={(e) => setOne(r, { read_only: e.target.checked })} />
                              {" "}Read-only
                            </label>
                          )}
                        </>} />
                    );
              });
              // One kind only: nothing to fold. Otherwise each kind
              // starts closed; an active search opens the matches.
              const total = meta?.total ?? rows.length;
              const pager = meta && meta.pages > 1 ? (
                <p className={pagerClass}>
                  <Button type="button" variant="ghost" size="sm" disabled={meta.page <= 1}
                    onClick={() => void loadGroup(kind, meta.page - 1)} aria-label={`Previous ${KIND_LABEL[kind]} page`}>‹</Button>
                  <span> Page {meta.page} of {meta.pages} · {formatNumber(total)} {KIND_LABEL[kind].toLowerCase()} </span>
                  <Button type="button" variant="ghost" size="sm" disabled={meta.page >= meta.pages}
                    onClick={() => void loadGroup(kind, meta.page + 1)} aria-label={`Next ${KIND_LABEL[kind]} page`}>›</Button>
                </p>
              ) : null;
              return groups.length === 1 ? (
                <div key={kind}>
                  <h4 className="mb-2 mt-4 text-sm font-semibold">{KIND_LABEL[kind]} ({formatNumber(total)})</h4>
                  {list}
                  {pager}
                </div>
              ) : (
                <Disclosure key={`${kind}:${search.trim() ? "search" : "all"}`}
                  title={`${KIND_LABEL[kind]} (${formatNumber(total)})`}
                  defaultOpen={!!search.trim()}>
                  {list}
                  {pager}
                </Disclosure>
              );
            })}
            {visible.length === 0 && <EmptyState>No resources match.</EmptyState>}
          </>
        )}
      </Card>
      {data && (
        <Card>
          <Disclosure title="What Plans will promise">
          {TIER_SLOTS.map((slot) => {
            const tier = tiers.find((t) => t.slot === slot);
            const list = planBenefitLines(slot, data.benefits,
              { hidden: tier?.benefit_hidden, manual: tier?.benefits, soldSlots: soldPlanSlots(tiers, offers) });
            return (
            <div key={slot}>
              <h4 className="mb-2 mt-4 text-sm font-semibold">{TIER_LABELS[slot]}</h4>
              {list.length
                ? <ul className="list-none space-y-1 text-sm">{list.map((line, i) => <li key={`${line}-${i}`}>✓ {line}</li>)}</ul>
                : <p className={mutedClass}>Nothing unlocks at this tier yet.</p>}
            </div>
            );
          })}
          </Disclosure>
        </Card>
      )}
    </>
  );
}
