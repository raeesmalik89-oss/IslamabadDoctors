import Link from "next/link";
import { getSessionProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { redirect } from "next/navigation";

async function signOut() {
  "use server";
  const supabase = await createClient();
  await supabase.auth.signOut();
  redirect("/");
}

export default async function Navbar() {
  const { profile } = await getSessionProfile();

  return (
    <header className="sticky top-0 z-40 bg-white/90 backdrop-blur border-b border-slate-200">
      <nav className="container-x flex items-center justify-between h-16">
        <Link href="/" className="flex items-center gap-2 font-extrabold text-lg">
          <span className="grid place-items-center w-8 h-8 rounded-lg bg-brand-600 text-white">+</span>
          <span>
            Doc<span className="text-brand-600">Book</span>
          </span>
        </Link>

        <div className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
          <Link href="/doctors" className="hover:text-brand-600">Find a Doctor</Link>
          <Link href="/pricing" className="hover:text-brand-600">For Doctors</Link>
          {profile?.role === "doctor" && (
            <Link href="/dashboard" className="hover:text-brand-600">Dashboard</Link>
          )}
          {profile && profile.role !== "doctor" && (
            <Link href="/appointments" className="hover:text-brand-600">My Appointments</Link>
          )}
        </div>

        <div className="flex items-center gap-2">
          {profile ? (
            <>
              <span className="hidden sm:inline text-sm text-slate-500">
                {profile.full_name || "Account"}
              </span>
              <form action={signOut}>
                <button className="btn btn-ghost text-sm">Sign out</button>
              </form>
            </>
          ) : (
            <>
              <Link href="/login" className="btn btn-ghost text-sm">Log in</Link>
              <Link href="/signup" className="btn btn-primary text-sm">Sign up</Link>
            </>
          )}
        </div>
      </nav>
    </header>
  );
}
