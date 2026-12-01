"use client";

import { useActionState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { login } from "@/app/auth/actions";
import { Suspense } from "react";

function LoginForm() {
  const next = useSearchParams().get("next") || "/";
  const [state, action, pending] = useActionState(login, null);

  return (
    <form action={action} className="card p-6 space-y-4">
      <input type="hidden" name="next" value={next} />
      <div>
        <label className="text-sm font-medium">Email</label>
        <input name="email" type="email" required className="input mt-1" placeholder="you@example.com" />
      </div>
      <div>
        <label className="text-sm font-medium">Password</label>
        <input name="password" type="password" required className="input mt-1" placeholder="••••••••" />
      </div>
      {state?.error && <p className="text-sm text-red-600">{state.error}</p>}
      <button className="btn btn-primary w-full" disabled={pending}>
        {pending ? "Signing in…" : "Log in"}
      </button>
      <p className="text-sm text-center text-slate-500">
        New here?{" "}
        <Link href="/signup" className="text-brand-600 font-medium">Create an account</Link>
      </p>
    </form>
  );
}

export default function LoginPage() {
  return (
    <div className="container-x max-w-md py-16">
      <h1 className="text-2xl font-bold mb-6 text-center">Welcome back</h1>
      <Suspense>
        <LoginForm />
      </Suspense>
    </div>
  );
}
