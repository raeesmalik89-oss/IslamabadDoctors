"use client";

import { useActionState, useState } from "react";
import Link from "next/link";
import { signup } from "@/app/auth/actions";

export default function SignupPage() {
  const [role, setRole] = useState<"patient" | "doctor">("patient");
  const [state, action, pending] = useActionState(signup, null);

  return (
    <div className="container-x max-w-md py-14">
      <h1 className="text-2xl font-bold mb-2 text-center">Create your account</h1>
      <p className="text-center text-slate-500 mb-6 text-sm">
        Book appointments, or list your practice and earn.
      </p>

      <div className="grid grid-cols-2 gap-2 mb-5">
        {(["patient", "doctor"] as const).map((r) => (
          <button
            key={r}
            type="button"
            onClick={() => setRole(r)}
            className={`card p-3 text-center font-semibold capitalize ${
              role === r ? "ring-2 ring-brand-500 text-brand-700" : "text-slate-500"
            }`}
          >
            {r === "patient" ? "🧑 Patient" : "🩺 Doctor / Clinic"}
          </button>
        ))}
      </div>

      <form action={action} className="card p-6 space-y-4">
        <input type="hidden" name="role" value={role} />
        <div>
          <label className="text-sm font-medium">Full name</label>
          <input name="full_name" required className="input mt-1" placeholder="Muhammad Raees" />
        </div>
        <div>
          <label className="text-sm font-medium">Phone</label>
          <input name="phone" className="input mt-1" placeholder="+92 3xx xxxxxxx" />
        </div>
        <div>
          <label className="text-sm font-medium">Email</label>
          <input name="email" type="email" required className="input mt-1" />
        </div>
        <div>
          <label className="text-sm font-medium">Password</label>
          <input name="password" type="password" required minLength={6} className="input mt-1" />
        </div>
        {state?.error && <p className="text-sm text-red-600">{state.error}</p>}
        {state?.ok && <p className="text-sm text-green-600">{state.ok}</p>}
        <button className="btn btn-primary w-full" disabled={pending}>
          {pending ? "Creating…" : `Create ${role} account`}
        </button>
        <p className="text-sm text-center text-slate-500">
          Already have an account?{" "}
          <Link href="/login" className="text-brand-600 font-medium">Log in</Link>
        </p>
      </form>
    </div>
  );
}
