"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import Icon from "@/components/Icon";
import { naira } from "@/lib/data";

type Instructions = {
  amountToPay: number;
  checkoutUrl?: string;
  expiresAt: string;
};

export default function PayScreen(props: {
  reference: string;
  slug: string;
  payerName: string;
  amount: number;
    contribution: number;
  instructions: Instructions | null;
  initialStatus: string;
}) {
  const router = useRouter();
  const [status, setStatus] = useState(props.initialStatus);
  const stopped = useRef(false);

  // Poll for the result. The webhook usually settles the payment first; if one is ever
  // lost, the status endpoint re-checks the provider directly, so nobody is stuck waiting.
  useEffect(() => {
    if (status !== "pending") return;
    const tick = async () => {
      if (stopped.current) return;
      try {
        const res = await fetch(`/api/pay/${props.reference}/status`, { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as { status: string };
        if (data.status !== "pending") {
          stopped.current = true;
          setStatus(data.status);
          if (data.status === "successful") setTimeout(() => router.push(`/receipt/${props.reference}`), 1500);
        }
      } catch {
        /* offline blip: keep polling */
      }
    };
    const id = setInterval(tick, 3000);
    return () => clearInterval(id);
  }, [status, props.reference, router]);

  if (status === "successful") {
    return (
      <div className="mt-6 rounded-[30px] border border-accent/35 bg-white p-8 text-center shadow-soft">
        <div className="relative mx-auto h-20 w-20">
          <span className="absolute inset-0 animate-ping rounded-full bg-[#2E9E6B]/20 motion-reduce:hidden" />
          <span className="relative grid h-20 w-20 place-items-center rounded-full bg-[#2E9E6B] text-white"><Icon name="check" className="h-10 w-10" width={3} /></span>
        </div>
        <p className="mt-5 text-xl font-extrabold">Payment confirmed</p>
        <p className="mt-1 text-sm text-muted">Verified with Bachs. Opening your receipt…</p>
      </div>
    );
  }

  if (status !== "pending") {
    return (
      <div className="mt-6 rounded-[30px] border border-accent/35 bg-white p-8 text-center shadow-soft">
        <span className="mx-auto grid h-14 w-14 place-items-center rounded-2xl bg-card text-primary"><Icon name="clock" className="h-7 w-7" /></span>
        <p className="mt-4 text-lg font-extrabold">{status === "expired" ? "This payment link has expired" : "This payment didn’t go through"}</p>
        <p className="mt-1 text-sm text-muted">No money was taken for this request. Start again to get a fresh payment link.</p>
        <Link href={`/c/${props.slug}`} className="mt-5 inline-flex h-12 items-center justify-center rounded-2xl bg-primary px-6 text-sm font-bold text-white shadow-cta">Start again</Link>
      </div>
    );
  }

  const i = props.instructions;
  const partner = "Bachs";

  // Hosted checkout: the contributor pays on Bachs' own page, then comes back here.
  if (i?.checkoutUrl) {
    return (
      <div className="mt-6 space-y-4">
        <section className="overflow-hidden rounded-[30px] border border-accent/35 bg-white shadow-soft">
          <div className="relative overflow-hidden bg-gradient-to-br from-primary to-[#9468EE] px-6 py-6 text-white">
            <div className="absolute -right-10 -top-10 h-36 w-36 rounded-full bg-white/10" />
            <p className="relative text-sm font-medium text-white/80">Amount to pay</p>
            <p className="relative mt-1 text-[40px] font-extrabold leading-none tracking-tight">{naira(props.amount)}</p>
            <p className="relative mt-2 text-sm text-white/80">Paying as {props.payerName}</p>
                        {props.amount > props.contribution && (
              <p className="relative mt-1 text-xs text-white/70">{naira(props.contribution)} contribution + {naira(props.amount - props.contribution)} service fee</p>
            )}
          </div>
          <div className="space-y-4 p-6">
            <a href={i.checkoutUrl} className="flex h-14 w-full items-center justify-center gap-2 rounded-2xl bg-primary px-5 text-base font-bold text-white shadow-cta transition hover:bg-primary-dark">
              Pay {naira(props.amount)} with {partner} <Icon name="chevron" className="h-4 w-4" />
            </a>
            <p className="flex gap-2 rounded-2xl bg-card/70 p-3.5 text-xs leading-relaxed text-ink/80">
              <Icon name="shield" className="h-4 w-4 flex-none text-primary" />
              <span>You’ll pay on {partner}’s secure page, then come straight back here. Kolekt confirms the payment with {partner} before it counts. No screenshot needed.</span>
            </p>
          </div>
        </section>
        <div className="flex items-center justify-center gap-2.5 py-2 text-sm font-medium text-muted" aria-live="polite">
          <span className="relative flex h-2.5 w-2.5">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary/60 motion-reduce:hidden" />
            <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-primary" />
          </span>
          Already paid? This page updates by itself.
        </div>
        <p className="text-center text-xs text-muted">Reference {props.reference}</p>
      </div>
    );
  }

  return (
    <div className="mt-6 rounded-[30px] border border-accent/35 bg-white p-8 text-center shadow-soft">
      <p className="text-lg font-extrabold">Payment details aren’t available</p>
      <p className="mt-1 text-sm text-muted">Something went wrong setting up this payment. No money was taken.</p>
      <Link href={`/c/${props.slug}`} className="mt-5 inline-flex h-12 items-center justify-center rounded-2xl bg-primary px-6 text-sm font-bold text-white shadow-cta">Start again</Link>
    </div>
  );
}
