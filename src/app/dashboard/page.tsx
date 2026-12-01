import { createClient } from "@/lib/supabase/server";
import { getSessionProfile } from "@/lib/auth";
import { redirect } from "next/navigation";
import Link from "next/link";
import { createListing, updateListing, subscribeFeatured } from "./actions";
import { pkr, fmtDate, fmtTime } from "@/lib/format";
import type { Doctor } from "@/lib/types";

export const dynamic = "force-dynamic";

const SPECIALTIES = [
  "Cardiologist", "Gynecologist", "Dermatologist", "Child Specialist",
  "Neurologist", "Dentist", "Psychiatrist", "Orthopedic Surgeon",
  "ENT Specialist", "Urologist", "Gastroenterologist", "General Physician",
];

export default async function Dashboard() {
  const { userId, profile } = await getSessionProfile();
  if (!userId) redirect("/login?next=/dashboard");
  if (profile?.role !== "doctor") redirect("/");

  const supabase = await createClient();
  const { data: doctor } = await supabase
    .from("doctors")
    .select("*")
    .eq("profile_id", userId)
    .maybeSingle();

  // ── No listing yet → onboarding form ──
  if (!doctor) {
    return (
      <div className="container-x max-w-2xl py-10">
        <h1 className="text-2xl font-bold mb-2">Set up your practice</h1>
        <p className="text-slate-500 mb-6 text-sm">
          Create your public profile so patients can find and book you.
        </p>
        <form action={createListing} className="card p-6 grid sm:grid-cols-2 gap-4">
          <Field name="name" label="Full name" required placeholder="Dr. Ayesha Khan" />
          <SelectField name="specialty" label="Specialty" options={SPECIALTIES} />
          <Field name="qualification" label="Qualifications" placeholder="MBBS, FCPS" />
          <Field name="experience" label="Years of experience" type="number" />
          <Field name="fee" label="In-person fee (PKR)" type="number" required />
          <Field name="online_fee" label="Online fee (PKR, optional)" type="number" />
          <Field name="clinic" label="Clinic / hospital" />
          <Field name="area" label="Area" placeholder="F-8, Blue Area…" />
          <Field name="address" label="Address" full />
          <Field name="phone" label="Phone" />
          <SelectField name="gender" label="Gender" options={["Male", "Female"]} />
          <div className="sm:col-span-2">
            <label className="text-sm font-medium">About you</label>
            <textarea name="bio" rows={3} className="input mt-1" />
          </div>
          <div className="sm:col-span-2">
            <button className="btn btn-primary w-full">Create my listing</button>
          </div>
        </form>
      </div>
    );
  }

  const d = doctor as Doctor;

  // ── Stats ──
  const { data: appts } = await supabase
    .from("appointments")
    .select("*")
    .eq("doctor_id", d.id)
    .order("slot_start", { ascending: true });

  const now = new Date();
  const all = appts ?? [];
  const upcoming = all.filter((a) => new Date(a.slot_start) > now && a.status === "confirmed");
  const paid = all.filter((a) => a.payment_status === "paid");
  const grossEarnings = paid.reduce((s, a) => s + (a.fee - a.commission), 0);
  const platformFees = paid.reduce((s, a) => s + a.commission, 0);

  return (
    <div className="container-x py-10 space-y-8">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold">{d.name}</h1>
          <p className="text-slate-500 text-sm">
            {d.specialty} · <Link href={`/doctors/${d.slug}`} className="text-brand-600">View public profile →</Link>
            {!d.verified && <span className="badge bg-amber-100 text-amber-700 ml-2">Pending verification</span>}
          </p>
        </div>
        <div className="flex gap-2">
          <Link href="/dashboard/availability" className="btn btn-ghost text-sm">Manage availability</Link>
          <Link href="/dashboard/appointments" className="btn btn-primary text-sm">
            Appointments {upcoming.length > 0 && `(${upcoming.length})`}
          </Link>
        </div>
      </div>

      {/* Stat cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Stat label="Upcoming" value={String(upcoming.length)} />
        <Stat label="Completed" value={String(all.filter((a) => a.status === "completed").length)} />
        <Stat label="Net earnings" value={pkr(grossEarnings)} sub="after platform fee" />
        <Stat label="Rating" value={`${d.rating || "—"} ★`} sub={`${d.reviews_count} reviews`} />
      </div>

      {/* Featured upsell */}
      {!d.is_featured ? (
        <div className="card p-6 bg-amber-50 border-amber-200 flex flex-col sm:flex-row items-center justify-between gap-4">
          <div>
            <h3 className="font-bold text-lg">⭐ Get Featured</h3>
            <p className="text-sm text-slate-600">
              Appear at the top of search results and on the homepage. {pkr(Number(process.env.FEATURED_PLAN_PRICE_PKR ?? 2000))}/month.
            </p>
          </div>
          <form action={subscribeFeatured}>
            <input type="hidden" name="doctorId" value={d.id} />
            <button className="btn btn-primary">Upgrade to Featured</button>
          </form>
        </div>
      ) : (
        <div className="card p-4 bg-emerald-50 border-emerald-200 text-sm text-emerald-800">
          ★ You’re <b>Featured</b> until {d.featured_until ? fmtDate(d.featured_until) : "—"}. Platform fee on paid bookings: {pkr(platformFees)} to date.
        </div>
      )}

      {/* Next appointments */}
      <div>
        <h2 className="font-bold text-lg mb-3">Next appointments</h2>
        {upcoming.length === 0 ? (
          <div className="card p-8 text-center text-slate-500 text-sm">
            No upcoming appointments. Make sure your <Link href="/dashboard/availability" className="text-brand-600">availability</Link> is set.
          </div>
        ) : (
          <div className="space-y-2">
            {upcoming.slice(0, 5).map((a) => (
              <div key={a.id} className="card p-4 flex justify-between items-center text-sm">
                <div>
                  <b>{a.patient_name}</b> · {a.patient_phone}
                  <div className="text-slate-500">
                    {a.type === "video" ? "🎥 Online" : "🏥 In-person"} · {fmtDate(a.slot_start)} at {fmtTime(a.slot_start)}
                  </div>
                </div>
                <span className="font-semibold">{pkr(a.fee)}</span>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Edit listing */}
      <details className="card p-6">
        <summary className="font-bold cursor-pointer">Edit practice details</summary>
        <form action={updateListing} className="grid sm:grid-cols-2 gap-4 mt-4">
          <input type="hidden" name="doctorId" value={d.id} />
          <Field name="qualification" label="Qualifications" defaultValue={d.qualification} />
          <Field name="experience" label="Experience (yrs)" type="number" defaultValue={String(d.experience)} />
          <Field name="fee" label="In-person fee" type="number" defaultValue={String(d.fee)} />
          <Field name="online_fee" label="Online fee (blank = off)" type="number" defaultValue={d.online_fee ? String(d.online_fee) : ""} />
          <Field name="clinic" label="Clinic" defaultValue={d.clinic} />
          <Field name="area" label="Area" defaultValue={d.area} />
          <Field name="address" label="Address" defaultValue={d.address} full />
          <Field name="phone" label="Phone" defaultValue={d.phone} />
          <div className="sm:col-span-2">
            <label className="text-sm font-medium">About</label>
            <textarea name="bio" rows={3} className="input mt-1" defaultValue={d.bio} />
          </div>
          <div className="sm:col-span-2">
            <button className="btn btn-primary">Save changes</button>
          </div>
        </form>
      </details>
    </div>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="card p-5">
      <div className="text-xs text-slate-400">{label}</div>
      <div className="text-2xl font-bold mt-1">{value}</div>
      {sub && <div className="text-xs text-slate-400">{sub}</div>}
    </div>
  );
}

function Field(props: {
  name: string; label: string; type?: string; required?: boolean;
  placeholder?: string; defaultValue?: string; full?: boolean;
}) {
  return (
    <div className={props.full ? "sm:col-span-2" : ""}>
      <label className="text-sm font-medium">{props.label}</label>
      <input
        name={props.name}
        type={props.type || "text"}
        required={props.required}
        placeholder={props.placeholder}
        defaultValue={props.defaultValue}
        className="input mt-1"
      />
    </div>
  );
}

function SelectField({ name, label, options }: { name: string; label: string; options: string[] }) {
  return (
    <div>
      <label className="text-sm font-medium">{label}</label>
      <select name={name} className="input mt-1">
        {options.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    </div>
  );
}
