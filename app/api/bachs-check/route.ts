import { getOrganiser } from "@/lib/server/auth";
import { appUrl } from "@/lib/server/app-url";
import { bachsPing } from "@/lib/server/bachs";

export const dynamic = "force-dynamic";

/**
 * Organisers only (log in first). Shows whether BACHS_API_KEY works, which currency balances exist at Bachs
 * (look for an NGN one: NGN payouts need it), and the webhook URL to paste into the Bachs dashboard. Read-only.
 */
export async function GET() {
  const me = await getOrganiser();
  if (!me) return new Response("Please log in first, then open this page again.", { status: 401 });
  const base = await appUrl();
  const ping = await bachsPing();
  return Response.json(
    {
      "1. Webhook URL to give Bachs": `${base}/api/webhooks/bachs`,
      "2. Events to subscribe to": ["checkout.completed", "collection.succeeded", "collection.failed", "checkout.expired", "plus the payout result events"],
      "3. Bachs connection": ping,
      "Things to confirm": [
        "A balance with currency NGN appears above. If it doesn't, Bachs settles NGN collections into another currency and NGN payouts will fail until you handle FX (payoutQuotes).",
        "webhookSecretSet is true (BACHS_WEBHOOK_SECRET is the webhook signing secret, not the API key).",
        "APP_URL is a public https address, because Bachs rejects localhost redirect and webhook URLs.",
      ],
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
