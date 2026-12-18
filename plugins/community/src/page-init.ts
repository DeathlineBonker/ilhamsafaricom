// LT-17 ClientRouter pilot: one door for page-script wiring.
// Bundled scripts execute once and are NOT re-run when the router
// swaps the DOM, so element-bound listeners must re-bind on every
// astro:page-load (which also fires on the first load). Pages
// without the router (Manage, checkout, auth, marketing) have no
// view-transitions meta: init runs immediately, exactly as before.
// An init may return a cleanup (document/window listeners, timers,
// observers); it runs before the swap so nothing piles up across
// tab hops.
export function onPageLoad(init: () => void | (() => void)): void {
  let cleanup: (() => void) | undefined;
  const run = () => {
    cleanup?.();
    cleanup = init() || undefined;
  };
  if (document.querySelector('meta[name="astro-view-transitions-enabled"]')) {
    document.addEventListener("astro:page-load", run);
    document.addEventListener("astro:before-swap", () => {
      cleanup?.();
      cleanup = undefined;
    });
  } else {
    run();
  }
}
