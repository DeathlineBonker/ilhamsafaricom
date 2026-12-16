import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
const read=(p:string)=>readFileSync(new URL(p,import.meta.url),"utf8");
describe("modals2 reaudit",()=>{
 test("no dialog inset/margin-auto conflict",()=>{
  for(const p of ["../../../src/pages/community/[slug]/index.astro","../../../src/pages/community/[slug]/calendar.astro","../../../src/pages/community/[slug]/members.astro","../../../src/components/community/GateModal.astro"])
   expect(read(p)).not.toContain("inset: 0; margin: auto");
 });
 test("escape stacking guards",()=>{
  expect(read("../../../src/layouts/CommunityLayout.astro")).toContain('!document.querySelector("dialog[open]")');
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
});
