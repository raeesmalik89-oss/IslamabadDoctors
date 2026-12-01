import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import DoctorCard from "@/components/DoctorCard";
import SearchHero from "@/components/SearchHero";
import type { Doctor } from "@/lib/types";

const SPECIALTY_ICONS: Record<string, string> = {
  Cardiologist: "❤️",
  Gynecologist: "🤰",
  Dermatologist: "🧴",
  "Child Specialist": "🧒",
  Pediatrician: "🧒",
  Neurologist: "🧠",
  Dentist: "🦷",
  Psychiatrist: "🧘",
  "Orthopedic Surgeon": "🦴",
  "ENT Specialist": "👂",
  Urologist: "🩺",
  Gastroenterologist: "🩻",
};

export const dynamic = "force-dynamic";

export default async function Home() {
  const supabase = await createClient();

  const { data: featured } = await supabase
    .from("doctors")
    .select("*")
    .order("is_featured", { ascending: false })
    .order("rating", { ascending: false })
    .limit(6);

  const { data: allForMeta } = await supabase.from("doctors").select("specialty, area");
  const doctors = (featured ?? []) as Doctor[];

  const specialtyCounts = new Map<string, number>();
  const areaSet = new Set<string>();
  (allForMeta ?? []).forEach((r: { specialty: string; area: string }) => {
    specialtyCounts.set(r.specialty, (specialtyCounts.get(r.specialty) ?? 0) + 1);
    if (r.area) areaSet.add(r.area);
  });
  const specialties = [...specialtyCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8);
  const total = (allForMeta ?? []).length;

  return (
    <>
      {/* Hero */}
      <section className="bg-gradient-to-b from-brand-50 to-transparent">
        <div className="container-x py-16 sm:py-20">
          <div className="max-w-2xl">
            <span className="badge bg-brand-100 text-brand-700 mb-4">
              🟢 {total}+ verified doctors · live availability
            </span>
            <h1 className="text-4xl sm:text-5xl font-extrabold leading-tight">
              Find & book the right doctor in{" "}
              <span className="text-brand-600">Islamabad</span>
            </h1>
            <p className="text-lg text-slate-600 mt-4">
              Search verified specialists, see real-time slots, and confirm instantly —
              in-person or online video consultation.
            </p>
          </div>
          <div className="mt-8 max-w-3xl">
            <SearchHero areas={[...areaSet].sort()} />
          </div>
          <div className="flex gap-8 mt-8 text-sm">
            <div><b className="text-2xl block">{total}+</b><span className="text-slate-500">Verified doctors</span></div>
            <div><b className="text-2xl block">24/7</b><span className="text-slate-500">Online booking</span></div>
            <div><b className="text-2xl block">PKR 0</b><span className="text-slate-500">Booking fee</span></div>
          </div>
        </div>
      </section>

      {/* Specialties */}
      <section className="container-x py-12">
        <h2 className="text-2xl font-bold mb-6">Browse by specialty</h2>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
          {specialties.map(([name, count]) => (
            <Link
              key={name}
              href={`/doctors?q=${encodeURIComponent(name)}`}
              className="card p-5 text-center hover:-translate-y-0.5 hover:shadow-md transition"
            >
              <div className="text-3xl mb-2">{SPECIALTY_ICONS[name] ?? "🩺"}</div>
              <div className="font-semibold text-sm">{name}</div>
              <div className="text-xs text-slate-500">{count} doctors</div>
            </Link>
          ))}
        </div>
      </section>

      {/* Featured */}
      <section className="container-x py-6">
        <div className="flex items-center justify-between mb-6">
          <h2 className="text-2xl font-bold">Top-rated doctors</h2>
          <Link href="/doctors" className="text-brand-600 font-medium text-sm">View all →</Link>
        </div>
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-5">
          {doctors.map((d) => <DoctorCard key={d.id} d={d} />)}
        </div>
      </section>

      {/* Doctor CTA */}
      <section className="container-x py-12">
        <div className="card p-8 bg-brand-600 text-white flex flex-col sm:flex-row items-center justify-between gap-4">
          <div>
            <h3 className="text-2xl font-bold">Are you a doctor?</h3>
            <p className="text-brand-50 mt-1">List your practice, fill your calendar, and get paid online.</p>
          </div>
          <Link href="/pricing" className="btn bg-white text-brand-700 font-bold">List your practice</Link>
        </div>
      </section>
    </>
  );
}
