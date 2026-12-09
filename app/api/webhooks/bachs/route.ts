import { NextResponse } from "next/server";
import { createHash } from "node:crypto";
import { webhooks } from "@bachs/sdk";
import { one, q } from "@/lib/server/db";
import { payoutDetail } from "@/lib/server/bachs";
import { settleTransaction } from "@/lib/server/payments";

/**
 * Bachs webhook. Set the endpoint in the Bachs dashboard to ${APP_URL}/api/webhooks/bachs and put its
 * signing secret in BACHS_WEBHOOK_SECRET (this is not the API key).
 *
 * 1. Verify X-Bachs-Signature-V2 against the RAW body (the SDK does this, with a 5 minute clock tolerance).
 * 2. De-duplicate on event.id. A repeated event is acknowledged without being handled twice.
 * 3. Never trust the event body for money: re-ask Bachs, through settleTransaction() (collections) or the payout lookup.
 *
 * Replies: 2xx = handled (or safely ignored), 5xx = "try again later" (Bachs retries those).
 */
const OK = () => NextResponse.json({ ok: true });
const RETRY = () => NextResponse.json({ ok: false, retry: true }, { status: 503 });
const FINAL = new Set(["verified", "ignored", "unknown_reference"]);

const asObj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/** Our reference can sit in a few places depending on the event, so look in all of them. */
function referenceOf(data: Record<string, unknown>) {
  const nested = [data.checkout, data.charge, data.payment, data.payout].map(asObj);
  const candidates = [data, ...nested].flatMap((o) => [str(o.reference), str(asObj(o.metadata).kolekt_reference), str(asObj(o.meta).kolekt_reference)]);
  return candidates.find(Boolean);
}
function checkoutIdOf(data: Record<string, unknown>) {
  return str(data.checkout_id) ?? str(asObj(data.checkout).checkout_id) ?? str(asObj(data.charge).checkout_id) ?? str(asObj(data.payment).checkout_id);
}

export async function POST(req: Request) {
  const secret = process.env.BACHS_WEBHOOK_SECRET;
  if (!secret) {
    console.error("[bachs-webhook] BACHS_WEBHOOK_SECRET is not set");
    return NextResponse.json({ ok: false, error: "webhook secret not configured" }, { status: 500 });
  }
  const raw = await req.text(); // raw bytes first: never re-serialise before checking the signature

  let event;
  try {
    event = webhooks.constructEvent(raw, req.headers, secret);
  } catch (e) {
    const key = "rejected:bachs:" + createHash("sha256").update(raw).digest("hex");
    await q(
      `insert into payment_events (provider_event_reference, event_type, hash_valid, verification_status, payload)
       values ($1,'BACHS_WEBHOOK',false,'rejected_hash',$2) on conflict (provider_event_reference) do nothing`,
      [key, raw],
    );
    console.warn("[bachs-webhook] rejected:", (e as Error).message);
    return NextResponse.json({ ok: false, error: "invalid signature" }, { status: 401 });
  }

  const data = asObj(event.data);
  const reference = referenceOf(data);
  const checkoutId = checkoutIdOf(data);
  const tx =
    (reference ? await one<{ id: string; reference: string }>("select id, reference from transactions where reference = $1", [reference]) : null) ??
    (checkoutId ? await one<{ id: string; reference: string }>("select id, reference from transactions where payment_instructions->>'providerCheckoutId' = $1", [checkoutId]) : null);

  const eventRef = `bachs:${event.id}`;
  const inserted = await one<{ id: string }>(
    `insert into payment_events (transaction_id, provider_event_reference, event_type, hash_valid, verification_status, payload)
     values ($1,$2,$3,true,'received',$4) on conflict (provider_event_reference) do nothing returning id`,
    [tx?.id ?? null, eventRef, event.type, raw],
  );
  if (!inserted) {
    const prev = await one<{ verification_status: string }>("select verification_status from payment_events where provider_event_reference = $1", [eventRef]);
    if (prev && FINAL.has(prev.verification_status)) return OK();
  }
  const setStatus = (s: string) => q("update payment_events set verification_status = $2 where provider_event_reference = $1", [eventRef, s]);

  switch (event.type) {
    case "checkout.completed":
    case "collection.succeeded": {
      if (!tx) {
        await setStatus("unknown_reference");
        return OK();
      }
      const result = await settleTransaction(tx.reference, { paymentMethod: "BACHS_BANK_TRANSFER" });
      if (result.outcome === "settled" || result.outcome === "already_final") {
        await setStatus("verified");
        return OK();
      }
      // Signed, but Bachs' own record doesn't show a matching successful payment (yet). Ask Bachs to retry.
      console.warn("[bachs-webhook] not paid yet:", tx.reference, "detail" in result ? result.detail : result.outcome);
      await setStatus("ledger_pending");
      return RETRY();
    }

    // Deliberately NOT marking anything failed or expired from these. Bachs says collection.failed is not final and a
    // payment can still complete after checkout.expired; marking the row final would swallow real money.
    case "collection.failed":
    case "checkout.expired":
      await setStatus("ignored");
      return OK();

    default: {
      // Payout result events: we don't rely on their payload, we re-read the payout from Bachs.
      if (event.type.startsWith("payout")) {
        const payoutRef = reference ?? str(data.reference);
        const bachsId = str(data.payout_id) ?? str(data.id);
        const row =
          (payoutRef ? await one<{ reference: string }>("select reference from payouts where reference = $1", [payoutRef]) : null) ??
          (bachsId ? await one<{ reference: string }>("select reference from payouts where provider_transaction_id = $1", [bachsId]) : null);
        if (!row) {
          await setStatus("unknown_reference");
          return OK();
        }
        try {
          const d = await payoutDetail(row.reference, bachsId);
          if (d && d.status !== "processing") {
            await q(
              `update payouts set status = $2, provider_transaction_id = coalesce(provider_transaction_id, $3), fee = coalesce($4, fee),
                      message = coalesce($5, message), updated_at = now()
                where reference = $1 and status <> 'successful'`,
              [row.reference, d.status, d.id, d.fee, d.message],
            );
          }
          await setStatus("verified");
          return OK();
        } catch (e) {
          console.error("[bachs-webhook] payout lookup failed", row.reference, (e as Error).message);
          await setStatus("ledger_pending");
          return RETRY();
        }
      }
      await setStatus("ignored");
      return OK();
    }
  }
}
