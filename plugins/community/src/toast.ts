// One toast implementation for member surfaces and Manage (stage 7):
// same skin, same 3.6s life, same top-layer behavior everywhere.
// Kontrak F §3.4: showToast is the door for TRANSIENT feedback
// (member via actionFeedback, Manage via notify). Feedback that
// stays inline on purpose (classified, not leftovers): form
// validation/notes tied to a field, Manage error banners, tier
// status inside the profile dialog, sign-out failure note, button
// state labels (Reported), and payment-plugin admin msg/err (other
// plugin's boundary — no cross-plugin import).
// A body toast can never paint above a native <dialog> top layer, so
// the toast joins the top layer as a manual popover (survives the
// dialog closing); without popover support it mounts inside the
// topmost open dialog so it is at least visible while the modal is up.
export const TOAST_MS = 3600;

export function showToast(message: string): void {
  const toast = document.createElement("div");
  toast.setAttribute("role", "status");
  toast.textContent = message;
  toast.style.cssText =
    "position:fixed;inset:auto;left:50%;bottom:calc(24px + env(safe-area-inset-bottom,0px));margin:0;transform:translateX(-50%);z-index:60;background:#1c1a18;color:#fff;padding:12px 18px;border:0;border-radius:999px;font-size:14px;font-weight:600;box-shadow:0 10px 30px rgb(0 0 0/.25);max-width:calc(100vw - 32px);text-align:center;pointer-events:none";
  const pop = toast as HTMLElement & { showPopover?: () => void };
  if (typeof pop.showPopover === "function") {
    toast.setAttribute("popover", "manual");
    document.body.appendChild(toast);
    try { pop.showPopover(); } catch { /* already showing */ }
  } else {
    const open = document.querySelectorAll("dialog[open]");
    (open[open.length - 1] ?? document.body).appendChild(toast);
  }
  window.setTimeout(() => toast.remove(), TOAST_MS);
}
