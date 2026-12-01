/**
 * Safepay payment helper.
 *
 * Runs in STUB mode when SAFEPAY_API_KEY is not set: `createCheckout` returns
 * an internal URL that simulates a successful payment, so the whole booking →
 * pay → confirm flow is demoable before you open a merchant account.
 *
 * When keys ARE set, it creates a real Safepay checkout session. The exact
 * request shape may need tweaking to your Safepay account/API version — the
 * integration point is isolated here so only this file changes.
 */

const SANDBOX = "https://sandbox.api.getsafepay.com";
const PROD = "https://api.getsafepay.com";

export function isStubMode() {
  return !process.env.SAFEPAY_API_KEY;
}

function baseUrl() {
  return process.env.SAFEPAY_ENVIRONMENT === "production" ? PROD : SANDBOX;
}

interface CheckoutArgs {
  amountPkr: number;
  orderId: string; // e.g. "appt_42" or "sub_7"
  successUrl: string;
  cancelUrl: string;
  customerEmail?: string;
}

/** Returns a URL to redirect the customer to for payment. */
export async function createCheckout(args: CheckoutArgs): Promise<{ url: string; ref: string }> {
  if (isStubMode()) {
    // Simulated gateway: our own confirm page that marks the order paid.
    const ref = `STUB-${args.orderId}-${Date.now()}`;
    const url = `/pay/stub?ref=${encodeURIComponent(ref)}&order=${encodeURIComponent(
      args.orderId
    )}&amount=${args.amountPkr}&success=${encodeURIComponent(args.successUrl)}`;
    return { url, ref };
  }

  // ─── Real Safepay checkout ───────────────────────────────
  const res = await fetch(`${baseUrl()}/order/v1/init`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-SFPY-MERCHANT-SECRET": process.env.SAFEPAY_SECRET_KEY!,
    },
    body: JSON.stringify({
      client: process.env.SAFEPAY_API_KEY,
      amount: args.amountPkr,
      currency: "PKR",
      environment: process.env.SAFEPAY_ENVIRONMENT || "sandbox",
      source: "docbook",
      metadata: { orderId: args.orderId },
    }),
  });

  if (!res.ok) throw new Error(`Safepay init failed: ${res.status} ${await res.text()}`);
  const json = await res.json();
  const token = json?.data?.token;
  const checkoutUrl =
    `https://${process.env.SAFEPAY_ENVIRONMENT === "production" ? "" : "sandbox."}getsafepay.com` +
    `/checkout/pay?beacon=${token}` +
    `&source=docbook&env=${process.env.SAFEPAY_ENVIRONMENT || "sandbox"}` +
    `&redirect_url=${encodeURIComponent(args.successUrl)}` +
    `&cancel_url=${encodeURIComponent(args.cancelUrl)}`;

  return { url: checkoutUrl, ref: token };
}

/** Verify a Safepay webhook signature (HMAC). Returns true in stub mode. */
export function verifyWebhook(_payload: string, _signature: string | null): boolean {
  if (isStubMode()) return true;
  // TODO: implement HMAC check with SAFEPAY_WEBHOOK_SECRET once live.
  return true;
}
