// One realtime search controller for every surface (Henry,
// 2026-12-24): community header, website overlay, and both full
// search pages. Scope follows the surface (data-search-scope);
// the mechanism — threshold, debounce, skeleton, stale-request
// cancellation, client cache, keyboard — exists exactly once.
//
// Timing is locked by the contract: minimum 2 meaningful
// characters ("AI" searches, "a !" does not), 200ms typing
// debounce, skeleton only when a request is still out after
// 150ms (fast answers never blink), previous results stay visible
// dimmed while waiting, AbortController + sequence number kill
// stale answers, and an LRU of the last 30 queries per scope makes
// backspace instant. Without JS the GET form underneath is
// untouched: Enter always reaches the full results page.
import { pushEscape } from "../../plugins/community/src/escape-stack";
import { replaceUrl } from "../../plugins/community/src/url-state";
import { apiFetch, readEnvelope } from "./api";

export const SEARCH_MIN_MEANINGFUL = 2;
export const SEARCH_DEBOUNCE_MS = 200;
export const SEARCH_SKELETON_MS = 150;
export const SEARCH_CACHE_MAX = 30;

export interface SearchPreviewItem {
  title: string;
  excerpt: string;
  href: string;
  meta: string;
}
export interface SearchPreviewGroup {
  kind: string;
  label: string;
  total: number;
  items: SearchPreviewItem[];
}
export interface SearchPreviewData {
  groups: SearchPreviewGroup[];
  total: number;
}

/** Letters/numbers only: spaces and punctuation never count
 *  toward the 2-character realtime threshold. */
export function meaningfulSearchLength(query: string): number {
  return [...query].filter((c) => /[\p{L}\p{N}]/u.test(c)).length;
}

export function normalizeSearchQuery(query: string): string {
  return query.trim().toLowerCase().replace(/\s+/g, " ").slice(0, 100);
}

/** Small LRU: backspace to a previous query renders instantly,
 *  with zero requests. Exported for behaviour tests. */
export class SearchQueryCache<V> {
  private map = new Map<string, V>();
  constructor(private max = SEARCH_CACHE_MAX) {}
  get(key: string): V | undefined {
    const value = this.map.get(key);
    if (value === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }
  set(key: string, value: V): void {
    this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.max) {
      const oldest = this.map.keys().next().value;
      if (oldest === undefined) break;
      this.map.delete(oldest);
    }
  }
  get size(): number { return this.map.size; }
}

// One cache per scope+viewer+locale: community results are
// viewer-gated, so an account change under ClientRouter must
// never replay the previous viewer's rows.
const previewCaches = new Map<string, SearchQueryCache<SearchPreviewData>>();
const inlineCaches = new Map<string, SearchQueryCache<string>>();
function cacheFor<V>(store: Map<string, SearchQueryCache<V>>, key: string) {
  let cache = store.get(key);
  if (!cache) { cache = new SearchQueryCache<V>(); store.set(key, cache); }
  return cache;
}

const STYLE_ID = "search-box-css";
function installSearchBoxStyles(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
.search-box{position:relative}
.search-box__panel{position:absolute;z-index:80;top:calc(100% + 8px);left:50%;transform:translateX(-50%);width:min(560px,calc(100vw - 28px));max-height:min(70dvh,560px);overflow:auto;box-sizing:border-box;padding:8px;border:1px solid var(--color-border,color-mix(in srgb,currentColor 16%,transparent));border-radius:16px;background:var(--color-surface);color:var(--color-text,inherit);box-shadow:0 18px 44px rgb(0 0 0/.18);text-align:left}
.search-box__panel[hidden]{display:none}
.search-box__panel--flow{position:static;transform:none;width:auto;max-height:none;box-shadow:none;flex:1 1 100%;order:3;margin-top:2px}
.search-box__panel[aria-busy="true"]{opacity:.65}
.search-box__group-label{margin:8px 10px 4px;font-size:12px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:var(--color-muted)}
.search-box__item{display:flex;flex-direction:column;gap:2px;min-height:44px;box-sizing:border-box;padding:8px 10px;border-radius:10px;color:inherit;text-decoration:none}
.search-box__item:hover,.search-box__item[aria-selected="true"]{background:var(--color-sunken,color-mix(in srgb,currentColor 7%,transparent))}
.search-box__item-title{font-weight:650;overflow-wrap:anywhere}
.search-box__item-excerpt{font-size:13.5px;color:var(--color-muted);overflow-wrap:anywhere;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.search-box__item-meta{font-size:12px;color:var(--color-muted)}
.search-box__empty{margin:0;padding:14px 10px;color:var(--color-muted);font-size:14px}
.search-box__skeleton{display:flex;flex-direction:column;gap:10px;padding:12px 10px}
.search-box__skeleton-bar{display:block;height:16px;border-radius:6px;background:color-mix(in srgb,currentColor 10%,transparent);animation:search-box-pulse 1.2s ease-in-out infinite}
.search-box__skeleton-bar--short{width:55%}
.search-box__status{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.search-box__inline-busy{opacity:.65;transition:opacity .15s ease}
.search-box__inline-skeleton{margin:0 0 16px;padding:8px 0}
@media (prefers-reduced-motion:reduce){.search-box__skeleton-bar{animation:none}.search-box__inline-busy{transition:none}}
@keyframes search-box-pulse{0%,100%{opacity:.55}50%{opacity:1}}
`;
  document.head.appendChild(style);
}

let boxSeq = 0;

export interface SearchBoxHandle { destroy: () => void }

/** Wire one search form. Panel mode (header/overlay) previews
 *  from /api/search; inline mode (full search pages, marked with
 *  data-search-results-target) swaps the server-rendered results
 *  fragment in place and syncs the URL. Returns a cleanup. */
export function initSearchBox(form: HTMLFormElement): SearchBoxHandle {
  const input = form.querySelector<HTMLInputElement>('input[name="q"]');
  if (!input || form.dataset.searchBoxBound === "1")
    return { destroy: () => {} };
  form.dataset.searchBoxBound = "1";
  installSearchBoxStyles();
  form.classList.add("search-box");

  const scope = form.dataset.searchScope === "community" ? "community" : "site";
  const locale = form.dataset.searchLocale === "id" ? "id" : "en";
  const viewer = form.dataset.searchViewer ?? "anon";
  const targetSelector = form.dataset.searchResultsTarget ?? "";
  const inline = !!targetSelector;
  const flow = form.dataset.searchPanel === "flow";
  const cacheKeyBase = `${scope}:${locale}:${viewer}`;
  const id = `search-box-${++boxSeq}`;
  const labels = locale === "id"
    ? { searching: "Mencari…", none: (q: string) => `Tidak ada hasil untuk “${q}”.`,
        results: (n: number) => `${n} hasil`,
        error: "Pencarian gagal. Tekan Enter untuk halaman hasil." }
    : { searching: "Searching…", none: (q: string) => `No results for “${q}”.`,
        results: (n: number) => `${n} result${n === 1 ? "" : "s"}`,
        error: "Search failed. Press Enter for the full results page." };

  const status = document.createElement("span");
  status.className = "search-box__status";
  status.setAttribute("aria-live", "polite");
  form.appendChild(status);

  let panel: HTMLElement | null = null;
  if (!inline) {
    panel = document.createElement("div");
    panel.className = "search-box__panel"
      + (flow ? " search-box__panel--flow" : "");
    panel.id = `${id}-panel`;
    panel.setAttribute("role", "listbox");
    panel.setAttribute("aria-label", input.getAttribute("aria-label") ?? "Search");
    panel.hidden = true;
    form.appendChild(panel);
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-expanded", "false");
    input.setAttribute("aria-controls", panel.id);
  }

  let seq = 0;
  let abort: AbortController | null = null;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let skeletonTimer: ReturnType<typeof setTimeout> | null = null;
  let releaseEscape: (() => void) | null = null;
  let renderedQuery = normalizeSearchQuery(input.value);
  let hasRendered = inline
    ? meaningfulSearchLength(input.value) >= SEARCH_MIN_MEANINGFUL
    : false;
  let activeIndex = -1;
  let destroyed = false;

  const items = () => panel
    ? [...panel.querySelectorAll<HTMLAnchorElement>(".search-box__item")] : [];

  const closePanel = () => {
    if (!panel || panel.hidden) return;
    panel.hidden = true;
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
    activeIndex = -1;
    releaseEscape?.();
    releaseEscape = null;
  };
  const openPanel = () => {
    if (!panel) return;
    panel.hidden = false;
    input.setAttribute("aria-expanded", "true");
    if (!releaseEscape) {
      // Escape closes only this panel, through the one stack —
      // never the menu/dialog underneath it in the same press.
      releaseEscape = pushEscape(() => {
        if (!panel || panel.hidden) return false;
        closePanel();
        return true;
      }, panel);
    }
  };

  const skeletonNode = (inlineMode: boolean) => {
    const wrap = document.createElement("div");
    wrap.className = "search-box__skeleton"
      + (inlineMode ? " search-box__inline-skeleton" : "");
    wrap.setAttribute("aria-hidden", "true");
    for (const cls of ["", "--short", ""]) {
      const bar = document.createElement("span");
      bar.className = "search-box__skeleton-bar"
        + (cls ? ` search-box__skeleton-bar${cls}` : "");
      wrap.appendChild(bar);
    }
    return wrap;
  };

  const renderPreview = (data: SearchPreviewData, q: string) => {
    if (!panel) return;
    renderedQuery = normalizeSearchQuery(q);
    hasRendered = true;
    activeIndex = -1;
    input.removeAttribute("aria-activedescendant");
    panel.removeAttribute("aria-busy");
    const nodes: Node[] = [];
    let itemIndex = 0;
    for (const group of data.groups) {
      if (!group.items.length) continue;
      const section = document.createElement("div");
      section.setAttribute("role", "group");
      section.setAttribute("aria-label", group.label);
      const heading = document.createElement("p");
      heading.className = "search-box__group-label";
      heading.textContent = group.total > group.items.length
        ? `${group.label} · ${group.total}` : group.label;
      section.appendChild(heading);
      for (const item of group.items) {
        const a = document.createElement("a");
        a.className = "search-box__item";
        a.href = item.href;
        a.id = `${id}-item-${itemIndex++}`;
        a.setAttribute("role", "option");
        a.setAttribute("aria-selected", "false");
        const title = document.createElement("span");
        title.className = "search-box__item-title";
        title.textContent = item.title;
        a.appendChild(title);
        if (item.excerpt) {
          const excerpt = document.createElement("span");
          excerpt.className = "search-box__item-excerpt";
          excerpt.textContent = item.excerpt;
          a.appendChild(excerpt);
        }
        if (item.meta) {
          const meta = document.createElement("span");
          meta.className = "search-box__item-meta";
          meta.textContent = item.meta;
          a.appendChild(meta);
        }
        section.appendChild(a);
      }
      nodes.push(section);
    }
    if (!nodes.length) {
      const empty = document.createElement("p");
      empty.className = "search-box__empty";
      empty.textContent = labels.none(q);
      nodes.push(empty);
    }
    panel.replaceChildren(...nodes);
    status.textContent = labels.results(data.total);
    openPanel();
  };

  const renderError = () => {
    status.textContent = labels.error;
    if (!panel) return;
    panel.removeAttribute("aria-busy");
    const empty = document.createElement("p");
    empty.className = "search-box__empty";
    empty.textContent = labels.error;
    panel.replaceChildren(empty);
    openPanel();
  };

  const inlineUrl = (q: string) => {
    const action = form.getAttribute("action") || location.pathname;
    const url = new URL(action, location.origin);
    url.searchParams.set("q", q);
    // Preserve declared page state (community search tab); cursor
    // and page belong to the previous query and die with it.
    for (const name of (form.dataset.searchPreserveParams ?? "")
      .split(",").map((s) => s.trim()).filter(Boolean)) {
      const value = new URLSearchParams(location.search).get(name);
      if (value) url.searchParams.set(name, value);
    }
    return url;
  };

  const applyInline = (html: string, url: URL, q: string) => {
    const target = document.querySelector<HTMLElement>(targetSelector);
    if (!target) return false;
    const doc = new DOMParser().parseFromString(html, "text/html");
    const incoming = doc.querySelector<HTMLElement>(targetSelector);
    if (!incoming) return false;
    const fresh = document.importNode(incoming, true);
    target.replaceWith(fresh);
    renderedQuery = normalizeSearchQuery(q);
    hasRendered = true;
    replaceUrl(url.pathname + url.search);
    document.dispatchEvent(new CustomEvent("search:results-updated",
      { detail: { query: q, scope } }));
    return true;
  };

  const run = async (rawQuery: string) => {
    const q = rawQuery.trim().slice(0, 100);
    const normalized = normalizeSearchQuery(q);
    if (normalized === renderedQuery && hasRendered) {
      if (!inline) openPanel();
      return;
    }
    const mySeq = ++seq;
    abort?.abort();
    abort = new AbortController();
    const signal = abort.signal;

    if (inline) {
      const url = inlineUrl(q);
      const cache = cacheFor(inlineCaches, cacheKeyBase);
      const cachedHtml = cache.get(url.pathname + url.search);
      if (cachedHtml !== undefined) {
        applyInline(cachedHtml, url, q);
        return;
      }
      const target = document.querySelector<HTMLElement>(targetSelector);
      target?.setAttribute("aria-busy", "true");
      target?.classList.add("search-box__inline-busy");
      status.textContent = labels.searching;
      const skeletonRef: { el: HTMLElement | null } = { el: null };
      skeletonTimer = setTimeout(() => {
        if (destroyed || mySeq !== seq || !target?.isConnected) return;
        skeletonRef.el = skeletonNode(true);
        target.parentNode?.insertBefore(skeletonRef.el, target);
      }, SEARCH_SKELETON_MS);
      try {
        const res = await apiFetch(url.pathname + url.search,
          { headers: { accept: "text/html" }, signal });
        if (!res.ok) throw new Error(String(res.status));
        const html = await res.text();
        if (destroyed || mySeq !== seq) return;
        cache.set(url.pathname + url.search, html);
        if (!applyInline(html, url, q)) throw new Error("no fragment");
        status.textContent = "";
      } catch (err) {
        if (destroyed || mySeq !== seq
          || (err instanceof DOMException && err.name === "AbortError")) return;
        // Honest failure: old results stay, Enter still works.
        status.textContent = labels.error;
      } finally {
        if (skeletonTimer) clearTimeout(skeletonTimer);
        skeletonRef.el?.remove();
        if (mySeq === seq) {
          const now = document.querySelector<HTMLElement>(targetSelector);
          now?.removeAttribute("aria-busy");
          now?.classList.remove("search-box__inline-busy");
        }
      }
      return;
    }

    const cache = cacheFor(previewCaches, cacheKeyBase);
    const cached = cache.get(normalized);
    if (cached) { renderPreview(cached, q); return; }
    if (hasRendered && panel) panel.setAttribute("aria-busy", "true");
    status.textContent = labels.searching;
    skeletonTimer = setTimeout(() => {
      if (destroyed || mySeq !== seq || !panel || hasRendered) return;
      panel.replaceChildren(skeletonNode(false));
      openPanel();
    }, SEARCH_SKELETON_MS);
    try {
      const params = new URLSearchParams({ scope, q, locale });
      const res = await apiFetch(`/api/search?${params}`,
        { headers: { accept: "application/json" }, signal });
      const result = await readEnvelope<SearchPreviewData>(res, labels.error);
      if (destroyed || mySeq !== seq) return;
      if (!result.ok || !result.data) throw new Error(result.error ?? labels.error);
      cache.set(normalized, result.data);
      renderPreview(result.data, q);
    } catch (err) {
      if (destroyed || mySeq !== seq
        || (err instanceof DOMException && err.name === "AbortError")) return;
      renderError();
    } finally {
      if (skeletonTimer) clearTimeout(skeletonTimer);
    }
  };

  const schedule = () => {
    const q = input.value;
    if (debounceTimer) clearTimeout(debounceTimer);
    if (meaningfulSearchLength(q) < SEARCH_MIN_MEANINGFUL) {
      // One meaningful character: panel quiet, zero requests, any
      // in-flight answer for a longer query is stale now.
      seq++;
      abort?.abort();
      if (skeletonTimer) clearTimeout(skeletonTimer);
      panel?.removeAttribute("aria-busy");
      closePanel();
      status.textContent = "";
      return;
    }
    debounceTimer = setTimeout(() => { void run(q); }, SEARCH_DEBOUNCE_MS);
  };

  const setActive = (index: number) => {
    const list = items();
    if (!list.length) return;
    activeIndex = ((index % list.length) + list.length) % list.length;
    list.forEach((a, i) =>
      a.setAttribute("aria-selected", i === activeIndex ? "true" : "false"));
    const active = list[activeIndex];
    input.setAttribute("aria-activedescendant", active.id);
    active.scrollIntoView({ block: "nearest" });
  };

  const onInput = () => schedule();
  const onFocus = () => {
    if (inline) return;
    const q = input.value;
    if (meaningfulSearchLength(q) < SEARCH_MIN_MEANINGFUL) return;
    if (normalizeSearchQuery(q) === renderedQuery && hasRendered) openPanel();
    else schedule();
  };
  const onKeydown = (e: KeyboardEvent) => {
    if (inline || !panel || panel.hidden) return;
    if (e.key === "ArrowDown") { e.preventDefault(); setActive(activeIndex + 1); }
    else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive(activeIndex < 0 ? items().length - 1 : activeIndex - 1);
    } else if (e.key === "Enter" && activeIndex >= 0) {
      const active = items()[activeIndex];
      if (active) { e.preventDefault(); closePanel(); active.click(); }
    }
    // Escape is owned by the escape stack registration above.
  };
  const onSubmit = (e: SubmitEvent) => {
    // A chosen result wins; otherwise the GET form submits exactly
    // as before (full results page, any query length).
    if (!inline && activeIndex >= 0) {
      const active = items()[activeIndex];
      if (active) { e.preventDefault(); closePanel(); active.click(); return; }
    }
    closePanel();
  };
  const onPointerDown = (e: PointerEvent) => {
    if (panel && !panel.hidden && e.target instanceof Node
      && !form.contains(e.target)) closePanel();
  };

  input.addEventListener("input", onInput);
  input.addEventListener("focus", onFocus);
  input.addEventListener("keydown", onKeydown);
  form.addEventListener("submit", onSubmit);
  document.addEventListener("pointerdown", onPointerDown);

  return {
    destroy: () => {
      destroyed = true;
      seq++;
      abort?.abort();
      if (debounceTimer) clearTimeout(debounceTimer);
      if (skeletonTimer) clearTimeout(skeletonTimer);
      releaseEscape?.();
      input.removeEventListener("input", onInput);
      input.removeEventListener("focus", onFocus);
      input.removeEventListener("keydown", onKeydown);
      form.removeEventListener("submit", onSubmit);
      document.removeEventListener("pointerdown", onPointerDown);
      panel?.remove();
      status.remove();
      delete form.dataset.searchBoxBound;
    },
  };
}

/** Wire every declared search form under a root. */
export function initSearchBoxes(root: ParentNode = document): SearchBoxHandle {
  const handles = [...root.querySelectorAll<HTMLFormElement>(
    "form[data-search-scope]")].map((form) => initSearchBox(form));
  return { destroy: () => handles.forEach((h) => h.destroy()) };
}
