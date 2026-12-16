// Shared PostCard actions (feed + search): overflow menu, pin/unpin,
// edit link is plain navigation, delete, report, like. One implementation
// so every card menu behaves the same, pinned or not.
import { COMMUNITY_PATH } from "./constants";
import { clearMenuPosition, placeMenu } from "./menu-position";
async function postAction(body: Record<string, unknown>): Promise<Response | null> {
  return fetch("/api/community/feed", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-EmDash-Request": "1" },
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
      const wasPinned = el.dataset.pinned === "1";
      el.dataset.pinned = wasPinned ? "0" : "1";
      el.textContent = wasPinned ? "Pin post" : "Unpin post";
      const res = await postAction({ action: "pin-post", post_id: el.dataset.pinPost, pinned: !wasPinned });
      if (!res?.ok) { el.dataset.pinned = wasPinned ? "1" : "0"; el.textContent = wasPinned ? "Unpin post" : "Pin post"; actionFeedback(res, await errorText(res, "Pin failed.")); }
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
      // Optimistic: count/pressed flip in the click frame, rollback on fail.
      const countEl = btn.querySelector("[data-like-count]");
      const prevCount = Number(countEl?.textContent ?? 0);
      const wasPressed = btn.getAttribute("aria-pressed") === "true";
      if (countEl) countEl.textContent = String(prevCount + (wasPressed ? -1 : 1));
      btn.setAttribute("aria-pressed", wasPressed ? "false" : "true");
      btn.disabled = true;
      const res = await postAction({ action: "toggle-like", target_type: "post", target_id: btn.dataset.likePost });
      if (!res?.ok && countEl) { countEl.textContent = String(prevCount); btn.setAttribute("aria-pressed", wasPressed ? "true" : "false"); }
      if (!res?.ok) actionFeedback(res, await errorText(res, "Like failed. Try again."));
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
