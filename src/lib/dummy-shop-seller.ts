// Staging acceptance seller (AC-18): the dummy shop's handler set,
// registered by every site door that can dispatch its orders — the
// shop page (create), the Manage payment desk (mark-paid/reject/
// refund) and /api/payment (Moota webhook / check). Registration is
// in-memory per isolate, so registering only on the shop page left
// desk/webhook isolates with no handler and mark-paid blocked
// explicitly. Idempotent: registerSeller overwrites the same id.
// The shop itself stays staging-only (dummy-shop.astro 404s in
// production); registering a no-op handler creates no orders.
import { registerSeller } from "../../plugins/payment/src/public";

export function registerDummyShopSeller(): void {
  registerSeller("dummy-shop", {
    onPaid: async () => {},
    onRefund: async () => {},
    onProofRejected: async () => {},
  });
}
