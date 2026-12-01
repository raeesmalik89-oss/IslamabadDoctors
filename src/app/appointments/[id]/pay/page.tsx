import { createClient } from "@/lib/supabase/server";
import { notFound, redirect } from "next/navigation";
import { startAppointmentCheckout } from "@/app/appointments/actions";
import { isStubMode } from "@/lib/safepay";
import { pkr, fmtDate, fmtTime } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function PayPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(`/login?next=/appointments/${id}/pay`);

  const { data: appt } = await supabase
    .from("appointments")
    .select("*, doctor:doctors(name, specialty, clinic, photo)")
    .eq("id", Number(id))
    .single();
  if (!appt) notFound();
  if (appt.payment_status === "paid") redirect(`/appointments/${id}/success`);

  const d = appt.doctor;

  return (
    <div className="container-x max-w-lg py-12">
      <h1 className="text-2xl font-bold mb-6">Confirm & pay</h1>

      <div className="card p-6 space-y-4">
        <div className="flex items-center gap-3 pb-4 border-b border-slate-100">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={d?.photo} alt={d?.name} className="w-14 h-14 rounded-full bg-slate-100" />
          <div>
            <div className="font-bold">{d?.name}</div>
            <div className="text-sm text-brand-600">{d?.specialty}</div>
          </div>
        </div>

        <Row label="Type" value={appt.type === "video" ? "🎥 Online video" : "🏥 In-person"} />
        <Row label="Date" value={fmtDate(appt.slot_start)} />
        <Row label="Time" value={`${fmtTime(appt.slot_start)} – ${fmtTime(appt.slot_end)}`} />
        {appt.type === "in_person" && d?.clinic && <Row label="Clinic" value={d.clinic} />}
        <Row label="Patient" value={`${appt.patient_name} · ${appt.patient_phone}`} />

        <div className="flex justify-between text-lg font-bold pt-4 border-t border-slate-100">
          <span>Total</span>
          <span className="text-brand-600">{pkr(appt.fee)}</span>
        </div>

        <form action={startAppointmentCheckout}>
          <input type="hidden" name="appointmentId" value={id} />
          <button className="btn btn-primary w-full">
            {appt.fee > 0 ? `Pay ${pkr(appt.fee)} with Safepay` : "Confirm booking (free)"}
          </button>
        </form>

        {isStubMode() && appt.fee > 0 && (
          <p className="text-[11px] text-amber-600 text-center">
            ⚠️ Payment is in STUB mode — no real charge. Add Safepay keys in <code>.env</code> to go live.
          </p>
        )}
        <p className="text-[11px] text-slate-400 text-center">
          Secured by Safepay · cards, Easypaisa & JazzCash.
        </p>
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between text-sm">
      <span className="text-slate-500">{label}</span>
      <span className="font-medium text-right">{value}</span>
    </div>
  );
}
