// Shared PostCard actions (feed + search): overflow menu, pin/unpin,
// edit (one click: cm:open-post carries the edit intent), delete,
// report, like. One implementation so every card menu behaves the
// same, pinned or not.
import { COMMUNITY_PATH } from "./constants";
import { api, envelopeMessage, readEnvelope } from "./member-api";
import { attachMenu, installOverlay } from "./overlay";
import { closeDialog, openDialog } from "./dialog";
import { showToast } from "./toast";
async function postAction(body: Record<string, unknown>): Promise<Response | null> {
  // Explicit timeout (member-api also defaults one): a hung like
  // request must settle so the caller's try/finally re-enables the
  // button instead of locking it disabled until reload.
  return api("/api/community/feed", {
    method: "POST",
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
}


/** Visible feedback for card actions — never fail silently. A 401
 *  sends the visitor to sign in (returning here); other errors toast. */
export function actionFeedback(res: Response | null, fallback = "Something went wrong. Try again."): void {
  if (res?.status === 401) {
    location.href = `${COMMUNITY_PATH}/sign-in?returnTo=${encodeURIComponent(location.pathname + location.search)}`;
    return;
  }
  showToast(fallback);
}
export async function errorText(res: Response | null, fallback: string): Promise<string> {
  if (!res) return fallback;
  const doc = await res.clone().json().catch(() => null);
  return envelopeMessage(doc, fallback);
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
    dialog.className = "cm-report cm-sheet";
    dialog.setAttribute("aria-label", "Report content");
    const title = document.createElement("h3");
    title.textContent = "Report to moderators";
    title.style.cssText = "margin:0 0 6px;font-size:17px";
    const sub = document.createElement("p");
    sub.textContent = "Why are you reporting this?";
    sub.style.cssText = "margin:0 0 14px;font-size:14px;opacity:.7";
    dialog.appendChild(title); dialog.appendChild(sub);
    const done = (value: string | null) => { closeDialog(dialog); dialog.remove(); resolve(value); };
    const list = document.createElement("div");
    list.style.cssText = "display:flex;flex-direction:column;gap:8px";
    for (const [value, label] of REPORT_REASON_OPTIONS) {
      const btn = document.createElement("button");
      btn.type = "button"; btn.textContent = label;
      btn.style.cssText = "min-height:44px;text-align:left;padding:10px 14px;border-radius:10px;border:1px solid rgb(0 0 0/.15);background:transparent;font:inherit;cursor:pointer";
      btn.addEventListener("click", () => done(value));
      list.appendChild(btn);
    }
    const cancel = document.createElement("button");
    cancel.type = "button"; cancel.textContent = "Cancel";
    cancel.style.cssText = "min-height:44px;margin-top:12px;padding:10px 14px;border:0;background:transparent;font:inherit;font-weight:650;cursor:pointer";
    cancel.addEventListener("click", () => done(null));
    dialog.appendChild(list); dialog.appendChild(cancel);
    (document.querySelector(".cm") ?? document.body).appendChild(dialog);
    // One dialog wiring: Escape/backdrop = cancel (veto default
    // close so done resolves exactly once).
    openDialog(dialog, { onRequestClose: () => { done(null); return false; } });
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
    const count = btn.querySelector<HTMLElement>("[data-like-count]");
    if (count) { count.textContent = String(state.count); count.hidden = state.count === 0; }
    btn.setAttribute("aria-pressed", state.pressed ? "true" : "false");
    btn.classList.toggle("is-liked", state.pressed);
    btn.setAttribute("aria-label", `${state.pressed ? "Unlike" : "Like"} post, ${state.count} likes`);
  });
  const modalBtn = document.querySelector<HTMLButtonElement>(`#like[data-post="${postId}"]`);
  if (modalBtn) {
    const span = modalBtn.querySelector<HTMLElement>("[data-like-count]");
    if (span) { span.textContent = String(state.count); span.hidden = state.count === 0; }
    modalBtn.setAttribute("aria-pressed", state.pressed ? "true" : "false");
    modalBtn.classList.toggle("is-liked", state.pressed);
    modalBtn.setAttribute("aria-label", `${state.pressed ? "Unlike" : "Like"} post, ${state.count} likes`);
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

/** Batch C: one comment-count source — thread head + every card. */
export function syncPostCommentCount(postId: string, slug: string, total: number): void {
  document.querySelectorAll<HTMLElement>(`article.post[data-post-id="${postId}"], article.post[data-post-href$="/feed/${slug}"]`)
    .forEach((card) => {
      const el = card.querySelector<HTMLElement>("[data-card-comment-count]");
      if (el) { el.textContent = String(total); el.hidden = total === 0; }
    });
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

/** cm:open-post detail: the Edit menu item is the only sender that
 *  carries edit intent; a card-body click never does, so opening a
 *  post can never drop the reader into the editor by accident. */
export function openPostDetail(href: string, edit = false): { href: string; edit?: true } {
  return edit ? { href, edit: true } : { href };
}

const INTERACTIVE_SELECTOR =
  "a, button, input, select, textarea, label, summary, [role='menu'], .share";

/** Batch H: a card like/pin/delete must not leave the modal cache
 *  replaying the stale fragment (layout owns the cache + listener;
 *  the slug detail names which post died). */
export function invalidatePostModal(card: HTMLElement | null): void {
  const href = card?.dataset.postHref ?? "";
  const slug = href.split("/feed/")[1]?.split(/[?#]/)[0];
  if (slug) document.dispatchEvent(new CustomEvent("cm:post-invalidate",
    { detail: { slug: decodeURIComponent(slug) } }));
}

export function initPostCardActions(): void {
  // Bind once: a second init would double-toggle every like.
  const w = window as unknown as { __cmPostCardActionsBound?: boolean };
  if (w.__cmPostCardActionsBound) return;
  w.__cmPostCardActionsBound = true;
  // Delegated so cards prepended after posting behave the same.
  document.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;
    const card = target.closest<HTMLElement>(".post[data-post-href]");
    const href = card?.dataset.postHref;
    if (!card || !href) return;
    // Edit once-click: author menu item opens the modal already in
    // edit mode (layout forwards cm:edit-post to PostModal).
    const editBtn = target.closest<HTMLElement>("[data-edit-post]");
    if (editBtn) {
      document.dispatchEvent(new CustomEvent("cm:open-post", {
        detail: { ...openPostDetail(editBtn.dataset.editPost || href, true), trigger: card },
      }));
      return;
    }
    const action = postCardClickAction({
      interactive: !!target.closest(INTERACTIVE_SELECTOR),
      hasSelection: !!window.getSelection()?.toString(),
      modifier: e.metaKey || e.ctrlKey || e.shiftKey,
    });
    if (action === "open") document.dispatchEvent(new CustomEvent("cm:open-post", { detail: { ...openPostDetail(href), trigger: card } }));
    else if (action === "new-tab") window.open(href, "_blank", "noopener");
  });
  // O1: card ⋯ menus are popovers owned by overlay.ts. Attach each
  // trigger/pop pair before it can be clicked (initial cards, feed
  // prepends, ClientRouter swaps) so the trigger is the native
  // popover invoker — no click toggling, no hand placement.
  installOverlay();
  const attachedMenus = new WeakSet<HTMLElement>();
  const attachCardMenu = (btn: HTMLElement) => {
    if (attachedMenus.has(btn)) return;
    const pop = btn.parentElement?.querySelector<HTMLElement>(".post__menu-pop");
    if (!pop) return;
    attachedMenus.add(btn);
    attachMenu(btn, pop, { align: "end", closeOnInsideClick: true });
  };
  const attachCardMenusIn = (root: Document | HTMLElement) => {
    if (root instanceof HTMLElement && root.classList.contains("post__menu-btn"))
      attachCardMenu(root);
    root.querySelectorAll?.<HTMLElement>(".post__menu-btn").forEach(attachCardMenu);
  };
  attachCardMenusIn(document);
  new MutationObserver((mutations) => {
    for (const m of mutations) for (const node of m.addedNodes) {
      if (node instanceof HTMLElement) attachCardMenusIn(node);
    }
  }).observe(document.documentElement, { childList: true, subtree: true });
  // LT-17: menu/pin/delete/report delegated like like/card-click.
  // Element binding inside the bind-once guard died for every card
  // rendered after a ClientRouter swap (and for prepended cards).
  document.addEventListener("click", async (e) => {
    const target = e.target as HTMLElement;
    const pinBtn = target.closest<HTMLButtonElement>("[data-pin-post]");
    if (pinBtn) {
      const postId = pinBtn.dataset.pinPost ?? "";
      const wasPinned = pinBtn.dataset.pinned === "1";
      const pinCard = pinBtn.closest<HTMLElement>(".post[data-post-href]");
      await runOptimistic({
        apply: () => syncPostPin(postId, !wasPinned),
        rollback: () => syncPostPin(postId, wasPinned),
        request: () => postAction({ action: "pin-post", post_id: postId, pinned: !wasPinned }),
        failMessage: "Pin failed.",
      });
      invalidatePostModal(pinCard);
      return;
    }
    const deleteBtn = target.closest<HTMLElement>("[data-delete-post]");
    if (deleteBtn) {
      const { confirmDialog } = await import("./confirm-dialog");
      if (!(await confirmDialog({ title: "Delete this post?", body: "This cannot be undone.", confirmLabel: "Delete post", danger: true }))) return;
      (deleteBtn as HTMLButtonElement).disabled = true;
      const res = await postAction({ action: "delete-post", post_id: deleteBtn.dataset.deletePost });
      if (res?.ok) {
        invalidatePostModal(deleteBtn.closest<HTMLElement>(".post[data-post-href]"));
        deleteBtn.closest(".post")?.remove();
      } else { (deleteBtn as HTMLButtonElement).disabled = false; actionFeedback(res, await errorText(res, "Delete failed.")); }
      return;
    }
    const reportBtn = target.closest<HTMLButtonElement>("[data-report-post]");
    if (reportBtn) {
      reportBtn.disabled = true;
      const ok = await reportWithReason("post", reportBtn.dataset.reportPost ?? "");
      reportBtn.textContent = ok ? "Reported" : "Report";
      reportBtn.disabled = ok;
    }
  });
  // Delegated: cards prepended after posting like the same way.
  document.addEventListener("click", async (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-like-post]");
    if (btn) {
      if (btn.disabled) return;
      const postId = btn.dataset.likePost ?? "";
      const prevCount = Number(btn.querySelector("[data-like-count]")?.textContent ?? 0);
      const wasPressed = btn.getAttribute("aria-pressed") === "true";
      btn.disabled = true;
      const likeCard = btn.closest<HTMLElement>(".post[data-post-href]");
      try { await runOptimistic({
        apply: () => syncPostLike(postId, { count: prevCount + (wasPressed ? -1 : 1), pressed: !wasPressed }),
        rollback: () => syncPostLike(postId, { count: prevCount, pressed: wasPressed }),
        request: () => postAction({ action: "toggle-like", target_type: "post", target_id: postId }),
        onOk: async (res) => {
          const { data } = await readEnvelope<{ liked: boolean; like_count: number }>(res);
          if (data) syncPostLike(postId, { count: data.like_count, pressed: data.liked });
        },
        failMessage: "Like failed. Try again.",
      });
      } finally { btn.disabled = false; invalidatePostModal(likeCard); }
    }
  });
}
