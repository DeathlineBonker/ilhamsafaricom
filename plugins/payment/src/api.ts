// Payment plugin public contract (Stage 1 foundation).
// Selling plugins (community tiers today; shop/courses later) own product,
// price, benefits, period and discount. They hand payment a snapshot;
// payment owns providers, checkout rendering data, verification, and the
// idempotent confirmation back. EmDash has no inter-plugin RPC, and these
// are native plugins in one codebase, so the contract is a typed import —
// not a monkey patch.
export interface ProductSnapshot {
  sourcePlugin: string;
  productRef: string;
  title: string;
  description?: string;
  benefits: string[];
  /** e.g. "1 year — 2 months free"; owned by the selling plugin. */
  periodLabel?: string;
  durationDays?: number | null;
  offerId?: string;
  amountIdr: number;
  compareAtIdr?: number;
  discountLabel?: string;
}

export type PaymentMethodId = "manual-bank" | "moota" | "xendit" | "mayar" | "stripe" | "singapay";

export interface PaymentMethod {
  id: PaymentMethodId;
  label: string;
  detail: string;
  automatic: boolean;
}

export interface ProviderSettings {
  bankConfigured: boolean;
  mootaConfigured: boolean;
  xenditConfigured?: boolean;
  mayarConfigured?: boolean;
  stripeConfigured?: boolean;
  singapayConfigured?: boolean;
}

export const PAYMENT_METHODS: Record<PaymentMethodId, PaymentMethod> = {
  "manual-bank": {
    id: "manual-bank",
    label: "Bank transfer (manual confirmation)",
    detail: "Transfer the exact total. The admin confirms your payment and activates your plan.",
    automatic: false,
  },
  xendit: {
    id: "xendit",
    label: "Xendit (VA, QRIS, e-wallet, card)",
    detail: "Pay on Xendit's secure page. Your plan activates automatically after payment.",
    automatic: true,
  },
  mayar: {
    id: "mayar",
    label: "Mayar (QRIS, VA, e-wallet)",
    detail: "Pay on Mayar's secure page. Your plan activates automatically after payment.",
    automatic: true,
  },
  stripe: {
    id: "stripe",
    label: "Stripe (international card)",
    detail: "Pay by card on Stripe's secure page. Your plan activates automatically after payment.",
    automatic: true,
  },
  singapay: {
    id: "singapay",
    label: "SingaPay (QRIS, VA, e-wallet, card)",
    detail: "Pay on SingaPay's secure page. Your plan activates automatically after payment.",
    automatic: true,
  },
  moota: {
    id: "moota",
    label: "Bank transfer (automatic confirmation)",
    detail: "Transfer the exact total. Your payment is detected automatically within minutes.",
    automatic: true,
  },
};

/** Only methods the admin has actually set up are offered at checkout. */
export function availableMethods(s: ProviderSettings): PaymentMethod[] {
  const out: PaymentMethod[] = [];
  if (s.xenditConfigured) out.push(PAYMENT_METHODS.xendit);
  if (s.mayarConfigured) out.push(PAYMENT_METHODS.mayar);
  if (s.stripeConfigured) out.push(PAYMENT_METHODS.stripe);
  if (s.singapayConfigured) out.push(PAYMENT_METHODS.singapay);
  if (s.bankConfigured && s.mootaConfigured) out.push(PAYMENT_METHODS.moota);
  if (s.bankConfigured) out.push(PAYMENT_METHODS["manual-bank"]);
  return out;
}

export function isPaymentMethodId(v: unknown): v is PaymentMethodId {
  return v === "manual-bank" || v === "moota" || v === "xendit" || v === "mayar" || v === "stripe" || v === "singapay";
}

export function validateSnapshot(s: ProductSnapshot): ProductSnapshot {
  if (!s.sourcePlugin.trim() || !s.productRef.trim() || !s.title.trim())
    throw new Error("Product snapshot is incomplete.");
  if (!Number.isInteger(s.amountIdr) || s.amountIdr <= 0)
    throw new Error("Product price is not set yet. Contact the admin.");
  return {
    ...s,
    benefits: (s.benefits ?? []).map((b) => b.trim()).filter(Boolean).slice(0, 20),
  };
}

export interface ConfirmedOrder {
  id: string;
  sourcePlugin: string;
  productRef: string;
  userId: string;
  amountIdr: number;
  total: number;
  method: PaymentMethodId;
}

type ConfirmationHandler = (order: ConfirmedOrder, actor: string) => Promise<void>;
const handlers = new Map<string, ConfirmationHandler>();

/** Selling plugins register once; handlers MUST be idempotent. */
export function registerConfirmationHandler(sourcePlugin: string, handler: ConfirmationHandler) {
  handlers.set(sourcePlugin, handler);
}

export async function dispatchConfirmation(order: ConfirmedOrder, actor: string): Promise<boolean> {
  const handler = handlers.get(order.sourcePlugin);
  if (!handler) return false;
  await handler(order, actor);
  return true;
}
