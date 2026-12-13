// Shared PostCard actions (feed + search): overflow menu, pin/unpin,
// edit link is plain navigation, delete, report, like. One implementation
// so every card menu behaves the same, pinned or not.
async function postAction(body: Record<string, unknown>): Promise<Response | null> {
  return fetch("/api/community/feed", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-EmDash-Request": "1" },
    body: JSON.stringify(body),
  }).catch(() => null);
}

export function initPostCardActions(): void {
  document.querySelectorAll(".post__menu-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const pop = btn.parentElement?.querySelector(".post__menu-pop") as HTMLElement | null;
      document.querySelectorAll(".post__menu-pop").forEach((p) => { if (p !== pop) (p as HTMLElement).hidden = true; });
      if (pop) pop.hidden = !pop.hidden;
    });
  });
  document.addEventListener("click", () =>
    document.querySelectorAll(".post__menu-pop").forEach((p) => ((p as HTMLElement).hidden = true)));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") document.querySelectorAll(".post__menu-pop").forEach((p) => ((p as HTMLElement).hidden = true));
  });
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
