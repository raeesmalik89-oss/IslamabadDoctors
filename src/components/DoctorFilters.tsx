"use client";

import { useRouter, useSearchParams } from "next/navigation";

export default function DoctorFilters({ areas, specialties }: { areas: string[]; specialties: string[] }) {
  const router = useRouter();
  const sp = useSearchParams();

  function set(key: string, value: string) {
    const p = new URLSearchParams(sp.toString());
    if (value) p.set(key, value);
    else p.delete(key);
    router.push(`/doctors?${p.toString()}`);
  }

  return (
    <aside className="card p-5 space-y-5 h-fit sticky top-20">
      <div>
        <label className="text-sm font-semibold">Search</label>
        <input
          className="input mt-1"
          placeholder="Name or specialty"
          defaultValue={sp.get("q") ?? ""}
          onKeyDown={(e) => e.key === "Enter" && set("q", (e.target as HTMLInputElement).value)}
        />
      </div>
      <div>
        <label className="text-sm font-semibold">Specialty</label>
        <select className="input mt-1" value={sp.get("specialty") ?? ""} onChange={(e) => set("specialty", e.target.value)}>
          <option value="">All specialties</option>
          {specialties.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
      </div>
      <div>
        <label className="text-sm font-semibold">Area</label>
        <select className="input mt-1" value={sp.get("area") ?? ""} onChange={(e) => set("area", e.target.value)}>
          <option value="">All areas</option>
          {areas.map((a) => <option key={a} value={a}>{a}</option>)}
        </select>
      </div>
      <div>
        <label className="text-sm font-semibold">Gender</label>
        <select className="input mt-1" value={sp.get("gender") ?? ""} onChange={(e) => set("gender", e.target.value)}>
          <option value="">Any</option>
          <option value="Male">Male</option>
          <option value="Female">Female</option>
        </select>
      </div>
      <label className="flex items-center gap-2 text-sm font-medium">
        <input
          type="checkbox"
          checked={sp.get("online") === "1"}
          onChange={(e) => set("online", e.target.checked ? "1" : "")}
        />
        Available for online video
      </label>
      <div>
        <label className="text-sm font-semibold">Sort by</label>
        <select className="input mt-1" value={sp.get("sort") ?? ""} onChange={(e) => set("sort", e.target.value)}>
          <option value="">Featured</option>
          <option value="rating">Top rated</option>
          <option value="fee_asc">Fee: low to high</option>
          <option value="fee_desc">Fee: high to low</option>
          <option value="exp">Most experienced</option>
        </select>
      </div>
      <button className="btn btn-ghost w-full text-sm" onClick={() => router.push("/doctors")}>
        Clear filters
      </button>
    </aside>
  );
}
