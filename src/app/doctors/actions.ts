"use server";

import { createClient } from "@/lib/supabase/server";

interface BookInput {
  doctorId: number;
  slotStart: string;
  slotEnd: string;
  type: "in_person" | "video";
  patientName: string;
  patientPhone: string;
  notes?: string;
}

export async function createAppointment(input: BookInput): Promise<
  { ok: true; appointmentId: number } | { ok: false; error: string }
> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, error: "Please log in to book." };

  // Fetch the fee server-side — never trust a price sent from the browser.
  const { data: doctor } = await supabase
    .from("doctors")
    .select("fee, online_fee, accepting_online")
    .eq("id", input.doctorId)
    .single();
  if (!doctor) return { ok: false, error: "Doctor not found." };

  if (input.type === "video" && !doctor.accepting_online)
    return { ok: false, error: "This doctor is not offering online consultations." };

  const fee = input.type === "video" ? doctor.online_fee ?? 0 : doctor.fee ?? 0;
  const pct = Number(process.env.PLATFORM_COMMISSION_PERCENT ?? 10);
  const commission = Math.round((fee * pct) / 100);

  // Guard: slot must be in the future.
  if (new Date(input.slotStart) <= new Date())
    return { ok: false, error: "That slot has already passed." };

  const { data, error } = await supabase
    .from("appointments")
    .insert({
      doctor_id: input.doctorId,
      patient_id: user.id,
      slot_start: input.slotStart,
      slot_end: input.slotEnd,
      type: input.type,
      status: "pending_payment",
      fee,
      commission,
      payment_status: "unpaid",
      patient_name: input.patientName,
      patient_phone: input.patientPhone,
      notes: input.notes ?? "",
    })
    .select("id")
    .single();

  if (error) {
    // 23505 = unique_violation → slot already taken (double-book prevented).
    if (error.code === "23505")
      return { ok: false, error: "Sorry, that slot was just booked. Pick another." };
    return { ok: false, error: error.message };
  }

  return { ok: true, appointmentId: data.id as number };
}
