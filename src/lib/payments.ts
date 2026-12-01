import { createAdminClient } from "@/lib/supabase/server";

/**
 * Marks an order as paid. Called by the Safepay webhook (live) or the stub
 * gateway (dev). Uses the service-role client so it works outside a user session.
 *
 * orderId format: "appt_<id>" (appointment) or "sub_<doctorId>" (featured plan).
 */
export async function confirmOrder(orderId: string, ref: string) {
  const admin = createAdminClient();

  if (orderId.startsWith("appt_")) {
    const id = Number(orderId.slice(5));
    const { data: appt } = await admin
      .from("appointments")
      .select("id, patient_id, fee")
      .eq("id", id)
      .single();
    if (!appt) return { ok: false, error: "Appointment not found" };

    await admin
      .from("appointments")
      .update({ status: "confirmed", payment_status: "paid", payment_ref: ref })
      .eq("id", id);

    await admin.from("payments").insert({
      user_id: appt.patient_id,
      appointment_id: id,
      kind: "appointment",
      amount_pkr: appt.fee,
      provider: "safepay",
      provider_ref: ref,
      status: "paid",
    });
    return { ok: true };
  }

  if (orderId.startsWith("sub_")) {
    const doctorId = Number(orderId.slice(4));
    const price = Number(process.env.FEATURED_PLAN_PRICE_PKR ?? 2000);
    const periodEnd = new Date();
    periodEnd.setMonth(periodEnd.getMonth() + 1);

    const { data: sub } = await admin
      .from("subscriptions")
      .insert({
        doctor_id: doctorId,
        plan: "featured",
        status: "active",
        price_pkr: price,
        current_period_end: periodEnd.toISOString(),
        payment_ref: ref,
      })
      .select("id")
      .single();

    await admin
      .from("doctors")
      .update({ is_featured: true, featured_until: periodEnd.toISOString() })
      .eq("id", doctorId);

    await admin.from("payments").insert({
      subscription_id: sub?.id,
      kind: "subscription",
      amount_pkr: price,
      provider: "safepay",
      provider_ref: ref,
      status: "paid",
    });
    return { ok: true };
  }

  return { ok: false, error: "Unknown order type" };
}
