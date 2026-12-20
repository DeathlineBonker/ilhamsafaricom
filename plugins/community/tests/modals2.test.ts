// Geometry reason (mega P2): dialog inset/margin geometry, one owner; retained locks pin dialog CSS structure.
// @ts-ignore bun:test types are not in this project tsconfig
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
const read=(p:string)=>readFileSync(new URL(p,import.meta.url),"utf8");
describe("modals2 reaudit",()=>{
 test("no dialog inset/margin-auto conflict",()=>{
  for(const p of ["../../../src/pages/community/[slug]/index.astro","../../../src/pages/community/[slug]/calendar.astro","../../../src/pages/community/[slug]/members.astro","../../../src/components/community/GateModal.astro"])
   expect(read(p)).not.toContain("inset: 0; margin: auto");
 });
 test("escape stacking guards",()=>{
  // Layout menus/dialogs go through the one wiring (overlay
  // popovers + openDialog -> escape-stack); behavior is proven in
  // dialog-primitives-f.test.ts, no dialog[open] guard.
  const layout=read("../../../src/layouts/CommunityLayout.astro");
  expect(layout.match(/installOverlay\(\)/g)).toHaveLength(1);
  expect(layout.match(/popover="auto" data-overlay="menu"/g)?.length).toBeGreaterThanOrEqual(2);
  expect(layout).toContain("openDialog");
  expect(layout).not.toContain('document.querySelector("dialog[open]")');
  expect(read("../../../src/pages/community/[slug]/index.astro")).toContain("getClientRects().length");
 });
 test("event timezone friendly deduped",()=>{
  const s=read("../../../src/pages/community/[slug]/calendar.astro");
  expect(s).not.toContain('"Asia/Kuala_Lumpur","Asia/Makassar"');
  expect(s).toContain('replace("_"," ")} time');
 });
 test("checkout action wording",()=>{
  expect(read("../../../src/pages/community/[slug]/checkout.astro")).toContain('"Extend"');
 });
 test("dialog centering single source: global once, no per-surface translate",()=>{
  const layout=read("../../../src/layouts/CommunityLayout.astro");
  expect(layout.match(/translate:-50% -50%/g)).toHaveLength(1);
  expect(layout).toContain(":global(.cm dialog){position:fixed;left:50%;top:50%;translate:-50% -50%");
  for(const p of ["../../../src/pages/community/[slug]/index.astro","../../../src/pages/community/[slug]/calendar.astro","../../../src/pages/community/[slug]/members.astro","../../../src/pages/community/[slug]/leaderboard.astro","../../../src/pages/community/[slug]/feed/[post].astro","../../../src/components/community/GateModal.astro"])
   expect(read(p)).not.toContain("translate: -50%");
 });
});
