# Kolekt

**Group payments, minus the wahala.** Collect dues, levies and contributions with one link. Every payment is verified with **Bachs** and matched to the right person. No screenshots, no spreadsheets.

Built for the **Cleva x Tether Future of Payments Hackathon** · Made in Akwa Ibom.

---

## How it works

1. **Create.** An organiser (course rep, treasurer, event planner) signs up and creates a collection in four steps: details, fixed or flexible amount, the information contributors must give (name, matric number, phone…), then preview and publish.
2. **Share.** Kolekt gives the collection a public link and QR code, ready for WhatsApp.
3. **Pay.** A contributor opens the link, fills in the details and pays on their own secure **Bachs checkout** (bank transfer by default). No account, no app.
4. **Verify.** When the money lands, Bachs notifies Kolekt. Kolekt checks the webhook's signature, re-reads the payment from Bachs, and only then marks it paid. The contributor gets a receipt; the organiser sees the name, amount and time on their dashboard immediately.
5. **Withdraw.** The organiser saves a bank account (Bachs confirms the account name) and withdraws what they've collected straight to it.

## Bachs integration

Kolekt uses the official `@bachs/sdk` for everything. All of it lives in `lib/server/bachs.ts`.

| Bachs resource | Used for |
|---|---|
| Checkout sessions | Receiving contributions: a hosted checkout per payment, created with our own reference |
| Banks, account resolution | Bank list and the account-holder name check |
| Payout destinations, payouts | Paying organisers and refunding contributors |
| Balances | Health check at `/api/bachs-check` |

### Receiving money

```
Contributor submits the form
  └─▶ Kolekt creates a pending transaction with an unguessable reference (KLK-…)
  └─▶ Bachs checkout session created        ◀── hosted checkout URL
Contributor pays on Bachs, then returns to /pay/:ref

Bachs ──▶ POST /api/webhooks/bachs
           1. Check the signature on the raw body   forged or stale events are rejected (401)
           2. De-duplicate on the event id          Bachs retries; money is counted once
           3. Re-read the checkout from Bachs       count it only if the charge succeeded for the exact NGN amount
           4. Lock the row and settle exactly once; flag a second payment from the same person

The payment page polls /api/pay/:ref/status. If a webhook is ever lost,
the poll re-checks Bachs directly, so nobody is stuck on "waiting".
```

### Paying out

```
Organiser picks a bank and types an account number
  └─▶ Bachs resolves the account holder's name
  └─▶ organiser confirms with their password  the server re-checks the account, then saves it

Organiser withdraws from a collection
  └─▶ amount reserved under a row lock       can never pay out more than was collected, even with two tabs
  └─▶ Bachs payout to the saved destination
Bachs ──▶ POST /api/webhooks/bachs            payout re-read from Bachs; status set to Paid or Failed
       (or "Check" in the app)
```

**Tested safety behaviour**

| Scenario | Result |
|---|---|
| Webhook with a forged or stale signature | Rejected with 401; the payment stays pending |
| Same webhook delivered twice | Acknowledged both times, counted once |
| Same student tries to pay a fixed collection again after paying in full (even typing `csc 2021 014` vs `CSC/2021/014`) | Refused at checkout ("already paid the full amount") |
| Two open payment requests from the same student both get paid | The extra payment is flagged "Paid twice" for the organiser |
| Part payment larger than the student's remaining balance | Refused ("You have ₦3,500 left to pay") |
| Refunding more than a payment, more than what's left in the collection, or with the wrong password | Refused |
| "Check my payment" hammered with guesses | Limited to 20 checks per 10 minutes per visitor; names are shortened ("Blessing E.") |
| Deleting a collection that has received money | Refused; it can only be closed, so no payment record is lost |
| Browser lands on a success page | Never marks anything paid; only server-side verification does |
| Receipt or payment page for an unknown reference | 404 |
| Withdrawing more than the collection's balance | Refused |
| Saving a payout account with the wrong password, or an account Bachs can't resolve | Refused |
| Underpaid payment | Not counted; stays pending for review |
| `checkout.expired` event, then a payment completes | Still counted; expiry never closes a payment |
| Class list with a header row, serial numbers or a repeated person | Header and numbers ignored; the repeat is skipped |

## Features

**Organisers**
- Real accounts: sign up, log in, log out. Passwords are hashed with scrypt; sessions are random tokens in httpOnly cookies (only a SHA-256 of each token is stored).
- Dashboard with total collected, this week's total and active collections; notifications for new payments.
- Fixed or flexible collections, with optional minimum, target, deadline and "allow above target".
- **Part payments** on fixed collections: people pay in instalments, Kolekt tracks each person's balance, caps each payment at what they still owe, and shows "Paid so far / Balance" on every receipt.
- Contributor fields (matric number, department, level, or your own), each **required or optional**. Level is a dropdown and Department suggests common department names.
- **Contributors page:** one row per person (paid, part paid, not paid from the class list) with filters, search, a profile with every payment and receipt, a WhatsApp reminder showing their balance, and **Excel (.xlsx) or CSV export**.
- Collection overview: total collected, unique contributors, fully/part paid and outstanding balance. Dashboard totals include unique contributors and what's still owed.
- **Notifications page** for verified payments, possible repeat payments and withdrawals (paid, processing or failed), with unread markers.
- Delete a collection before anyone has paid (afterwards it can only be closed).
- **Refunds through Bachs:** refund a repeat payment or an overpayment straight to the contributor's bank account from their profile. Bachs confirms the account holder's name first, the organiser's password is required, and balances, receipts and notifications update.
- Collection page with every verified contribution, receipts, **CSV export**, WhatsApp sharing, a **QR code**, edit, close and reopen.
- **Class list (paid / unpaid):** paste or upload a list of names, matric numbers and phone numbers. Kolekt ticks people off as Bachs confirms each payment, matching by ID even when it's typed differently (`csc 2021 014` vs `CSC/2021/014`) and falling back to the name. Unpaid, Paid and "Not on list" tabs, with search.
- **WhatsApp reminders:** one tap creates a group message listing who still owes, with the link and deadline. People with a phone number on the list get their own "Remind" button.
- **Live public progress:** the payment page shows "X of Y have paid" and recent contributors (first name and last initial, never amounts), and refreshes by itself. Organisers can hide the names.
- **Payouts:** a Bachs-verified bank account (password required to change it) and one-tap withdrawals with a payout history.
- Reports across all collections, including what's been paid out.

**Contributors**
- No account and no app: name and details, then pay.
- Pay on Bachs' secure hosted checkout, then come straight back.
- The page confirms the payment by itself, then shows a **verified receipt** (IDs and contact details partly hidden).
- **Check my payment:** type the matric number (or phone/email) you paid with to see what's been received, your balance, refunds and your receipts, or reopen a payment that's still waiting.

## Getting started

Requires **Node.js 22+** (needed by the Bachs SDK).

```bash
npm install
npm run dev        # http://localhost:3000
```

Data is stored in a built-in database in `./.data` (delete the folder to start fresh) unless `DATABASE_URL` is set.

## Connecting to Bachs (sandbox)

Without a Bachs key, the app runs but **payments are switched off**.

1. Get a Bachs **sandbox API key** (`sk_sandbox_...`) and a **webhook signing secret** from the Bachs dashboard.
2. Make the app reachable from the internet (deploy it, or run `ngrok http 3000`). Bachs rejects localhost redirect and webhook URLs.
3. Copy `.env.example` to `.env.local` and fill in:
   ```env
   BACHS_API_KEY=sk_sandbox_...
   BACHS_WEBHOOK_SECRET=...
   APP_URL=https://your-public-url
   ```
4. In the Bachs dashboard, add the webhook `${APP_URL}/api/webhooks/bachs` and subscribe it to `checkout.completed`, `collection.succeeded`, `collection.failed`, `checkout.expired` and the payout result events.
5. Log in, then open `/api/bachs-check`. It tests the key and shows your Bachs balances. **You need an NGN balance** for NGN withdrawals and refunds to work.
6. Going live is a key swap (`sk_live_...`).

Notes:

- A payment counts only when Bachs itself says the charge is `succeeded` for the exact NGN amount. The webhook only triggers that check; the redirect back to Kolekt never counts as proof. Underpaid and overpaid payments stay unpaid for you to review in Bachs.
- `checkout.expired` and `collection.failed` are not final (Bachs can still complete a payment after expiry), so Kolekt never closes a payment from them.
- The saved bank value is a Bachs bank **code**. Bachs has no per-contributor account number: each contributor gets their own checkout instead.
- Payouts are not escrow: Bachs pays out of your own NGN balance.
- Receipts for older payments made through a previous provider still display correctly.

## Deploying (Supabase + Vercel)

1. **Supabase:** create a project and copy the **Transaction pooler** connection string (port 6543). Optionally run [`supabase/schema.sql`](supabase/schema.sql) in the SQL editor; the app also creates the tables on start.
2. **Vercel:** import the repository and add the variables from [`.env.example`](.env.example). `DATABASE_URL` is required on Vercel, because the built-in database can't persist on serverless hosting.

## Project structure

```
app/
├── page.tsx                      landing page (components/landing/)
├── (auth)/login, signup          real authentication (app/actions/auth.ts)
├── (app)/                        organiser screens: dashboard, collections (+ contributors), notifications, reports, profile
├── (flow)/collections/create/…   4-step create wizard → publish (app/actions/collections.ts)
├── (public)/c/[slug]/            public collection page → checkout (app/actions/checkout.ts)
├── pay/[reference]/              Bachs checkout link + live payment status
├── receipt/[reference]/          verified receipt
└── api/
    ├── webhooks/bachs/           Bachs payment and payout webhook endpoint
    ├── bachs-check/              login-only health check: key, balances, webhook URL
    ├── pay/[reference]/status/   payment status polling (re-checks Bachs if needed)
    ├── collections/[id]/report/  CSV and Excel exports (payments or contributors)
    └── auth/signout/             clears the session
lib/
├── server/                       server-only: db, schema, auth, bachs, payments, payouts, collections
├── create-collection.tsx         client state: wizard draft (browser) + organiser data (from the server)
└── data.ts                       shared types and formatters
middleware.ts                     sends signed-out visitors to /login
```

Tech: Next.js 15 (App Router, server actions), TypeScript, Tailwind CSS, PostgreSQL (Supabase, or embedded PGlite locally), `zod`, `qrcode`, lucide-react.

## Roadmap

- Scheduled reminders (SMS and WhatsApp Business API)
- Email verification and password reset
