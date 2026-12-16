// Shared PostCard actions (feed + search): overflow menu, pin/unpin,
// edit link is plain navigation, delete, report, like. One implementation
// so every card menu behaves the same, pinned or not.
import { COMMUNITY_PATH } from "./constants";
import { api } from "./member-api";
import { clearMenuPosition, placeMenu } from "./menu-position";
import { pushEscape } from "./escape-stack";
async function postAction(body: Record<string, unknown>): Promise<Response | null> {
  return api("/api/community/feed", {
    method: "POST",
        body: JSON.stringify(body),
  }).catch(() => null);
}


/** Visible feedback for card actions — never fail silently. A 401
 *  sends the visitor to sign in (returning here); other errors toast. */
export function actionFeedback(res: Response | null, fallback = "Something went wrong. Try again."): void {
  if (res?.status === 401) {
    location.href = `${COMMUNITY_PATH}/sign-in?returnTo=${encodeURIComponent(location.pathname + location.search)}`;
    return;
  }
  const toast = document.createElement("div");
  toast.setAttribute("role", "status");
  toast.textContent = fallback;
  toast.style.cssText = "position:fixed;inset:auto;left:50%;bottom:24px;margin:0;transform:translateX(-50%);z-index:60;background:#1c1a18;color:#fff;padding:12px 18px;border:0;border-radius:999px;font-size:14px;font-weight:600;box-shadow:0 10px 30px rgb(0 0 0/.25);max-width:calc(100vw - 32px);text-align:center";
  // A body toast can never paint above a native <dialog> top layer.
  // Popover puts the toast in the top layer too (above the dialog,
  // survives the dialog closing); fallback mounts inside the open
  // dialog so it is at least visible while the modal is up.
  const pop = toast as HTMLElement & { showPopover?: () => void };
  if (typeof pop.showPopover === "function") {
    toast.setAttribute("popover", "manual");
    document.body.appendChild(toast);
    try { pop.showPopover(); } catch { /* already showing */ }
  } else {
    const open = document.querySelectorAll("dialog[open]");
    (open[open.length - 1] ?? document.body).appendChild(toast);
  }
  window.setTimeout(() => toast.remove(), 3600);
}
export async function errorText(res: Response | null, fallback: string): Promise<string> {
  const data = res ? await res.clone().json().catch(() => null) as { error?: string } | null : null;
  return data?.error || fallback;
}

export const REPORT_REASON_OPTIONS: [string, string][] = [
  ["spam", "Spam or scam"],
  ["harassment", "Harassment or bullying"],
  ["hate", "Hate speech"],
  ["sexual", "Sexual content"],
  ["violence", "Violence or threats"],
  ["misinformation", "Misinformation"],
  ["other", "Other"],
];

/** Reason picker dialog; resolves the chosen reason or null. */
export function pickReportReason(): Promise<string | null> {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.setAttribute("aria-label", "Report content");
    dialog.style.cssText = "height:fit-content;max-height:calc(100dvh - 32px);overflow-y:auto;box-sizing:border-box;border:1px solid rgb(0 0 0/.15);border-radius:16px;padding:20px;max-width:min(400px,calc(100vw - 32px));width:100%";
    const title = document.createElement("h3");
    title.textContent = "Report to moderators";
    title.style.cssText = "margin:0 0 6px;font-size:17px";
    const sub = document.createElement("p");
    sub.textContent = "Why are you reporting this?";
    sub.style.cssText = "margin:0 0 14px;font-size:14px;opacity:.7";
    dialog.appendChild(title); dialog.appendChild(sub);
    const list = document.createElement("div");
    list.style.cssText = "display:flex;flex-direction:column;gap:8px";
    for (const [value, label] of REPORT_REASON_OPTIONS) {
      const btn = document.createElement("button");
      btn.type = "button"; btn.textContent = label;
      btn.style.cssText = "min-height:44px;text-align:left;padding:10px 14px;border-radius:10px;border:1px solid rgb(0 0 0/.15);background:transparent;font:inherit;cursor:pointer";
      btn.addEventListener("click", () => { dialog.close(); dialog.remove(); resolve(value); });
      list.appendChild(btn);
    }
    const cancel = document.createElement("button");
    cancel.type = "button"; cancel.textContent = "Cancel";
    cancel.style.cssText = "min-height:44px;margin-top:12px;padding:10px 14px;border:0;background:transparent;font:inherit;font-weight:650;cursor:pointer";
    cancel.addEventListener("click", () => { dialog.close(); dialog.remove(); resolve(null); });
    dialog.appendChild(list); dialog.appendChild(cancel);
    dialog.addEventListener("cancel", () => { dialog.remove(); resolve(null); });
    (document.querySelector(".cm") ?? document.body).appendChild(dialog);
    dialog.showModal();
  });
}

export async function reportWithReason(
  targetType: "post" | "comment", targetId: string,
): Promise<boolean> {
  const reason = await pickReportReason();
  if (!reason) return false;
  const res = await postAction({ action: "report-content", target_type: targetType, target_id: targetId, reason });
  if (!res?.ok) actionFeedback(res, await errorText(res, "Report failed. Try again."));
  else actionFeedback(res, "Reported — moderators will review.");
  return !!res?.ok;
}

/** D5: one optimistic helper. `apply` flips the UI in the click frame,
 *  `request` runs, failure rolls back + toasts, success may reconcile
 *  with the server payload. Card and modal share this so like/pin
 *  behave identically on both surfaces. */
export async function runOptimistic(opts: {
  apply: () => void;
  rollback: () => void;
  request: () => Promise<Response | null>;
  onOk?: (res: Response) => void | Promise<void>;
  failMessage: string;
}): Promise<boolean> {
  opts.apply();
  const res = await opts.request();
  if (!res?.ok) {
    opts.rollback();
    actionFeedback(res, await errorText(res, opts.failMessage));
    return false;
  }
  await opts.onOk?.(res);
  return true;
}

/** D5: keep every rendering of a post's like state in sync — feed/
 *  search card button(s) and the post-modal button — without reload. */
export function syncPostLike(postId: string, state: { count: number; pressed: boolean }): void {
  document.querySelectorAll<HTMLButtonElement>(`[data-like-post="${postId}"]`).forEach((btn) => {
    const count = btn.querySelector("[data-like-count]");
    if (count) count.textContent = String(state.count);
    btn.setAttribute("aria-pressed", state.pressed ? "true" : "false");
    btn.setAttribute("aria-label", `${state.pressed ? "Unlike" : "Like"} post, ${state.count} likes`);
  });
  const modalBtn = document.querySelector<HTMLButtonElement>(`#like[data-post="${postId}"]`);
  if (modalBtn) {
    const span = modalBtn.querySelector("span");
    if (span) span.textContent = String(state.count);
    modalBtn.setAttribute("aria-pressed", state.pressed ? "true" : "false");
  }
}

/** D5: same for pin state (card menu item + modal menu item). */
export function syncPostPin(postId: string, pinned: boolean): void {
  document.querySelectorAll<HTMLButtonElement>(`[data-pin-post="${postId}"]`).forEach((btn) => {
    btn.dataset.pinned = pinned ? "1" : "0";
    btn.textContent = pinned ? "Unpin post" : "Pin post";
  });
  const modalBtn = document.querySelector<HTMLButtonElement>(`#pin-post[data-post="${postId}"]`);
  if (modalBtn) {
    modalBtn.dataset.pinned = pinned ? "1" : "0";
    modalBtn.textContent = pinned ? "Unpin post" : "Pin post";
  }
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
    if (action === "open") document.dispatchEvent(new CustomEvent("cm:open-post", { detail: { href, trigger: card } }));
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
  // D3: Escape via the one stack; decline when no card menu is open so
  // a dialog above/below keeps its native cancel.
  pushEscape(() => {
    if (!document.querySelector(".post__menu-pop:not([hidden])")) return false;
    closeAll();
  });
  // A fixed menu must not detach from its trigger on scroll/resize.
  document.addEventListener("scroll", (e) => {
    if (!(e.target as HTMLElement)?.closest?.(".post__menu-pop")) closeAll();
  }, true);
  window.addEventListener("resize", () => closeAll());
  document.querySelectorAll("[data-pin-post]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const el = btn as HTMLButtonElement;
      const postId = el.dataset.pinPost ?? "";
      const wasPinned = el.dataset.pinned === "1";
      await runOptimistic({
        apply: () => syncPostPin(postId, !wasPinned),
        rollback: () => syncPostPin(postId, wasPinned),
        request: () => postAction({ action: "pin-post", post_id: postId, pinned: !wasPinned }),
        failMessage: "Pin failed.",
      });
    });
  });
  document.querySelectorAll("[data-delete-post]").forEach((el) => {
    el.addEventListener("click", async () => {
      const btn = el as HTMLButtonElement;
      const { confirmDialog } = await import("./confirm-dialog");
      if (!(await confirmDialog({ title: "Delete this post?", body: "This cannot be undone.", confirmLabel: "Delete post", danger: true }))) return;
      btn.disabled = true;
      const res = await postAction({ action: "delete-post", post_id: btn.dataset.deletePost });
      if (res?.ok) btn.closest(".post")?.remove(); else { btn.disabled = false; actionFeedback(res, await errorText(res, "Delete failed.")); }
    });
  });
  document.querySelectorAll("[data-report-post]").forEach((el) => {
    el.addEventListener("click", async () => {
      const btn = el as HTMLButtonElement;
      btn.disabled = true;
      const ok = await reportWithReason("post", btn.dataset.reportPost ?? "");
      btn.textContent = ok ? "Reported" : "Report";
      btn.disabled = ok;
    });
  });
  document.querySelectorAll("[data-like-post]").forEach((el) => {
    el.addEventListener("click", async () => {
      const btn = el as HTMLButtonElement;
      if (btn.disabled) return;
      const postId = btn.dataset.likePost ?? "";
      const prevCount = Number(btn.querySelector("[data-like-count]")?.textContent ?? 0);
      const wasPressed = btn.getAttribute("aria-pressed") === "true";
      btn.disabled = true;
      await runOptimistic({
        apply: () => syncPostLike(postId, { count: prevCount + (wasPressed ? -1 : 1), pressed: !wasPressed }),
        rollback: () => syncPostLike(postId, { count: prevCount, pressed: wasPressed }),
        request: () => postAction({ action: "toggle-like", target_type: "post", target_id: postId }),
        onOk: async (res) => {
          const data = (await res.json()) as { liked: boolean; like_count: number };
          syncPostLike(postId, { count: data.like_count, pressed: data.liked });
        },
        failMessage: "Like failed. Try again.",
      });
      btn.disabled = false;
    });
  });
}
