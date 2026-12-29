// Fase 3E smoke + axe. Mandatory surfaces render in a real browser;
// member-only surfaces assert the guest gate (no session can be
// minted in CI). Axe and touch-target violations are a baseline
// that may only go down: a new violation id, or a count above the
// recorded baseline, fails. Lower the baseline in the same change
// that fixes violations; never raise it to go green.
import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import baseline from "./axe-baseline.json" with { type: "json" };

const SURFACES: [string, string][] = [
  ["home-en", "/"],
  ["community-guest", "/community/sdq"],
  ["plans", "/community/sdq/plans"],
  ["sign-in", "/community/sdq/sign-in"],
  ["pay", "/pay/smoke-order"],
];

async function readSeoCounts(page: Page) {
  return page.evaluate(() => {
    const n = (sel: string) => document.querySelectorAll(sel).length;
    return {
      description: n('meta[name="description"]'),
      canonical: n('link[rel="canonical"]'),
      ogTitle: n('meta[property="og:title"]'),
      ogType: n('meta[property="og:type"]'),
      ogUrl: n('meta[property="og:url"]'),
      ogDescription: n('meta[property="og:description"]'),
      ogImage: n('meta[property="og:image"]'),
      twitterCard: n('meta[name="twitter:card"]'),
    };
  });
}

async function expectSingleSeo(page: Page) {
  // Community shell swaps/reloads itself once after load
  // (ClientRouter); an evaluate can race that navigation in CI.
  // Retry the read, never the assertion.
  let counts: Record<string, number> | null = null;
  for (let attempt = 0; attempt < 5 && !counts; attempt++) {
    try {
      counts = await readSeoCounts(page);
    } catch (e) {
      if (!String(e).includes("Execution context was destroyed"))
        throw e;
      await page.waitForLoadState("load");
    }
  }
  if (!counts) throw new Error("SEO read raced navigation 5 times");
  expect(counts.description).toBe(1);
  expect(counts.canonical).toBe(1);
  expect(counts.ogTitle).toBe(1);
  expect(counts.ogType).toBe(1);
  expect(counts.ogUrl).toBe(1);
  expect(counts.ogDescription).toBe(1);
  expect(counts.ogImage).toBeLessThanOrEqual(1);
  expect(counts.twitterCard).toBeLessThanOrEqual(1);
}

for (const [name, path] of SURFACES) {
  test(`surface ${name} renders 200 with single SEO set`, async ({ page }) => {
    const res = await page.goto(path, { waitUntil: "load" });
    expect(res?.status()).toBe(200);
    await expectSingleSeo(page);
  });
}

test("home-id renders Indonesian homepage", async ({ browser }) => {
  const ctx = await browser.newContext({ locale: "id-ID" });
  const page = await ctx.newPage();
  const res = await page.goto("/id", { waitUntil: "load" });
  expect(res?.status()).toBe(200);
  expect(await page.evaluate(() => document.documentElement.lang))
    .toContain("id");
  await expectSingleSeo(page);
  await ctx.close();
});

test("member surfaces gate guests to sign-in", async ({ page }) => {
  for (const path of ["/community/sdq/manage", "/community/sdq/checkout"]) {
    await page.goto(path, { waitUntil: "load" });
    expect(page.url()).toContain("/sign-in");
  }
});

test("consent dialog keyboard: open, customize, reject, escape", async ({ page }) => {
  await page.goto("/", { waitUntil: "load" });
  const door = page.locator("[data-cookie-settings]").first();
  await door.scrollIntoViewIfNeeded();
  await door.click();
  const dialog = page.locator("[data-consent-banner]");
  await expect(dialog).toBeVisible();
  // Focus moved inside the modal dialog.
  expect(await page.evaluate(() =>
    document.querySelector("[data-consent-banner]")
      ?.contains(document.activeElement))).toBe(true);
  const customize = dialog.locator('[data-consent="customize"]');
  // Cookie-settings door opens with options expanded; Customize
  // toggles them closed and open again (aria-expanded follows).
  await expect(customize).toHaveAttribute("aria-expanded", "true");
  await expect(dialog.locator("[data-consent-options]")).toBeVisible();
  await customize.click();
  await expect(customize).toHaveAttribute("aria-expanded", "false");
  await expect(dialog.locator("[data-consent-options]")).toBeHidden();
  await customize.click();
  await expect(customize).toHaveAttribute("aria-expanded", "true");
  await expect(dialog.locator("[data-consent-options]")).toBeVisible();
  await dialog.locator('[data-consent="reject"]').click();
  await expect(dialog).toBeHidden();
  // Reject-all: versioned cookie, and no persistent subject id.
  const cookies = await page.context().cookies();
  const consent = cookies.find((c) => c.name === "sdq_consent");
  expect(consent).toBeTruthy();
  const parsed = JSON.parse(decodeURIComponent(consent!.value));
  expect(parsed.analytics).toBe(false);
  expect(parsed.marketing).toBe(false);
  expect(typeof parsed.version).toBe("string");
  expect(parsed.version.length).toBeGreaterThan(0);
  expect(typeof parsed.at).toBe("string");
  expect(cookies.some((c) => c.name === "sdq_consent_id")).toBe(false);
  // Escape closes and focus returns to the door.
  await door.click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(await page.evaluate(() =>
    document.activeElement?.hasAttribute("data-cookie-settings")))
    .toBe(true);
});

test("sort menu keyboard: arrow opens and moves, escape closes", async ({ page }) => {
  await page.goto("/community/sdq", { waitUntil: "load" });
  const trigger = page.locator(".sort-menu__btn");
  await trigger.focus();
  await page.keyboard.press("ArrowDown");
  const menu = page.locator("#cm-sort-menu");
  await expect(menu).toBeVisible();
  expect(await page.evaluate(() =>
    document.querySelector("#cm-sort-menu")
      ?.contains(document.activeElement))).toBe(true);
  const first = await page.evaluate(() =>
    document.activeElement?.textContent?.trim());
  await page.keyboard.press("ArrowDown");
  const second = await page.evaluate(() =>
    document.activeElement?.textContent?.trim());
  expect(second).not.toBe(first);
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
});

test("touch targets >=44 at 360/768/1024 (baseline only down)", async ({ page }) => {
  for (const width of [360, 768, 1024]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/community/sdq", { waitUntil: "load" });
    const small = await page.evaluate(() => {
      const els = [...document.querySelectorAll<HTMLElement>(
        "button, input, select, textarea, .cm__tab, [role='menuitem']")];
      return els
        .filter((el) => {
          const r = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          return r.width > 0 && r.height > 0 &&
            style.visibility !== "hidden" && style.display !== "none" &&
            (r.height < 44 || r.width < 24);
        })
        .map((el) => `${el.tagName.toLowerCase()}.${el.className} ` +
          `${Math.round(el.getBoundingClientRect().width)}x` +
          `${Math.round(el.getBoundingClientRect().height)}`);
    });
    const allowed = (baseline.targets as Record<string, number>)[
      String(width)] ?? 0;
    expect(small, `width ${width}: ${small.join(", ")}`)
      .toHaveLength(Math.min(small.length, allowed));
    expect(small.length).toBeLessThanOrEqual(allowed);
  }
});

for (const [name, path] of SURFACES.slice(0, 4)) {
  test(`axe ${name} no new violations over baseline`, async ({ page }) => {
    await page.goto(path, { waitUntil: "load" });
    const results = await new AxeBuilder({ page }).analyze();
    const counts: Record<string, number> = {};
    for (const v of results.violations)
      counts[v.id] = v.nodes.length;
    const allowed = (baseline.axe as Record<string,
      Record<string, number>>)[name] ?? {};
    for (const [id, n] of Object.entries(counts)) {
      expect(allowed[id] ?? 0,
        `${name} axe ${id}=${n} exceeds baseline ${allowed[id] ?? 0}`)
        .toBeGreaterThanOrEqual(n);
    }
  });
}
