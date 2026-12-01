"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import type { DaySlots } from "@/lib/slots";
import { createAppointment } from "@/app/doctors/actions";
import { pkr } from "@/lib/format";

interface Props {
  doctor: { id: number; name: string; fee: number; online_fee: number | null; accepting_online: boolean };
  inPersonDays: DaySlots[];
  onlineDays: DaySlots[];
  isLoggedIn: boolean;
}

export default function BookingPanel({ doctor, inPersonDays, onlineDays, isLoggedIn }: Props) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [type, setType] = useState<"in_person" | "video">("in_person");
  const [dayIdx, setDayIdx] = useState(0);
  const [slot, setSlot] = useState<{ start: string; end: string } | null>(null);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState("");

  const days = type === "video" ? onlineDays : inPersonDays;
  const fee = type === "video" ? doctor.online_fee ?? 0 : doctor.fee;
  const day = days[dayIdx];

  function submit() {
    setError("");
    if (!slot) return setError("Please pick a time slot.");
    if (!name || !phone) return setError("Please enter your name and phone.");
    startTransition(async () => {
      const res = await createAppointment({
        doctorId: doctor.id,
        slotStart: slot.start,
        slotEnd: slot.end,
        type,
        patientName: name,
        patientPhone: phone,
        notes,
      });
      if (!res.ok) return setError(res.error);
      router.push(`/appointments/${res.appointmentId}/pay`);
    });
  }

  return (
    <div className="card p-5 space-y-4 sticky top-20">
      <h2 className="font-bold text-lg">Book an appointment</h2>

      {/* type toggle */}
      <div className="grid grid-cols-2 gap-2">
        <button
          className={`card p-2 text-sm font-semibold ${type === "in_person" ? "ring-2 ring-brand-500 text-brand-700" : "text-slate-500"}`}
          onClick={() => { setType("in_person"); setDayIdx(0); setSlot(null); }}
        >
          🏥 In-person
        </button>
        <button
          disabled={!doctor.accepting_online}
          className={`card p-2 text-sm font-semibold disabled:opacity-40 ${type === "video" ? "ring-2 ring-brand-500 text-brand-700" : "text-slate-500"}`}
          onClick={() => { setType("video"); setDayIdx(0); setSlot(null); }}
        >
          🎥 Online
        </button>
      </div>

      <div className="flex items-baseline justify-between">
        <span className="text-sm text-slate-500">Consultation fee</span>
        <span className="font-bold text-brand-600 text-lg">{fee > 0 ? pkr(fee) : "On request"}</span>
      </div>

      {days.length === 0 ? (
        <p className="text-sm text-slate-500 py-4">No open slots in the next two weeks.</p>
      ) : (
        <>
          {/* days */}
          <div className="flex gap-2 overflow-x-auto pb-1">
            {days.map((dd, i) => (
              <button
                key={dd.dateISO}
                onClick={() => { setDayIdx(i); setSlot(null); }}
                className={`shrink-0 px-3 py-2 rounded-lg text-xs font-semibold border ${
                  i === dayIdx ? "bg-brand-600 text-white border-brand-600" : "bg-white border-slate-200 text-slate-600"
                }`}
              >
                {dd.label}
                <span className="block text-[10px] font-normal opacity-80">{dd.slots.length} slots</span>
              </button>
            ))}
          </div>

          {/* slots */}
          <div className="grid grid-cols-3 gap-2 max-h-52 overflow-y-auto">
            {day?.slots.map((s) => (
              <button
                key={s.start}
                onClick={() => setSlot({ start: s.start, end: s.end })}
                className={`py-1.5 rounded-lg text-xs font-medium border ${
                  slot?.start === s.start ? "bg-brand-600 text-white border-brand-600" : "bg-white border-slate-200 hover:border-brand-400"
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>
        </>
      )}

      {isLoggedIn ? (
        <div className="space-y-2 pt-2 border-t border-slate-100">
          <input className="input" placeholder="Patient name" value={name} onChange={(e) => setName(e.target.value)} />
          <input className="input" placeholder="Phone number" value={phone} onChange={(e) => setPhone(e.target.value)} />
          <textarea className="input" rows={2} placeholder="Reason / notes (optional)" value={notes} onChange={(e) => setNotes(e.target.value)} />
          {error && <p className="text-sm text-red-600">{error}</p>}
          <button className="btn btn-primary w-full" disabled={pending || !slot} onClick={submit}>
            {pending ? "Reserving…" : slot ? `Reserve & pay ${fee > 0 ? pkr(fee) : ""}` : "Select a slot"}
          </button>
          <p className="text-[11px] text-slate-400 text-center">
            Your slot is held while you pay. Free cancellation up to 2 hours before.
          </p>
        </div>
      ) : (
        <Link href="/login?next=/doctors" className="btn btn-primary w-full">
          Log in to book
        </Link>
      )}
    </div>
  );
}
