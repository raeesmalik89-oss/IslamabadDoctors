"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export default function SearchHero({ areas }: { areas: string[] }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [area, setArea] = useState("");

  function go(e: React.FormEvent) {
    e.preventDefault();
    const p = new URLSearchParams();
    if (q) p.set("q", q);
    if (area) p.set("area", area);
    router.push(`/doctors?${p.toString()}`);
  }

  return (
    <form
      onSubmit={go}
      className="card p-2 flex flex-col sm:flex-row gap-2 shadow-lg"
    >
      <input
        className="input border-0 flex-1"
        placeholder="Search doctor, specialty, condition…"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      <select className="input border-0 sm:w-48" value={area} onChange={(e) => setArea(e.target.value)}>
        <option value="">All areas</option>
        {areas.map((a) => (
          <option key={a} value={a}>{a}</option>
        ))}
      </select>
      <button className="btn btn-primary">Search</button>
    </form>
  );
}
