"use server";

import { createClient } from "@/lib/supabase/server";
import { createCheckout } from "@/lib/safepay";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";

const siteUrl = () => process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000";

async function requireDoctorUser() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login?next=/dashboard");
  return { supabase, user };
}

/** Create the doctor's own listing (claim) if they don't have one yet. */
export async function createListing(formData: FormData) {
  const { supabase, user } = await requireDoctorUser();
  const name = String(formData.get("name") || "").trim();
  const specialty = String(formData.get("specialty") || "").trim();
  const slug =
    name.toLowerCase().replace(/^dr\.?\s*/, "").replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "") +
    "-" +
    Math.random().toString(36).slice(2, 6);

  const { error } = await supabase.from("doctors").insert({
    profile_id: user.id,
    slug,
    name,
    specialty,
    qualification: String(formData.get("qualification") || ""),
    experience: Number(formData.get("experience") || 0),
    fee: Number(formData.get("fee") || 0),
    online_fee: formData.get("online_fee") ? Number(formData.get("online_fee")) : null,
    accepting_online: !!formData.get("online_fee"),
    area: String(formData.get("area") || ""),
    clinic: String(formData.get("clinic") || ""),
    address: String(formData.get("address") || ""),
    phone: String(formData.get("phone") || ""),
    gender: String(formData.get("gender") || ""),
    bio: String(formData.get("bio") || ""),
    verified: false,
    source: "Self-listed",
  });
  if (error) redirect(`/dashboard?error=${encodeURIComponent(error.message)}`);
  revalidatePath("/dashboard");
  redirect("/dashboard");
}

export async function updateListing(formData: FormData) {
  const { supabase, user } = await requireDoctorUser();
  const id = Number(formData.get("doctorId"));
  await supabase
    .from("doctors")
    .update({
      qualification: String(formData.get("qualification") || ""),
      experience: Number(formData.get("experience") || 0),
      fee: Number(formData.get("fee") || 0),
      online_fee: formData.get("online_fee") ? Number(formData.get("online_fee")) : null,
      accepting_online: !!formData.get("online_fee"),
      area: String(formData.get("area") || ""),
      clinic: String(formData.get("clinic") || ""),
      address: String(formData.get("address") || ""),
      phone: String(formData.get("phone") || ""),
      bio: String(formData.get("bio") || ""),
    })
    .eq("id", id)
    .eq("profile_id", user.id);
  revalidatePath("/dashboard");
  redirect("/dashboard");
}

export async function addAvailability(formData: FormData) {
  const { supabase } = await requireDoctorUser();
  await supabase.from("doctor_availability").insert({
    doctor_id: Number(formData.get("doctorId")),
    weekday: Number(formData.get("weekday")),
    start_time: String(formData.get("start_time")),
    end_time: String(formData.get("end_time")),
    slot_minutes: Number(formData.get("slot_minutes") || 20),
    type: String(formData.get("type") || "in_person"),
  });
  revalidatePath("/dashboard/availability");
}

export async function removeAvailability(formData: FormData) {
  const { supabase } = await requireDoctorUser();
  await supabase.from("doctor_availability").delete().eq("id", Number(formData.get("availabilityId")));
  revalidatePath("/dashboard/availability");
}

export async function setAppointmentStatus(formData: FormData) {
  const { supabase } = await requireDoctorUser();
  const status = String(formData.get("status"));
  await supabase
    .from("appointments")
    .update({ status })
    .eq("id", Number(formData.get("appointmentId")));
  revalidatePath("/dashboard/appointments");
}

/** Start checkout for the Featured subscription. */
export async function subscribeFeatured(formData: FormData) {
  const { user } = await requireDoctorUser();
  const doctorId = Number(formData.get("doctorId"));
  const price = Number(process.env.FEATURED_PLAN_PRICE_PKR ?? 2000);
  const { url } = await createCheckout({
    amountPkr: price,
    orderId: `sub_${doctorId}`,
    successUrl: `${siteUrl()}/dashboard?featured=1`,
    cancelUrl: `${siteUrl()}/dashboard`,
    customerEmail: user.email ?? undefined,
  });
  redirect(url);
}
