// One door for URL synchronisation without navigation.
//
// ClientRouter owns the history entry state ({index, scrollX,
// scrollY}); a surface that only wants the address bar to reflect
// load-more / filter / hash state must never replace that state
// with null — a null entry is invisible to the router, so Back to
// it changes the URL without restoring the page or its scroll.
// replaceUrl preserves the router state (minus any post-layer
// marker, which belongs to the layer entry alone) and changes
// only the URL. syncHistoryScroll refreshes the current entry's
// saved scroll to the live window position, so a later Back to
// this entry restores where the member actually was, not a stale
// scrollend snapshot.
type HistoryState = Record<string, unknown>;

function routerState(): HistoryState | null {
  const state = history.state as unknown;
  return state && typeof state === "object" ? { ...(state as HistoryState) } : null;
}

export function replaceUrl(url: string | URL): void {
  const state = routerState();
  if (state) {
    delete state.cmPost;
    delete state.cmPostLayer;
    delete state.seq;
  }
  history.replaceState(state, "", url);
}

export function syncHistoryScroll(): void {
  const state = routerState();
  if (!state) return;
  state.scrollX = window.scrollX;
  state.scrollY = window.scrollY;
  history.replaceState(state, "", location.href);
}
