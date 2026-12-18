// Build-time descriptor, registered in astro.config.mjs `plugins: []`.
// Worker/seller code must never import this file — the seller door is
// ./public.ts (createOrder, registerSeller, payPath, getSellerOrder,
// listSellerOrders, handlePaymentRequest, public types); shared values
// live in constants.ts. Guard: tests/descriptor-fence.test.ts.
import { PLUGIN_ID, PLUGIN_VERSION } from "./constants";

export { PLUGIN_ID, PLUGIN_VERSION } from "./constants";
export const paymentDescriptor = {
  id: PLUGIN_ID,
  version: PLUGIN_VERSION,
  format: "native" as const,
  entrypoint: new URL("./plugin.ts", import.meta.url).pathname,
};
