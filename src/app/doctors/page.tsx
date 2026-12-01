import { createClient } from "@/lib/supabase/server";
import DoctorCard from "@/components/DoctorCard";
import DoctorFilters from "@/components/DoctorFilters";
import type { Doctor } from "@/lib/types";
import { Suspense } from "react";

export const dynamic = "force-dynamic";

type SP = Promise<Record<string, string | undefined>>;

async function Results({ searchParams }: { searchParams: SP }) {
  const sp = await searchParams;
  const supabase = await createClient();

  let query = supabase.from("doctors").select("*");

  if (sp.q) query = query.or(`name.ilike.%${sp.q}%,specialty.ilike.%${sp.q}%,clinic.ilike.%${sp.q}%`);
  if (sp.specialty) query = query.ilike("specialty", sp.specialty);
  if (sp.area) query = query.ilike("area", sp.area);
  if (sp.gender) query = query.eq("gender", sp.gender);
  if (sp.online === "1") query = query.eq("accepting_online", true);

  switch (sp.sort) {
    case "rating": query = query.order("rating", { ascending: false }); break;
    case "fee_asc": query = query.order("fee", { ascending: true }); break;
    case "fee_desc": query = query.order("fee", { ascending: false }); break;
    case "exp": query = query.order("experience", { ascending: false }); break;
    default:
      query = query.order("is_featured", { ascending: false }).order("rating", { ascending: false });
  }

  const { data } = await query.limit(60);
  const doctors = (data ?? []) as Doctor[];

  // metadata for filters
  const { data: meta } = await supabase.from("doctors").select("specialty, area");
  const specialties = [...new Set((meta ?? []).map((m: { specialty: string }) => m.specialty))].sort();
  const areas = [...new Set((meta ?? []).map((m: { area: string }) => m.area).filter(Boolean))].sort();

  return (
    <div className="grid lg:grid-cols-[260px_1fr] gap-6">
      <DoctorFilters areas={areas as string[]} specialties={specialties as string[]} />
      <div>
        <p className="text-sm text-slate-500 mb-4">{doctors.length} doctor(s) found</p>
        {doctors.length === 0 ? (
          <div className="card p-12 text-center text-slate-500">
            No doctors match your filters. Try clearing some.
          </div>
        ) : (
          <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-5">
            {doctors.map((d) => <DoctorCard key={d.id} d={d} />)}
          </div>
        )}
      </div>
    </div>
  );
}

export default function DoctorsPage({ searchParams }: { searchParams: SP }) {
  return (
    <div className="container-x py-10">
      <h1 className="text-3xl font-bold mb-6">Find a Doctor in Islamabad</h1>
      <Suspense fallback={<p className="text-slate-500">Loading doctors…</p>}>
        <Results searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
