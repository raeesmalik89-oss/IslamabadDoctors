import Link from "next/link";
import type { Doctor } from "@/lib/types";
import { pkr } from "@/lib/format";

export default function DoctorCard({ d }: { d: Doctor }) {
  return (
    <Link
      href={`/doctors/${d.slug}`}
      className="card p-5 flex flex-col gap-3 hover:-translate-y-0.5 hover:shadow-md transition relative"
    >
      {d.is_featured && (
        <span className="badge bg-amber-100 text-amber-700 absolute top-3 right-3">★ Featured</span>
      )}
      <div className="flex items-center gap-3">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={d.photo || `https://ui-avatars.com/api/?name=${encodeURIComponent(d.name)}&background=0284c7&color=fff`}
          alt={d.name}
          className="w-14 h-14 rounded-full object-cover bg-slate-100"
        />
        <div className="min-w-0">
          <h3 className="font-bold truncate">{d.name}</h3>
          <p className="text-sm text-brand-600 font-medium">{d.specialty}</p>
          <p className="text-xs text-slate-500 truncate">{d.qualification}</p>
        </div>
      </div>

      <div className="flex flex-wrap gap-2 text-xs">
        {d.verified && <span className="badge bg-brand-50 text-brand-700">✓ Verified</span>}
        {d.accepting_online && (
          <span className="badge bg-emerald-50 text-emerald-700">🎥 Online</span>
        )}
        {d.experience > 0 && (
          <span className="badge bg-slate-100 text-slate-600">{d.experience} yrs exp</span>
        )}
      </div>

      <div className="flex items-center justify-between text-sm text-slate-500">
        <span>📍 {d.area || "Islamabad"}</span>
        <span>
          ⭐ {d.rating || "—"} <span className="text-xs">({d.reviews_count})</span>
        </span>
      </div>

      <div className="flex items-center justify-between pt-2 border-t border-slate-100">
        <div className="text-sm">
          <span className="text-slate-400">Fee</span>{" "}
          <span className="font-bold text-ink">{d.fee > 0 ? pkr(d.fee) : "On request"}</span>
        </div>
        <span className="btn btn-primary text-sm !py-1.5">Book</span>
      </div>
    </Link>
  );
}
