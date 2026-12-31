// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// Manage focused contract: one task per screen. Settings one Save,
// Overview queue before System, Access folded + confirm Free,
// primitives exist. Dependency guard updated by the approved public
// design-system pilot (19-file revision, 2026-12-19): the pilot deps
// are the single Manage foundation; anything beyond them stays banned.
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");
const admin = (f: string) => read(`../src/admin/${f}`);
// One reachability assertion per behaviour (Kontrak I ratchet).
const hasAll = (src: string, parts: string[]) =>
  parts.every((part) => src.includes(part));

describe("manage focused", () => {
  test("Settings: subtabs + one sticky save, stale copy gone", () => {
    const s = admin("SettingsTab.tsx");
    expect(hasAll(s, ["<WindowTabs", "<StickySaveBar",
      'Disclosure title="Dry-run preview"'])).toBe(true);
    expect(s.match(/<StickySaveBar/g)?.length).toBe(1);
    expect(s).not.toContain("EmDash Admin (role 50)");
  });

  test("Overview: queue before System disclosure, compact empties", () => {
    const o = admin("OverviewTab.tsx");
    expect(o.indexOf("Moderation queue")).toBeLessThan(o.indexOf('title="System"'));
    expect(hasAll(o, ["<EmptyState compact>", "<SidePanel"])).toBe(true);
  });

  test("Access folded per kind + confirm before Free", () => {
    const r = admin("ResourcesTab.tsx");
    expect(hasAll(r, ["<Disclosure", "confirmDialog"])).toBe(true);
    expect(r.toLowerCase()).toContain("free?");
    expect(r).not.toContain("useConfirm");
  });

  test("Members/Quests detail in SidePanel, confirm role raise", () => {
    expect(hasAll(admin("MembersTab.tsx"),
      ["<SidePanel", 'title="Filters"'])).toBe(true);
    expect(admin("QuestsTab.tsx")).toContain("<SidePanel");
  });

  test("Plans one save model, Events more options, Classroom gate reachable", () => {
    expect(admin("PlansTab.tsx")).not.toContain("Save offer");
    expect(admin("EventsTab.tsx")).toContain('title="More options"');
    // Gate stays reachable at every level through the one
    // GateControl door: course via "Change access", module via its
    // row menu "Access gate", lesson in its editor only (Fase gate:
    // the duplicate lesson row control is dead).
    const classroom = admin("ClassroomTab.tsx");
    expect(classroom).toContain("Change access");
    for (const target of ['target="course"', 'target="module"', 'target="lesson"'])
      expect(classroom.match(new RegExp(`<GateControl ${target}`, "g"))).toHaveLength(1);
    expect(classroom.match(/>Access gate</g)).toHaveLength(1);
    expect(classroom).not.toContain("openGateLesson");
  });

  test("Classroom outline tree: shared primitives, add rows, no text glyphs", () => {
    // Phase B: curriculum is a Collapsible outline tree (shadcn
    // sidebar-11 + Circle/Teachable) composed from the window
    // owner's row/tree primitives — no second row system, no
    // always-open add toolbar/input, no text-symbol icons.
    const win = admin("window.tsx");
    for (const name of ["TreeGroup", "TreeAddRow", "DragHandle"])
      expect(win).toContain(`export function ${name}`);
    const classroom = admin("ClassroomTab.tsx");
    for (const glyph of ["▸", "▾", "⠿", "‹", "›"]) {
      expect(classroom).not.toContain(glyph);
      expect(win).not.toContain(glyph);
    }
  });

  test("primitives + animation + reduced motion, only approved pilot deps", () => {
    const win = admin("window.tsx");
    for (const name of ["Disclosure", "SidePanel", "StickySaveBar"])
      expect(win).toContain(`export function ${name}`);
    const manageCss = read("../../../src/styles/manage.css");
    expect(manageCss).toContain("prefers-reduced-motion");
    const pkg = JSON.parse(read("../../../package.json"));
    const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
    // Approved pilot foundation (shadcn copy-in + Radix + Tailwind v4):
    for (const approved of [
      "tailwindcss", "@tailwindcss/vite", "radix-ui",
      "class-variance-authority", "clsx", "tailwind-merge", "lucide-react",
    ])
      expect(deps).toContain(approved);
    // Still banned: shadcn as a package (copy-in only) and per-widget
    // Radix packages beside the single radix-ui umbrella.
    for (const banned of ["@radix-ui/react-dialog", "shadcn"])
      expect(deps).not.toContain(banned);
    expect(deps.filter((d) => d.startsWith("@radix-ui/"))).toEqual([]);
  });
  test("batch 4: categories in their places, one manager, no Settings copy", () => {
    const win = admin("window.tsx");
    expect(win.match(/export function CategoryManager/g)?.length).toBe(1);
    for (const [file, kind] of [["OverviewTab.tsx", "feed"], ["ClassroomTab.tsx", "course"], ["QuestsTab.tsx", "quest"]] as const)
      expect(admin(file).match(new RegExp(`<CategoryManager kind="${kind}"`, "g"))?.length).toBe(1);
    const s = admin("SettingsTab.tsx");
    expect(s).not.toContain('"categories", "Categories"');
    expect(s).not.toContain("<CategoryManager");
    expect(admin("ClassroomTab.tsx")).not.toContain("Settings → Categories");
    expect(admin("QuestsTab.tsx")).not.toContain("Settings → Categories");
    // Dashboard title is the community name alone (Henry 2026-12-23).
    const shell = read("../src/admin.tsx");
    expect(shell).not.toContain('text-muted-foreground">Manage</span>');
  });


  test("batch N: role known before tabs mount, deep-link gated", () => {
    const shell = read("../src/admin.tsx");
    // No tab list / mount before summary or moderator probe answers;
    // one allowed-tab answer gates sidebar, redirect and mount.
    expect(hasAll(shell, ["roleKnown", "tabAllowed", "accessDenied",
      "Loading your role"])).toBe(true);
    expect(shell).not.toContain("new Set([route.tab])");
    expect(shell).not.toContain("tabs will surface the error");
    for (const id of ["overview", "members", "classroom", "events",
      "quests", "plans", "payment", "access", "settings"])
      expect(shell).toContain(`tabAllowed("${id}")`);
  });

  test("batch N: Settings read-only non-owner, no fake defaults", () => {
    const s = admin("SettingsTab.tsx");
    expect(s).toContain("if (!summary) return");
    expect(s).toContain("non-owner Settings is read-only");
    for (const id of ["settings-watched-words", "settings-blocked-domains",
      "settings-mention-limit"])
      expect(s).toContain(`id="${id}"`);
    expect(s.match(/disabled=\{!isOwner/g)?.length).toBeGreaterThanOrEqual(10);
    expect(s).toContain("staleNote");
  });

  test("batch N: keep-alive refetch + empty differs from error", () => {
    for (const file of ["OverviewTab.tsx", "MembersTab.tsx",
      "ClassroomTab.tsx", "QuestsTab.tsx", "SettingsTab.tsx"]) {
      const src = admin(file);
      expect(src).toContain("wasActive");
      expect(src).toContain("active");
    }
    const win = admin("window.tsx");
    expect(win).toContain("useState<Category[] | null>(null)");
    expect(win).toContain("categories === null && !error");
    const overview = admin("OverviewTab.tsx");
    // One section failing never blanks the others; no early return.
    expect(overview).not.toContain("if (!stats && !moderatorOnly) return");
    expect(hasAll(overview, ["statsError", "hiddenError", "logError",
      "reviewsError"])).toBe(true);
    const quests = admin("QuestsTab.tsx");
    expect(quests).toContain("useState<SubmissionRow[] | null>(null)");
    expect(quests).not.toContain(".catch(() => undefined)");
    expect(admin("ClassroomTab.tsx")).not.toContain(".catch(() => undefined)");
  });
});

describe("Fase 1 satu pintu: Members tier one control", () => {
  test("sidebar is the only tier control; table badge; no Revoke button", () => {
    const m = admin("MembersTab.tsx");
    expect(m.match(/id="members-tier"/g)).toHaveLength(1);
    expect(hasAll(m, ["<Badge variant={tierVariant(m.tier)}>",
      "Standard at expiry (${expiry})",
      'altLabel: "End paid access now"',
      "duration_days: grantDurationDays, mode,",
      "notify(out.explanation)"])).toBe(true);
    expect(m).not.toContain("Revoke plan");
    expect(m).not.toContain("Tier for ${m.");
  });
});

describe("Fase gate satu pintu: instant everywhere, no stale save", () => {
  test("Classroom autosave/update never sends gate_tier; create sends initial only", () => {
    const c = admin("ClassroomTab.tsx");
    expect(hasAll(c, [
      "const { gate_tier: _gateTier, ...rest } = next;",
      "const { gate_tier: _gt, ...nextRest } = next;",
    ])).toBe(true);
    // Only the form-init copy remains; no update payload resends it.
    expect(c.match(/gate_tier: c\.gate_tier/g)).toHaveLength(1);
  });
  test("Events/Quests gate instant via resources door; update omits gate", () => {
    for (const [file, kind] of [["EventsTab.tsx", "event"], ["QuestsTab.tsx", "quest"]] as const) {
      const s = admin(file);
      expect(hasAll(s, [
        `call("resources", { action: "set", kind: "${kind}"`,
        "...(draft.id ? {} : { gate_tier: draft.gate_tier, gate_level: draft.gate_level })",
        "(saves immediately)",
      ])).toBe(true);
      expect(s).not.toContain("edit({ gate_tier:");
      expect(s).not.toContain("edit({ gate_level:");
    }
    // Quest reorder must not resend the list's possibly stale gate.
    expect(admin("QuestsTab.tsx")).not.toContain("gate_tier: q.gate_tier");
  });
  test("Access is the only gate matrix (bulk-set lives there alone)", () => {
    const r = admin("ResourcesTab.tsx");
    expect(hasAll(r, ["The one gate matrix", 'action: "bulk-set"'])).toBe(true);
    for (const file of ["ClassroomTab.tsx", "EventsTab.tsx", "QuestsTab.tsx"])
      expect(admin(file)).not.toContain("bulk-set");
  });
});

describe("Fase 4 satu pintu: trust, publish, moderator, payment modal", () => {
  test("Trust one name + one effect text in Overview and Members", () => {
    const o = admin("OverviewTab.tsx"); const m = admin("MembersTab.tsx");
    for (const s of [o, m]) {
      expect(s).toContain("Trust member");
      expect(s).toContain("Member trusted; their queued items are approved.");
      expect(s).not.toContain("Trust author");
    }
    expect(m).toContain("Trust members");
    expect(m).toContain("published content stays published");
  });
  test("Classroom publish one per-course door; add lesson one door", () => {
    const c = admin("ClassroomTab.tsx");
    // Editor footer Publish/Unpublish + bulk batch remain; the row
    // overflow toggle and full-editor add-lesson path are dead.
    expect(c).not.toContain('status: c.status === "published" ? "draft" : "published"');
    expect(c).not.toContain("Add lesson (full editor)");
    expect(c.match(/label="Add lesson"/g)).toHaveLength(1);
    expect(hasAll(c, ['void bulk("publish")', "void saveCourse(true)"])).toBe(true);
  });
  test("Category moderator label distinct from team moderator role", () => {
    const m = admin("MembersTab.tsx");
    expect(hasAll(m, [
      "Moderator (team — all categories)",
      "Category moderator assignment",
      "Assign category moderator",
      "does not change their team role",
      "Category moderators:",
    ])).toBe(true);
    expect(m).not.toContain(">Assign moderator</Button>");
    expect(m).not.toContain("Team: {moderators.map");
  });
  test("Payment desk: no local Dialog, host confirm decides all", () => {
    const desk = read("../../payment/src/PaymentDesk.tsx");
    expect(desk).not.toContain("components/ui/dialog");
    expect(desk).not.toContain("<Dialog");
    expect(desk.match(/hostConfirm\(/g)?.length).toBeGreaterThanOrEqual(3);
    expect(admin("PaymentTab.tsx")).toContain("confirm={confirmDialog}");
  });
});
