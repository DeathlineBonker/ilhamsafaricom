// Shared PostCard actions (feed + search): overflow menu, pin/unpin,
// edit link is plain navigation, delete, report, like. One implementation
// so every card menu behaves the same, pinned or not.
import { clearMenuPosition, placeMenu } from "./menu-position";
async function postAction(body: Record<string, unknown>): Promise<Response | null> {
  return fetch("/api/community/feed", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-EmDash-Request": "1" },
    body: JSON.stringify(body),
  }).catch(() => null);
}

export type PostCardClick = "ignore" | "open" | "new-tab";

/**
 * Whole-card click decision (Skool pattern): clicking anywhere on the
 * card opens the post, except nested interactive elements (links,
 * like/share/author/category/menu buttons) which keep their own
 * action, and except a text selection the reader is making.
 */
export function postCardClickAction(input: {
  interactive: boolean;
  hasSelection: boolean;
  modifier: boolean;
}): PostCardClick {
  if (input.interactive || input.hasSelection) return "ignore";
  return input.modifier ? "new-tab" : "open";
}

const INTERACTIVE_SELECTOR =
  "a, button, input, select, textarea, label, summary, [role='menu'], .share";

export function initPostCardActions(): void {
  // Delegated so cards prepended after posting behave the same.
  document.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    const card = target.closest<HTMLElement>(".post[data-post-href]");
    const href = card?.dataset.postHref;
    if (!card || !href) return;
    const action = postCardClickAction({
      interactive: !!target.closest(INTERACTIVE_SELECTOR),
      hasSelection: !!window.getSelection()?.toString(),
      modifier: e.metaKey || e.ctrlKey || e.shiftKey,
    });
    if (action === "open") location.href = href;
    else if (action === "new-tab") window.open(href, "_blank", "noopener");
  });
  const closeAll = (except?: HTMLElement | null) =>
    document.querySelectorAll(".post__menu-pop").forEach((p) => {
      if (p !== except) { (p as HTMLElement).hidden = true; clearMenuPosition(p as HTMLElement); }
    });
  document.querySelectorAll(".post__menu-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const pop = btn.parentElement?.querySelector(".post__menu-pop") as HTMLElement | null;
      closeAll(pop);
      if (!pop) return;
      pop.hidden = !pop.hidden;
      // Fixed + clamped: escapes the shell's overflow-x clip and can
      // never slide past either viewport edge, pinned offset or not.
      if (!pop.hidden) placeMenu(btn as HTMLElement, pop, "end");
      else clearMenuPosition(pop);
    });
  });
  document.addEventListener("click", () => closeAll());
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeAll();
  });
  // A fixed menu must not detach from its trigger on scroll/resize.
  document.addEventListener("scroll", (e) => {
    if (!(e.target as HTMLElement)?.closest?.(".post__menu-pop")) closeAll();
  }, true);
  window.addEventListener("resize", () => closeAll());
  document.querySelectorAll("[data-pin-post]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const el = btn as HTMLButtonElement;
      el.disabled = true;
      const res = await postAction({ action: "pin-post", post_id: el.dataset.pinPost, pinned: el.dataset.pinned !== "1" });
      if (res?.ok) location.reload(); else el.disabled = false;
    });
  });
  document.querySelectorAll("[data-delete-post]").forEach((el) => {
    el.addEventListener("click", async () => {
      const btn = el as HTMLButtonElement;
      if (!confirm("Delete this post? This cannot be undone.")) return;
      btn.disabled = true;
      const res = await postAction({ action: "delete-post", post_id: btn.dataset.deletePost });
      if (res?.ok) btn.closest(".post")?.remove(); else btn.disabled = false;
    });
  });
  document.querySelectorAll("[data-report-post]").forEach((el) => {
    el.addEventListener("click", async () => {
      const btn = el as HTMLButtonElement;
      if (!confirm("Report this post to moderators?")) return;
      btn.disabled = true;
      const res = await postAction({ action: "report-content", target_type: "post", target_id: btn.dataset.reportPost, reason: "" });
      btn.textContent = res?.ok ? "Reported" : "Report";
      btn.disabled = !!res?.ok;
    });
  });
  document.querySelectorAll("[data-like-post]").forEach((el) => {
    el.addEventListener("click", async () => {
      const btn = el as HTMLButtonElement;
      if (btn.disabled) return;
      btn.disabled = true;
      const res = await postAction({ action: "toggle-like", target_type: "post", target_id: btn.dataset.likePost });
      if (res?.ok) {
        const data = (await res.json()) as { liked: boolean; like_count: number };
        const count = btn.querySelector("[data-like-count]");
        if (count) count.textContent = String(data.like_count);
        btn.setAttribute("aria-pressed", data.liked ? "true" : "false");
        btn.setAttribute("aria-label", `${data.liked ? "Unlike" : "Like"} post, ${data.like_count} likes`);
      }
      btn.disabled = false;
    });
  });
}
