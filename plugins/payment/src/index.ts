// Payment plugin entry: EmDash descriptor + the one public seller API.
//
// Selling plugins import ONLY from here (or ./public, which this file
// re-exports): createOrder, registerSeller, payPath, getSellerOrder,
// listSellerOrders, handlePaymentRequest, and the public types. Deep
// imports of ./orders, ./api or ./providers by a seller are a boundary
// violation — payment owns orders, methods, proof, order emails,
// webhooks, expiry and audit; the seller declares a product snapshot
// and receives onPaid/onRefund callbacks (see ../README.md).
import { PLUGIN_ID, PLUGIN_VERSION } from "./constants";
export { PLUGIN_ID, PLUGIN_VERSION } from "./constants";
export * from "./public";

export const paymentDescriptor = {
  id: PLUGIN_ID,
  version: PLUGIN_VERSION,
  format: "native" as const,
  entrypoint: new URL("./plugin.ts", import.meta.url).pathname,
};
