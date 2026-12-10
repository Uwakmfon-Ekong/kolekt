import "server-only";
import { Bachs, BachsApiError, type PaymentMethodCorridor } from "@bachs/sdk";
import { q } from "./db";

/** What the contributor needs to pay, saved on the transaction. */
export type PaymentInstructions = {
  amountToPay: number;
  /** The Bachs hosted checkout page the contributor is sent to. */
  checkoutUrl?: string;
  /** The Bachs checkout id we later ask Bachs about to verify the payment. */
  providerCheckoutId?: string;
  expiresAt: string;
};

/** `mismatch` = Bachs says money arrived, but not the exact amount we asked for (needs a human to look at it). */
export type Verification = { paid: boolean; amountPaid: number; detail: string; providerReference?: string; mismatch?: boolean };
export type Bank = { name: string; uuid: string }; // uuid holds the Bachs bank CODE
export type AccountCheck = { ok: true; accountName: string; fee: number } | { ok: false; error: string };
export type DepositResult =
  | { status: "successful" | "processing"; transactionId: string | null; fee: number; message: string }
  | { status: "failed"; message: string };

/**
 * Bachs client (https://docs.bachs.io), built on the official @bachs/sdk.
 * Kolekt's only payment provider. Set BACHS_API_KEY (and BACHS_WEBHOOK_SECRET) to turn payments on.
 *
 * Collecting : hosted checkout with our own payment reference. NGN bank transfer by default.
 * Verifying  : we never trust the redirect or a bare webhook. We ask Bachs for the checkout and
 *              count it only when the charge is "succeeded" for the exact NGN amount we asked for.
 * Paying out : a payout DESTINATION (the bank account) plus a PAYOUT from our Bachs balance.
 *              Bachs has no "refund to a bank account" call in the SDK, so refunds to contributors
 *              are payouts to the contributor's bank account.
 *
 * Keys: sk_sandbox_… talks to sandbox-api.bachs.io, sk_live_… to api.bachs.io. Going live is a key swap.
 */

export type BachsMode = "mock" | "sandbox" | "live";

export const bachsConfigured = () => Boolean(process.env.BACHS_API_KEY);

/** Name to show people ("Verified with …"). */
export const PROVIDER_NAME = "Bachs";

export function bachsMode(): BachsMode {
  const key = process.env.BACHS_API_KEY;
  if (!key) return "mock";
  return key.startsWith("sk_live_") ? "live" : "sandbox";
}

type G = typeof globalThis & { __kolektBachs?: Bachs; __kolektBachsBanks?: { at: number; banks: Bank[] } };
const g = globalThis as G;

export function bachs(): Bachs {
  // BACHS_BASE_URL is only for pointing tests at a local fake Bachs server. Leave it empty for real use.
  if (!g.__kolektBachs) g.__kolektBachs = new Bachs({ apiKey: process.env.BACHS_API_KEY!, ...(process.env.BACHS_BASE_URL ? { baseURL: process.env.BACHS_BASE_URL } : {}) });
  return g.__kolektBachs;
}

/** Bachs money is a decimal string: "5000.00". */
const money = (n: number) => (Math.round(n * 100) / 100).toFixed(2);

const isPublicUrl = (u: string) => !/^https?:\/\/(localhost|127\.|0\.0\.0\.0|\[::1\])/i.test(u);

/* ------------------------------------------------------------------ */
/* 1. Collect                                                         */
/* ------------------------------------------------------------------ */

/**
 * Kolekt's service fee, paid by the contributor on top of the contribution (₦):
 * a flat part (KOLEKT_SERVICE_FEE, default 50) plus an optional percentage of the contribution
 * (KOLEKT_SERVICE_FEE_PERCENT, default 0, e.g. 2 = 2%). It has to cover Bachs' collection and payout fees.
 */
export function serviceFee(contribution = 0): number {
  const flat = Number(process.env.KOLEKT_SERVICE_FEE ?? 50);
  const pct = Number(process.env.KOLEKT_SERVICE_FEE_PERCENT ?? 0);
  const f = (Number.isFinite(flat) && flat >= 0 ? flat : 50) + (Number.isFinite(pct) && pct > 0 ? (contribution * pct) / 100 : 0);
  return Math.round(f * 100) / 100;
}

/** What Bachs charges us per payout (₦). Only used to check the balance first; the real fee comes back on the payout. */
export const payoutFeeEstimate = () => {
  const n = Number(process.env.BACHS_PAYOUT_FEE ?? 50);
  return Number.isFinite(n) && n >= 0 ? n : 50;
};

/** The NGN money Bachs says we can pay out right now. Throws if Bachs can't be reached. */
export async function availableNgn(): Promise<number> {
  const r = await bachs().balances.get();
  const ngn = r.balances.find((b) => b.currency === "NGN");
  return Number(ngn?.available_balance ?? 0);
}

export async function requestPayment(input: {
  reference: string;
  amount: number;
  payerName: string;
  payerEmail?: string | null;
  payerPhone?: string | null;
  redirectUrl: string;
}): Promise<PaymentInstructions> {
  // Bachs wants a name and an email for the customer. Fall back to the operations address.
  const email = input.payerEmail || process.env.PAYER_EMAIL || "payments@kolekt.app";
  const methods = (process.env.BACHS_PAYMENT_METHODS ?? "NGN_BANK_TRANSFER")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean) as PaymentMethodCorridor[];

  const session = await bachs().checkoutSessions.create(
    {
      // The contributor pays the contribution plus Kolekt's service fee; the organiser is credited the contribution in full.
      pricing: { currency: "NGN", amount: money(input.amount + serviceFee(input.amount)), price_type: "fixed" },
      customer: { email, name: input.payerName.slice(0, 60), ...(input.payerPhone ? { phone_number: input.payerPhone } : {}) },
      ...(methods.length ? { payment_method_types: methods } : {}),
      // Our reference is unique for ever, even after the checkout expires. Metadata is a second copy for webhooks.
      reference: input.reference,
      metadata: { kolekt_reference: input.reference },
      // Bachs needs publicly reachable redirect URLs, even in sandbox. On localhost, leave them out.
      ...(isPublicUrl(input.redirectUrl)
        ? { success_url: `${input.redirectUrl}?returned=1`, cancel_url: input.redirectUrl }
        : {}),
    },
    // One checkout per Kolekt reference: a retry after a timeout can never create a second one.
    { idempotencyKey: `checkout:${input.reference}` },
  );

  return {
    amountToPay: Math.round((input.amount + serviceFee(input.amount)) * 100) / 100,
    checkoutUrl: session.checkout_url,
    providerCheckoutId: session.checkout_id,
    expiresAt: new Date(session.expires_at).toISOString(),
  };
}

/* ------------------------------------------------------------------ */
/* 2. Verify                                                          */
/* ------------------------------------------------------------------ */

/**
 * Ask Bachs whether this payment really succeeded. Paid ONLY when the charge status is
 * "succeeded", the currency is NGN, and the amount matches what we asked for. Underpaid,
 * overpaid, processing and failed all stay unpaid here: an organiser sees them in the Bachs dashboard.
 */
export async function verifyPayment(reference: string, amount: number, knownCheckoutId?: string): Promise<Verification> {
  let checkoutId = knownCheckoutId;
  if (!checkoutId) {
    const [row] = await q<{ payment_instructions: unknown }>("select payment_instructions from transactions where reference = $1", [reference]);
    const inst = (typeof row?.payment_instructions === "string" ? JSON.parse(row.payment_instructions) : row?.payment_instructions) as PaymentInstructions | null | undefined;
    checkoutId = inst?.providerCheckoutId;
  }
  if (!checkoutId) return { paid: false, amountPaid: 0, detail: "no Bachs checkout on record for this payment" };

  try {
    const s = await bachs().checkoutSessions.get(checkoutId);
    // The checkout must carry OUR reference, so one payment can never settle another.
    if (s.reference && s.reference !== reference) {
      return { paid: false, amountPaid: 0, detail: `checkout reference mismatch (${s.reference})` };
    }
    const charge = s.charge ?? null;
    const status = String(charge?.status ?? s.payment_status ?? "").toLowerCase();
    const currency = String(charge?.currency ?? s.currency ?? "");
    const paidAmount = Number(charge?.amount_paid ?? charge?.amount ?? s.amount ?? 0);
    const detail = `bachs checkout ${s.status}, payment ${status || "none"}, ${currency} ${paidAmount}`;
    if (status !== "succeeded") return { paid: false, amountPaid: 0, detail };
    if (currency !== "NGN" || Math.abs(paidAmount - amount) >= 0.01) {
      return { paid: false, amountPaid: paidAmount, mismatch: true, detail: `${detail} (expected NGN ${amount})` };
    }
    return { paid: true, amountPaid: paidAmount, detail, providerReference: charge?.payment_id };
  } catch (e) {
    // A failed check is never "paid": a bare webhook must not be able to settle a payment on its own.
    // The webhook answers 503 so Bachs retries, and the pay page keeps polling.
    return { paid: false, amountPaid: 0, detail: `bachs verify failed: ${(e as Error).message}` };
  }
}

/* ------------------------------------------------------------------ */
/* 3. Banks and account names                                         */
/* ------------------------------------------------------------------ */

/** `uuid` holds the Bachs bank CODE (the column and forms were built around an id, so the name stayed). */
export async function getBanks(): Promise<Bank[]> {
  if (g.__kolektBachsBanks && Date.now() - g.__kolektBachsBanks.at < 6 * 3600e3) return g.__kolektBachsBanks.banks;
  const r = await bachs().banks.list({ country: "NG" });
  const banks = r.banks.map((b) => ({ name: String(b.name), uuid: String(b.code) })).sort((a, b) => a.name.localeCompare(b.name));
  g.__kolektBachsBanks = { at: Date.now(), banks };
  return banks;
}

/** Ask Bachs whose account this is before we ever send money to it. */
export async function validateAccount(input: { bankUUID: string; accountNumber: string; amount: number; fallbackName: string }): Promise<AccountCheck> {
  if (!/^\d{10}$/.test(input.accountNumber)) return { ok: false, error: "Account numbers have 10 digits." };
  try {
    const r = await bachs().banks.resolveAccount({ account_number: input.accountNumber, bank_code: input.bankUUID, country: "NG" });
    if (r.resolved && r.account_name) return { ok: true, accountName: r.account_name, fee: 0 };
    // Bachs' own SDK notes say the sandbox test fixture returns resolved:false. In sandbox only, carry on with the
    // name we have so the whole flow can be tested. In live this is a hard stop.
    if (bachs().environment === "sandbox") return { ok: true, accountName: input.fallbackName.toUpperCase(), fee: 0 };
    return { ok: false, error: r.message || "We couldn’t verify that account. Check the number and bank." };
  } catch (e) {
    console.error("[bachs] resolveAccount failed", (e as Error).message);
    return { ok: false, error: "We couldn’t reach Bachs to check that account. Please try again." };
  }
}

/* ------------------------------------------------------------------ */
/* 4. Payouts and refunds                                             */
/* ------------------------------------------------------------------ */

type PayoutState = "successful" | "failed" | "processing";
const payoutState = (s: string): PayoutState => {
  const v = s.toLowerCase();
  if (v === "completed") return "successful";
  if (v === "failed" || v === "rejected") return "failed";
  return "processing";
};

/** Re-use a saved destination for the same bank account, otherwise create one. */
async function destinationFor(input: { bankCode: string; accountNumber: string; accountName: string }) {
  for await (const d of bachs().payoutDestinations.listAll({ currency: "NGN" })) {
    if (d.account_number === input.accountNumber && d.bank_code === input.bankCode) return d;
  }
  const bankName = (await getBanks()).find((b) => b.uuid === input.bankCode)?.name;
  return bachs().payoutDestinations.create(
    {
      currency: "NGN",
      destination_type: "bank_account",
      label: input.accountName.slice(0, 60),
      account_number: input.accountNumber,
      bank_code: input.bankCode,
      account_name: input.accountName,
      ...(bankName ? { bank_name: bankName } : {}),
    },
    { idempotencyKey: `dest:${input.bankCode}:${input.accountNumber}` },
  );
}

export async function depositToBank(input: {
  reference: string;
  amount: number;
  bankUUID: string;
  accountNumber: string;
  recipientName: string;
  remarks: string;
}): Promise<DepositResult> {
  try {
    const dest = await destinationFor({ bankCode: input.bankUUID, accountNumber: input.accountNumber, accountName: input.recipientName });
    if (dest.is_usable === false || dest.status === "rejected") {
      const why = dest.status === "pending_review" ? "Bachs is still reviewing this bank account. Try again shortly." : `Bachs can’t use this bank account (${dest.status_reason ?? dest.status}).`;
      return { status: "failed", message: why };
    }
    // Same-currency payout: the amount is NGN and comes out of our NGN balance at Bachs.
    const p = await bachs().payouts.create(
      { destination: dest.id, amount: money(input.amount), reference: input.reference, metadata: { kolekt_reference: input.reference, remarks: input.remarks } },
      { idempotencyKey: `payout:${input.reference}` },
    );
    const state = payoutState(p.status);
    if (state === "failed") return { status: "failed", message: p.failure_reason || `Bachs payout ${p.status}` };
    return { status: state, transactionId: p.id, fee: Number(p.fee ?? 0), message: p.failure_reason ?? `Bachs payout ${p.status}` };
  } catch (e) {
    // A clear "no" from Bachs (bad request, not enough balance) is a failed payout, and the money goes back to the balance.
    if (e instanceof BachsApiError && e.statusCode < 500 && !e.outcomeUnknown) return { status: "failed", message: e.message };
    throw e; // unknown outcome: payouts.ts keeps the money reserved until a status check settles it
  }
}

export type PayoutDetail = { status: PayoutState; id: string; fee: number | null; message: string | null };

/** Look a payout up at Bachs by our reference (or by its Bachs id when we already have it). */
export async function payoutDetail(reference: string, bachsId?: string | null): Promise<PayoutDetail | null> {
  let id = bachsId ?? null;
  if (!id) {
    const [row] = await q<{ provider_transaction_id: string | null }>("select provider_transaction_id from payouts where reference = $1", [reference]);
    id = row?.provider_transaction_id ?? null;
  }
  let p = id ? await bachs().payouts.get(id) : null;
  if (!p) {
    for await (const x of bachs().payouts.listAll()) {
      if (x.reference === reference) { p = x; break; }
    }
  }
  if (!p) return null;
  return { status: payoutState(p.status), id: p.id, fee: p.fee != null ? Number(p.fee) : null, message: p.failure_reason ?? null };
}

/** Re-check a payout whose result we're unsure of. Unknown at Bachs yet: keep it "processing" (money stays reserved). */
export async function operationStatus(reference: string): Promise<PayoutState> {
  return (await payoutDetail(reference))?.status ?? "processing";
}

/* ------------------------------------------------------------------ */
/* 5. Setup check                                                     */
/* ------------------------------------------------------------------ */

/** Harmless read-only calls, so you can see that the key works and which currency balances exist. */
export async function bachsPing() {
  const mode = bachsMode();
  if (mode === "mock") return { mode, ok: false, detail: "BACHS_API_KEY is not set." };
  try {
    const [balances, banks] = await Promise.all([bachs().balances.get(), bachs().banks.list({ country: "NG" })]);
    return {
      mode,
      ok: true,
      detail: "Connected to Bachs.",
      balances: balances.balances.map((b) => ({ currency: b.currency, available: b.available_balance, pending: b.pending_balance })),
      ngnBankCount: banks.banks.length,
      webhookSecretSet: Boolean(process.env.BACHS_WEBHOOK_SECRET),
    };
  } catch (e) {
    return { mode, ok: false, detail: (e as Error).message.slice(0, 300) };
  }
}