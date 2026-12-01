"use server";

import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";

export async function login(_prev: unknown, formData: FormData) {
  const email = String(formData.get("email") || "");
  const password = String(formData.get("password") || "");
  const next = String(formData.get("next") || "/");

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) return { error: error.message };

  revalidatePath("/", "layout");
  redirect(next || "/");
}

export async function signup(_prev: unknown, formData: FormData) {
  const email = String(formData.get("email") || "");
  const password = String(formData.get("password") || "");
  const full_name = String(formData.get("full_name") || "");
  const phone = String(formData.get("phone") || "");
  const role = String(formData.get("role") || "patient");

  if (role !== "patient" && role !== "doctor")
    return { error: "Invalid account type." };

  const supabase = await createClient();
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: { data: { full_name, phone, role } },
  });
  if (error) return { error: error.message };

  // If email confirmation is OFF, a session exists immediately.
  if (data.session) {
    revalidatePath("/", "layout");
    redirect(role === "doctor" ? "/dashboard" : "/");
  }
  return {
    ok: "Account created. Check your email to confirm, then log in.",
  };
}
