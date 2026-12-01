import { createClient } from "@/lib/supabase/server";
import { getSessionProfile } from "@/lib/auth";
import { redirect } from "next/navigation";
import Link from "next/link";
import { setAppointmentStatus } from "../actions";
import { pkr, fmtDate, fmtTime } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function DoctorAppointments() {
  const { userId, profile } = await getSessionProfile();
  if (!userId || profile?.role !== "doctor") redirect("/");

  const supabase = await createClient();
  const { data: doctor } = await supabase
    .from("doctors").select("id").eq("profile_id", userId).maybeSingle();
  if (!doctor) redirect("/dashboard");

  const { data: appts } = await supabase
    .from("appointments")
    .select("*")
    .eq("doctor_id", doctor.id)
    .order("slot_start", { ascending: false });

  const list = appts ?? [];

  return (
    <div className="container-x max-w-4xl py-10">
      <div className="flex items-center justify-between mb-6">
        <h1 className="text-2xl font-bold">Appointment queue</h1>
        <Link href="/dashboard" className="text-brand-600 text-sm">← Dashboard</Link>
      </div>

      {list.length === 0 ? (
        <div className="card p-10 text-center text-slate-500">No appointments yet.</div>
      ) : (
        <div className="space-y-3">
          {list.map((a) => (
            <div key={a.id} className="card p-4 flex flex-col sm:flex-row justify-between gap-3">
              <div className="text-sm">
                <b>{a.patient_name}</b> · {a.patient_phone}
                <div className="text-slate-500">
                  {a.type === "video" ? "🎥 Online" : "🏥 In-person"} · {fmtDate(a.slot_start)} at {fmtTime(a.slot_start)}
                </div>
                {a.notes && <div className="text-slate-400 italic mt-1">“{a.notes}”</div>}
                <div className="mt-1">
                  <span className={`badge ${a.payment_status === "paid" ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-700"}`}>
                    {a.payment_status} · {pkr(a.fee)}
                  </span>{" "}
                  <span className="badge bg-slate-100 text-slate-600">{a.status.replace("_", " ")}</span>
                </div>
              </div>
              <div className="flex gap-2 items-center">
                {["confirmed", "pending_payment"].includes(a.status) && (
                  <>
                    <StatusBtn id={a.id} status="completed" label="Mark completed" primary />
                    <StatusBtn id={a.id} status="no_show" label="No-show" />
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function StatusBtn({ id, status, label, primary }: { id: number; status: string; label: string; primary?: boolean }) {
  return (
    <form action={setAppointmentStatus}>
      <input type="hidden" name="appointmentId" value={id} />
      <input type="hidden" name="status" value={status} />
      <button className={`text-xs ${primary ? "btn btn-primary !py-1" : "text-slate-500 hover:underline"}`}>{label}</button>
    </form>
  );
}
