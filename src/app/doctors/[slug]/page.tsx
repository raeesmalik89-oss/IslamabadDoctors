import { createClient } from "@/lib/supabase/server";
import { notFound } from "next/navigation";
import { buildSlots } from "@/lib/slots";
import { getSessionProfile } from "@/lib/auth";
import BookingPanel from "@/components/BookingPanel";
import { pkr } from "@/lib/format";
import type { Doctor, Availability } from "@/lib/types";

export const dynamic = "force-dynamic";

export default async function DoctorProfile({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const supabase = await createClient();

  const { data: doctor } = await supabase.from("doctors").select("*").eq("slug", slug).single();
  if (!doctor) notFound();
  const d = doctor as Doctor;

  const [{ data: avail }, { data: booked }, { data: reviews }, { userId }] = await Promise.all([
    supabase.from("doctor_availability").select("*").eq("doctor_id", d.id).eq("active", true),
    supabase
      .from("appointments")
      .select("slot_start")
      .eq("doctor_id", d.id)
      .in("status", ["pending_payment", "confirmed"])
      .gte("slot_start", new Date().toISOString()),
    supabase
      .from("reviews")
      .select("rating, comment, created_at")
      .eq("doctor_id", d.id)
      .order("created_at", { ascending: false })
      .limit(8),
    getSessionProfile(),
  ]);

  const availability = (avail ?? []) as Availability[];
  const bookedISO = (booked ?? []).map((b: { slot_start: string }) => b.slot_start);

  const inPersonDays = buildSlots(availability, bookedISO, { days: 14, type: "in_person" });
  const onlineDays = d.accepting_online
    ? buildSlots(availability, bookedISO, { days: 14, type: "video" })
    : [];

  return (
    <div className="container-x py-8 grid lg:grid-cols-[1fr_380px] gap-8 items-start">
      {/* Left: profile */}
      <div className="space-y-6">
        <div className="card p-6 flex flex-col sm:flex-row gap-5">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={d.photo || `https://ui-avatars.com/api/?name=${encodeURIComponent(d.name)}&background=0284c7&color=fff&size=160`}
            alt={d.name}
            className="w-28 h-28 rounded-2xl object-cover bg-slate-100"
          />
          <div className="flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold">{d.name}</h1>
              {d.verified && <span className="badge bg-brand-50 text-brand-700">✓ PMC Verified</span>}
              {d.is_featured && <span className="badge bg-amber-100 text-amber-700">★ Featured</span>}
            </div>
            <p className="text-brand-600 font-semibold">{d.specialty}</p>
            <p className="text-sm text-slate-500">{d.qualification}</p>
            <div className="flex flex-wrap gap-4 mt-3 text-sm text-slate-600">
              <span>⭐ {d.rating || "—"} ({d.reviews_count} reviews)</span>
              {d.experience > 0 && <span>🎓 {d.experience} yrs experience</span>}
              <span>📍 {d.area}</span>
            </div>
          </div>
        </div>

        <div className="card p-6 space-y-3">
          <h2 className="font-bold text-lg">About</h2>
          <p className="text-slate-600 text-sm leading-relaxed">
            {d.bio ||
              `${d.name} is a ${d.specialty.toLowerCase()} practising at ${d.clinic || "Islamabad"}${
                d.experience ? ` with ${d.experience} years of experience` : ""
              }. Book an appointment below to consult.`}
          </p>
          <div className="grid sm:grid-cols-2 gap-3 text-sm pt-2">
            <Info label="Clinic" value={d.clinic || "—"} />
            <Info label="Address" value={d.address || d.area} />
            <Info label="In-person fee" value={d.fee > 0 ? pkr(d.fee) : "On request"} />
            <Info label="Online fee" value={d.online_fee ? pkr(d.online_fee) : "Not offered"} />
            <Info label="Languages" value={(d.languages || []).join(", ") || "English, Urdu"} />
            <Info label="Gender" value={d.gender || "—"} />
          </div>
        </div>

        <div className="card p-6 space-y-4">
          <h2 className="font-bold text-lg">Patient reviews</h2>
          {(reviews ?? []).length === 0 ? (
            <p className="text-slate-500 text-sm">No reviews yet — be the first after your visit.</p>
          ) : (
            (reviews as { rating: number; comment: string; created_at: string }[]).map((r, i) => (
              <div key={i} className="border-b border-slate-100 pb-3 last:border-0">
                <div className="text-amber-500">{"★".repeat(r.rating)}{"☆".repeat(5 - r.rating)}</div>
                {r.comment && <p className="text-sm text-slate-600 mt-1">{r.comment}</p>}
              </div>
            ))
          )}
        </div>
      </div>

      {/* Right: booking */}
      <BookingPanel
        doctor={{ id: d.id, name: d.name, fee: d.fee, online_fee: d.online_fee, accepting_online: d.accepting_online }}
        inPersonDays={inPersonDays}
        onlineDays={onlineDays}
        isLoggedIn={!!userId}
      />
    </div>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xs text-slate-400">{label}</div>
      <div className="font-medium">{value}</div>
    </div>
  );
}
