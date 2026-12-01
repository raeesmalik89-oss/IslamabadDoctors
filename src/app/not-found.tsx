import Link from "next/link";

export default function NotFound() {
  return (
    <div className="container-x py-24 text-center">
      <div className="text-5xl mb-4">🔍</div>
      <h1 className="text-2xl font-bold">Page not found</h1>
      <p className="text-slate-500 mt-2">We couldn’t find what you were looking for.</p>
      <Link href="/doctors" className="btn btn-primary mt-6">Find a doctor</Link>
    </div>
  );
}
