// LT-17 tab navigation: instant feedback, no double-click restart,
// and tab HTML warmed before the click.
//
// Why not Astro prefetch: data-astro-prefetch only emits
// <link rel="prefetch">. Member tab pages are private/no-store and
// anon tab pages are max-age=0, so the browser cannot hand that
// response to the ClientRouter fetch — hover prefetch paid a full
// SSR render and the click paid another one, with no visual
// feedback in between, so people clicked again and the router
// aborted + restarted the same navigation (seconds, twice).
//
// This module is the one tab-nav door instead:
// - click capture marks the target tab pending in the same frame
//   (progress bar via html.cm-nav-pending) and blocks
//   further tab clicks until astro:after-swap, so a second click
//   can neither abort nor restart the in-flight transition;
// - astro:before-preparation covers keyboard/programmatic/back-
//   forward navigations and swaps the router loader for tab URLs
//   to serve HTML from an in-memory cache (30s, same bound as the
//   anon edge TTL) or join the in-flight warm fetch — a click
//   during a warm never starts a second render;
// - tabs warm one at a time at idle after page-load (never on
//   Save-Data/2G, never while a navigation is pending or the tab
//   is hidden), plus on hover/focus intent and pointerdown.
// Any successful member mutation (member-api door) and post
// invalidation drop the cache; sign-out/checkout/pay are full
// reloads, so cached member HTML never outlives the session.
// Loader failure preventDefaults, which makes the router fall
// back to a plain full-page load — slower, never broken.

export const TAB_CACHE_TTL_MS = 30_000;
const PENDING_FAILSAFE_MS = 10_000;
const WARM_GAP_MS = 250;

export interface TabHtml {
  html: string;
  /** Final URL after redirects; only cached when it equals the key. */
  finalUrl: string;
}

type FetchFn = (url: string) => Promise<{
  ok: boolean;
  url: string;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}>;

/** In-memory tab HTML cache: fresh hit, single-flight warm. */
export class TabHtmlCache {
  private entries = new Map<string, { at: number; html: string }>();
  private inflight = new Map<string, Promise<TabHtml | null>>();
  constructor(
    private fetchFn: FetchFn,
    private now: () => number = Date.now,
    private ttlMs: number = TAB_CACHE_TTL_MS,
  ) {}

  fresh(url: string): string | null {
    const hit = this.entries.get(url);
    if (!hit) return null;
    if (this.now() - hit.at >= this.ttlMs) {
      this.entries.delete(url);
      return null;
    }
    return hit.html;
  }

  /** Warm (or join the warm already running). Never throws. */
  warm(url: string): Promise<TabHtml | null> {
    const hit = this.fresh(url);
    if (hit !== null) return Promise.resolve({ html: hit, finalUrl: url });
    const flying = this.inflight.get(url);
    if (flying) return flying;
    let job!: Promise<TabHtml | null>;
    job = (async (): Promise<TabHtml | null> => {
      try {
        const res = await this.fetchFn(url);
        const type = res.headers.get("content-type") ?? "";
        if (!res.ok || !type.includes("text/html")) return null;
        const html = await res.text();
        const finalUrl = new URL(res.url || url, url).pathname;
        // Redirected HTML (private gate, sign-in) is returned for
        // this navigation only, never cached under the tab URL.
        if (finalUrl === new URL(url).pathname)
          this.entries.set(url, { at: this.now(), html });
        return { html, finalUrl };
      } catch {
        return null;
      } finally {
        if (this.inflight.get(url) === job) this.inflight.delete(url);
      }
    })();
    this.inflight.set(url, job);
    return job;
  }

  invalidateAll(): void {
    this.entries.clear();
  }
}

/** One pending navigation at a time; second tab click is blocked. */
export class PendingNav {
  private target: string | null = null;
  get pending(): string | null {
    return this.target;
  }
  /** Begin (or move, for a superseding router navigation). */
  begin(url: string): void {
    this.target = url;
  }
  /** True when a tab click must be swallowed. */
  blocksTabClick(): boolean {
    return this.target !== null;
  }
  clear(): void {
    this.target = null;
  }
}

const TAB_SUFFIXES = [
  "", "/classroom", "/calendar", "/members",
  "/quests", "/leaderboard", "/about", "/plans",
];

/** Exact tab path under the community base (no query: cache key).
 *  Base "" (community hostname): home tab is "/", tabs are short. */
export function isTabPath(pathname: string, base: string): boolean {
  if (pathname === (base || "/")) return true;
  return TAB_SUFFIXES.some((s) => s !== "" && pathname === base + s);
}

interface PrepEvent extends Event {
  to: URL;
  formData?: FormData | null;
  signal: AbortSignal;
  loader: () => Promise<void>;
  newDocument: Document;
}

let installed = false;
let warmGeneration = 0;

export function installTabNav(): void {
  if (typeof document === "undefined") return;
  if (!document.querySelector('meta[name="astro-view-transitions-enabled"]'))
    return; // Manage/checkout/auth: full reload, no tab feedback.
  const cm = document.querySelector<HTMLElement>(".cm");
  if (!cm) return;
  // Pola C: base is "" on the community hostname (short tab
  // paths), the long community path elsewhere. Empty is a real
  // base, never "no shell" — isTabPath matches both shapes.
  const base = cm.dataset.communityBase ?? "";

  if (!installed) {
    installed = true;
    const cache = new TabHtmlCache((url) =>
      fetch(url, {
        credentials: "same-origin",
        headers: { accept: "text/html" },
      }),
    );
    const pending = new PendingNav();
    let failsafe: ReturnType<typeof setTimeout> | undefined;
    let hoverTimer: ReturnType<typeof setTimeout> | undefined;

    const tabLinks = () =>
      [...document.querySelectorAll<HTMLAnchorElement>(".cm__tabs .cm__tab")];
    const paint = () => {
      const target = pending.pending;
      document.documentElement.classList.toggle("cm-nav-pending", !!target);
      const tabs = document.querySelector(".cm__tabs");
      if (tabs) {
        if (target) tabs.setAttribute("aria-busy", "true");
        else tabs.removeAttribute("aria-busy");
      }
      for (const a of tabLinks()) {
        const isTarget =
          !!target && new URL(a.href).pathname === new URL(target).pathname;
        a.classList.toggle("cm__tab--pending", isTarget);
        if (isTarget) a.setAttribute("aria-current", "page");
        else if (!a.classList.contains("cm__tab--active"))
          a.removeAttribute("aria-current");
      }
    };
    const begin = (url: string) => {
      pending.begin(url);
      paint();
      clearTimeout(failsafe);
      // A navigation that never swaps (network hang, prevented
      // loader without unload) must not lock the tabs forever.
      failsafe = setTimeout(() => {
        pending.clear();
        paint();
      }, PENDING_FAILSAFE_MS);
    };
    const clear = () => {
      pending.clear();
      clearTimeout(failsafe);
      paint();
    };
    const tabUrlOf = (e: Event): string | null => {
      const a = (e.target as HTMLElement).closest?.(
        ".cm__tabs .cm__tab",
      ) as HTMLAnchorElement | null;
      if (!a) return null;
      const url = new URL(a.href, location.href);
      return url.origin === location.origin && isTabPath(url.pathname, base)
        ? url.href
        : null;
    };
    const plainClick = (e: MouseEvent) =>
      e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

    // Intent warm: hover/focus debounced like Astro's hover,
    // pointerdown immediate (touch has no hover; this is the
    // head start before click). Warm joins, never duplicates.
    document.addEventListener(
      "pointerover",
      (e) => {
        const url = tabUrlOf(e);
        if (!url || pending.blocksTabClick()) return;
        clearTimeout(hoverTimer);
        hoverTimer = setTimeout(() => void cache.warm(url), 80);
      },
      { passive: true },
    );
    document.addEventListener("focusin", (e) => {
      const url = tabUrlOf(e);
      if (url && !pending.blocksTabClick()) void cache.warm(url);
    });
    document.addEventListener(
      "pointerdown",
      (e) => {
        if (!plainClick(e as PointerEvent)) return;
        const url = tabUrlOf(e);
        if (url && !pending.blocksTabClick()) void cache.warm(url);
      },
      { passive: true, capture: true },
    );

    // Capture runs before the router's document bubble handler
    // (which also honours defaultPrevented): pending feedback in
    // the click frame, second tab click swallowed whole.
    document.addEventListener(
      "click",
      (e) => {
        if (!plainClick(e)) return;
        const url = tabUrlOf(e);
        if (!url) return;
        if (pending.blocksTabClick()) {
          e.preventDefault();
          e.stopPropagation();
          return;
        }
        if (new URL(url).pathname === location.pathname) return;
        begin(url);
      },
      { capture: true },
    );

    document.addEventListener("astro:before-preparation", (e) => {
      const ev = e as PrepEvent;
      // Covers back/forward, navigate(), search submit; also moves
      // pending when a non-tab link supersedes a tab navigation.
      begin(ev.to.href);
      if (ev.formData || ev.to.search || !isTabPath(ev.to.pathname, base))
        return; // default loader for everything that is not a tab
      ev.loader = async () => {
        const got = await cache.warm(ev.to.href);
        if (ev.signal.aborted) return;
        if (!got) {
          ev.preventDefault(); // router falls back to full load
          return;
        }
        if (got.finalUrl !== ev.to.pathname)
          ev.to = new URL(got.finalUrl, ev.to.href);
        const doc = new DOMParser().parseFromString(got.html, "text/html");
        doc.querySelectorAll("noscript").forEach((n) => n.remove());
        if (!doc.querySelector('meta[name="astro-view-transitions-enabled"]')) {
          ev.preventDefault(); // sign-in/manage: full load, as before
          return;
        }
        // Preload page styles the swap will need (default loader
        // does this; skipping it flashes unstyled tab content).
        const styles = [...doc.querySelectorAll('head link[rel="stylesheet"]')]
          .map((l) => l.getAttribute("href"))
          .filter(
            (href): href is string =>
              !!href && !document.querySelector(`link[rel="stylesheet"][href="${href}"]`),
          )
          .map(
            (href) =>
              new Promise<void>((resolve) => {
                const el = document.createElement("link");
                el.rel = "preload";
                el.as = "style";
                el.href = href;
                el.onload = el.onerror = () => resolve();
                document.head.appendChild(el);
              }),
          );
        if (styles.length)
          await Promise.race([
            Promise.all(styles),
            new Promise((r) => setTimeout(r, 1500)),
          ]);
        if (!ev.signal.aborted) ev.newDocument = doc;
      };
    });
    document.addEventListener("astro:after-swap", clear);
    document.addEventListener("astro:page-load", clear);
    document.addEventListener("cm:tab-cache-invalidate", () =>
      cache.invalidateAll(),
    );
    document.addEventListener("cm:post-invalidate", () =>
      cache.invalidateAll(),
    );

    // Idle warm, bounded: one tab at a time, gap between renders,
    // only the tabs actually in the DOM (private/banned viewers
    // see fewer), skipped on Save-Data/2G, hidden tab, or while a
    // navigation is pending. Re-scheduled per page-load; fresh
    // entries are skipped, so a session warms each tab once per
    // TTL window, not once per hop.
    const scheduleWarm = () => {
      const conn = (
        navigator as {
          connection?: { saveData?: boolean; effectiveType?: string };
        }
      ).connection;
      if (conn?.saveData || /(^|-)2g$/.test(conn?.effectiveType ?? ""))
        return;
      const generation = ++warmGeneration;
      const run = async () => {
        // Fase 6d: idle-warm at most 3 tabs per page-load (was all
        // ~7); hover/pointerdown intent warm stays unbounded.
        let warmed = 0;
        for (const a of tabLinks()) {
          if (warmed >= 3) return;
          if (generation !== warmGeneration) return;
          if (document.visibilityState !== "visible") return;
          if (pending.blocksTabClick()) return;
          const url = new URL(a.href, location.href);
          if (url.pathname === location.pathname) continue;
          if (cache.fresh(url.href)) continue;
          warmed++;
          await cache.warm(url.href);
          await new Promise((r) => setTimeout(r, WARM_GAP_MS));
        }
      };
      const ric = (
        window as {
          requestIdleCallback?: (
            cb: () => void,
            o?: { timeout: number },
          ) => void;
        }
      ).requestIdleCallback;
      if (ric) ric(() => void run(), { timeout: 2500 });
      else setTimeout(() => void run(), 600);
    };
    document.addEventListener("astro:page-load", scheduleWarm);
    scheduleWarm();
  }
}
