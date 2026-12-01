import { createClient } from "@/lib/supabase/server";
import { getSessionProfile } from "@/lib/auth";
import { redirect } from "next/navigation";
import Link from "next/link";
import { addAvailability, removeAvailability } from "../actions";
import { WEEKDAYS } from "@/lib/format";
import type { Availability } from "@/lib/types";

export const dynamic = "force-dynamic";

export default async function AvailabilityPage() {
  const { userId, profile } = await getSessionProfile();
  if (!userId || profile?.role !== "doctor") redirect("/");

  const supabase = await createClient();
  const { data: doctor } = await supabase
    .from("doctors").select("id, accepting_online").eq("profile_id", userId).maybeSingle();
  if (!doctor) redirect("/dashboard");

  const { data: avail } = await supabase
    .from("doctor_availability")
    .select("*")
    .eq("doctor_id", doctor.id)
    .order("weekday")
    .order("start_time");

  const rows = (avail ?? []) as Availability[];

  return (
    <div className="container-x max-w-3xl py-10">
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-bold">Weekly availability</h1>
        <Link href="/dashboard" className="text-brand-600 text-sm">← Dashboard</Link>
      </div>
      <p className="text-slate-500 text-sm mb-6">
        Patients book into the slots generated from these working hours.
      </p>

      {/* Add window */}
      <form action={addAvailability} className="card p-5 grid sm:grid-cols-6 gap-3 items-end mb-6">
        <input type="hidden" name="doctorId" value={doctor.id} />
        <label className="sm:col-span-2 text-sm">Day
          <select name="weekday" className="input mt-1">
            {WEEKDAYS.map((w, i) => <option key={i} value={i}>{w}</option>)}
          </select>
        </label>
        <label className="text-sm">From<input name="start_time" type="time" defaultValue="10:00" className="input mt-1" /></label>
        <label className="text-sm">To<input name="end_time" type="time" defaultValue="14:00" className="input mt-1" /></label>
        <label className="text-sm">Slot min<input name="slot_minutes" type="number" defaultValue={20} className="input mt-1" /></label>
        <label className="text-sm">Type
          <select name="type" className="input mt-1">
            <option value="in_person">In-person</option>
            <option value="video">Online</option>
          </select>
        </label>
        <div className="sm:col-span-6">
          <button className="btn btn-primary">Add hours</button>
        </div>
      </form>

      {/* Existing */}
      <div className="space-y-2">
        {rows.length === 0 ? (
          <div className="card p-8 text-center text-slate-500 text-sm">No availability set yet.</div>
        ) : (
          rows.map((r) => (
            <div key={r.id} className="card p-4 flex justify-between items-center text-sm">
              <div>
                <b>{WEEKDAYS[r.weekday]}</b> · {r.start_time.slice(0, 5)}–{r.end_time.slice(0, 5)} ·{" "}
                {r.slot_minutes} min · {r.type === "video" ? "🎥 Online" : "🏥 In-person"}
              </div>
              <form action={removeAvailability}>
                <input type="hidden" name="availabilityId" value={r.id} />
                <button className="text-red-500 text-xs hover:underline">Remove</button>
              </form>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
