import type { Metadata } from "next";
import "./globals.css";
import Navbar from "@/components/Navbar";
import Link from "next/link";

export const metadata: Metadata = {
  title: "DocBook — Book Verified Doctors in Islamabad",
  description:
    "Find and book verified doctors across Islamabad. Real-time availability, instant confirmation, in-person & online video consultations.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen flex flex-col">
        <Navbar />
        <main className="flex-1">{children}</main>
        <footer className="border-t border-slate-200 bg-white mt-16">
          <div className="container-x py-8 text-sm text-slate-500 flex flex-col sm:flex-row justify-between gap-4">
            <div>© {new Date().getFullYear()} DocBook Islamabad. All rights reserved.</div>
            <div className="flex gap-5">
              <Link href="/doctors" className="hover:text-brand-600">Find a Doctor</Link>
              <Link href="/pricing" className="hover:text-brand-600">List Your Practice</Link>
            </div>
          </div>
        </footer>
      </body>
    </html>
  );
}
