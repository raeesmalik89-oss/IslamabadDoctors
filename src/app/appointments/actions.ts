"use server";

import { createClient } from "@/lib/supabase/server";
import { createCheckout } from "@/lib/safepay";
import { confirmOrder } from "@/lib/payments";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";

const siteUrl = () => process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000";

export async function startAppointmentCheckout(formData: FormData) {
  const appointmentId = Number(formData.get("appointmentId"));
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const { data: appt } = await supabase
    .from("appointments")
    .select("id, fee, payment_status, patient_id")
    .eq("id", appointmentId)
    .single();
  if (!appt || appt.patient_id !== user.id) redirect("/appointments");
  if (appt.payment_status === "paid") redirect(`/appointments/${appointmentId}/success`);

  if (appt.fee <= 0) {
    // Nothing to charge — confirm immediately.
    await confirmOrder(`appt_${appointmentId}`, "FREE");
    redirect(`/appointments/${appointmentId}/success`);
  }

  const { url } = await createCheckout({
    amountPkr: appt.fee,
    orderId: `appt_${appointmentId}`,
    successUrl: `${siteUrl()}/appointments/${appointmentId}/success`,
    cancelUrl: `${siteUrl()}/appointments/${appointmentId}/pay`,
    customerEmail: user.email ?? undefined,
  });
  redirect(url);
}

export async function cancelAppointment(formData: FormData) {
  const appointmentId = Number(formData.get("appointmentId"));
  const supabase = await createClient();
  await supabase
    .from("appointments")
    .update({ status: "cancelled" })
    .eq("id", appointmentId);
  revalidatePath("/appointments");
  redirect("/appointments");
}
