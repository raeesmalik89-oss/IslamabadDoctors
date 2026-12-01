import { createClient } from "@/lib/supabase/server";
import { notFound } from "next/navigation";
import Link from "next/link";
import { pkr, fmtDate, fmtTime } from "@/lib/format";

export const dynamic = "force-dynamic";

export default async function SuccessPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const supabase = await createClient();
  const { data: appt } = await supabase
    .from("appointments")
    .select("*, doctor:doctors(name, specialty, clinic, address)")
    .eq("id", Number(id))
    .single();
  if (!appt) notFound();
  const d = appt.doctor;
  const paid = appt.payment_status === "paid";

  return (
    <div className="container-x max-w-lg py-16 text-center">
      <div className="text-5xl mb-4">{paid ? "✅" : "⏳"}</div>
      <h1 className="text-2xl font-bold">
        {paid ? "Appointment confirmed!" : "Payment pending"}
      </h1>
      <p className="text-slate-500 mt-2">
        {paid
          ? "We've reserved your slot. A confirmation has been recorded."
          : "Your slot is held. Complete payment to confirm."}
      </p>

      <div className="card p-6 mt-8 text-left space-y-2">
        <h2 className="font-bold">{d?.name} · {d?.specialty}</h2>
        <p className="text-sm text-slate-600">
          {appt.type === "video" ? "🎥 Online video consultation" : `🏥 ${d?.clinic || d?.address || "In-person"}`}
        </p>
        <p className="text-sm">📅 {fmtDate(appt.slot_start)} at {fmtTime(appt.slot_start)}</p>
        <p className="text-sm">💳 {paid ? `Paid ${pkr(appt.fee)}` : `Due ${pkr(appt.fee)}`}</p>
      </div>

      <div className="flex gap-3 justify-center mt-8">
        <Link href="/appointments" className="btn btn-primary">My appointments</Link>
        <Link href="/doctors" className="btn btn-ghost">Book another</Link>
      </div>
    </div>
  );
}
