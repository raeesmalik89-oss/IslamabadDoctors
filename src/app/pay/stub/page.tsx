import { confirmOrder } from "@/lib/payments";
import { redirect } from "next/navigation";
import { pkr } from "@/lib/format";

export const dynamic = "force-dynamic";

/** Simulated payment gateway used only when Safepay keys are absent. */
export default async function StubGateway({
  searchParams,
}: {
  searchParams: Promise<Record<string, string>>;
}) {
  const sp = await searchParams;
  const { ref, order, amount, success } = sp;

  async function pay() {
    "use server";
    await confirmOrder(order, ref);
    redirect(success || "/");
  }

  return (
    <div className="container-x max-w-md py-20">
      <div className="card p-8 text-center space-y-5">
        <div className="text-4xl">💳</div>
        <h1 className="text-xl font-bold">Safepay — Sandbox (Stub)</h1>
        <p className="text-slate-500 text-sm">
          This is a simulated gateway. In production the customer pays here via card,
          Easypaisa or JazzCash. Click below to simulate a successful payment.
        </p>
        <div className="text-2xl font-bold text-brand-600">{pkr(Number(amount || 0))}</div>
        <form action={pay}>
          <button className="btn btn-primary w-full">✓ Simulate successful payment</button>
        </form>
        <p className="text-[11px] text-slate-400">Ref: {ref}</p>
      </div>
    </div>
  );
}
