import { NextResponse } from "next/server";
import { verifyWebhook } from "@/lib/safepay";
import { confirmOrder } from "@/lib/payments";

/**
 * Safepay payment webhook. Configure this URL in your Safepay dashboard:
 *   {NEXT_PUBLIC_SITE_URL}/api/payments/safepay/webhook
 *
 * On a successful-payment event it marks the matching order (appointment or
 * subscription) as paid. Adjust the payload field names to your Safepay API.
 */
export async function POST(request: Request) {
  const raw = await request.text();
  const signature = request.headers.get("x-sfpy-signature");

  if (!verifyWebhook(raw, signature)) {
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }

  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "Bad JSON" }, { status: 400 });
  }

  // Safepay sends the event + the tracker/metadata you set at init.
  const data = (body.data ?? body) as Record<string, unknown>;
  const state = String((data.state as string) ?? (body.type as string) ?? "");
  const orderId = String(
    (data.metadata as Record<string, unknown>)?.orderId ?? data.order_id ?? ""
  );
  const ref = String(data.tracker ?? data.token ?? body.tracker ?? "");

  const success = /paid|complete|succeed|TRACKER_ENDED/i.test(state);
  if (success && orderId) {
    const res = await confirmOrder(orderId, ref || orderId);
    if (!res.ok) return NextResponse.json(res, { status: 404 });
  }

  return NextResponse.json({ received: true });
}
