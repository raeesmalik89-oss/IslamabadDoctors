import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";
import Link from "next/link";
import { cancelAppointment } from "./actions";
import { pkr, fmtDate, fmtTime } from "@/lib/format";

export const dynamic = "force-dynamic";

const STATUS_STYLE: Record<string, string> = {
  confirmed: "bg-emerald-100 text-emerald-700",
  pending_payment: "bg-amber-100 text-amber-700",
  completed: "bg-slate-200 text-slate-700",
  cancelled: "bg-red-100 text-red-600",
  no_show: "bg-red-100 text-red-600",
};

export default async function AppointmentsPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login?next=/appointments");

  const { data: appts } = await supabase
    .from("appointments")
    .select("*, doctor:doctors(name, specialty, slug, photo, clinic)")
    .eq("patient_id", user.id)
    .order("slot_start", { ascending: false });

  const list = appts ?? [];
  const now = new Date();

  return (
    <div className="container-x max-w-3xl py-10">
      <h1 className="text-3xl font-bold mb-6">My Appointments</h1>

      {list.length === 0 ? (
        <div className="card p-12 text-center text-slate-500">
          You have no appointments yet.
          <div className="mt-4">
            <Link href="/doctors" className="btn btn-primary">Find a doctor</Link>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {list.map((a) => {
            const upcoming = new Date(a.slot_start) > now;
            return (
              <div key={a.id} className="card p-5 flex flex-col sm:flex-row gap-4 justify-between">
                <div className="flex gap-3">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={a.doctor?.photo} alt="" className="w-12 h-12 rounded-full bg-slate-100" />
                  <div>
                    <Link href={`/doctors/${a.doctor?.slug}`} className="font-bold hover:text-brand-600">
                      {a.doctor?.name}
                    </Link>
                    <div className="text-sm text-brand-600">{a.doctor?.specialty}</div>
                    <div className="text-sm text-slate-500 mt-1">
                      {a.type === "video" ? "🎥 Online" : `🏥 ${a.doctor?.clinic || "In-person"}`} ·{" "}
                      {fmtDate(a.slot_start)} at {fmtTime(a.slot_start)}
                    </div>
                  </div>
                </div>
                <div className="flex flex-col items-end gap-2">
                  <span className={`badge ${STATUS_STYLE[a.status] || "bg-slate-100"}`}>
                    {a.status.replace("_", " ")}
                  </span>
                  <span className="text-sm font-semibold">{pkr(a.fee)}</span>
                  {a.status === "pending_payment" && (
                    <Link href={`/appointments/${a.id}/pay`} className="btn btn-primary text-xs !py-1">
                      Complete payment
                    </Link>
                  )}
                  {upcoming && a.status === "confirmed" && (
                    <form action={cancelAppointment}>
                      <input type="hidden" name="appointmentId" value={a.id} />
                      <button className="text-xs text-red-500 hover:underline">Cancel</button>
                    </form>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
