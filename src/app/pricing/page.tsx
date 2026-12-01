import Link from "next/link";
import { pkr } from "@/lib/format";

export const metadata = { title: "List Your Practice — DocBook for Doctors" };

const FEATURED_PRICE = Number(process.env.FEATURED_PLAN_PRICE_PKR ?? 2000);
const COMMISSION = Number(process.env.PLATFORM_COMMISSION_PERCENT ?? 10);

export default function Pricing() {
  return (
    <div className="container-x py-14">
      <div className="text-center max-w-2xl mx-auto mb-12">
        <h1 className="text-3xl sm:text-4xl font-extrabold">Grow your practice with DocBook</h1>
        <p className="text-slate-600 mt-3">
          List for free, fill your calendar with online bookings, and get paid up front.
        </p>
      </div>

      <div className="grid md:grid-cols-2 gap-6 max-w-3xl mx-auto">
        {/* Free */}
        <div className="card p-8 space-y-4">
          <h3 className="text-xl font-bold">Free Listing</h3>
          <div className="text-3xl font-extrabold">{pkr(0)}<span className="text-base font-normal text-slate-400">/mo</span></div>
          <ul className="space-y-2 text-sm text-slate-600">
            <Li>Public verified profile</Li>
            <Li>Appear in search & specialty pages</Li>
            <Li>Online appointment bookings</Li>
            <Li>Patient reviews & ratings</Li>
            <Li>Availability & appointment dashboard</Li>
          </ul>
          <p className="text-xs text-slate-400">
            Platform takes {COMMISSION}% commission on each paid booking.
          </p>
          <Link href="/signup" className="btn btn-ghost w-full">Start free</Link>
        </div>

        {/* Featured */}
        <div className="card p-8 space-y-4 ring-2 ring-brand-500 relative">
          <span className="badge bg-amber-100 text-amber-700 absolute top-4 right-4">Most popular</span>
          <h3 className="text-xl font-bold">Featured</h3>
          <div className="text-3xl font-extrabold">{pkr(FEATURED_PRICE)}<span className="text-base font-normal text-slate-400">/mo</span></div>
          <ul className="space-y-2 text-sm text-slate-600">
            <Li><b>Everything in Free</b>, plus:</Li>
            <Li>⭐ Top of search results</Li>
            <Li>Homepage & specialty-page placement</Li>
            <Li>“Featured” badge on your profile</Li>
            <Li>Priority verification & support</Li>
            <Li>Performance insights</Li>
          </ul>
          <p className="text-xs text-slate-400">
            Same {COMMISSION}% booking commission. Cancel anytime.
          </p>
          <Link href="/signup" className="btn btn-primary w-full">Get Featured</Link>
        </div>
      </div>

      <div className="max-w-3xl mx-auto mt-14 grid sm:grid-cols-3 gap-6 text-center">
        <Perk icon="💳" title="Paid up front" text="Patients pay when they book, so no-shows cost you less." />
        <Perk icon="📅" title="Fewer no-shows" text="Automated reminders and online pre-payment." />
        <Perk icon="🎥" title="Earn online" text="Offer video consultations and reach patients anywhere." />
      </div>
    </div>
  );
}

function Li({ children }: { children: React.ReactNode }) {
  return <li className="flex gap-2"><span className="text-brand-600">✓</span><span>{children}</span></li>;
}
function Perk({ icon, title, text }: { icon: string; title: string; text: string }) {
  return (
    <div>
      <div className="text-3xl mb-2">{icon}</div>
      <h4 className="font-bold">{title}</h4>
      <p className="text-sm text-slate-500">{text}</p>
    </div>
  );
}
