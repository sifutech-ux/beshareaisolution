# Account-bound Stripe access: Copilot and AI Marketing

The former payment links create unbound subscriptions. They remain the manual
review path while automatic billing is off; never match or grant them by email,
return URL, receipt screenshot, or payment-link completion alone.

The first-party access page first identifies the signed-in BeShare account and
product. For enabled accounts it opens a server-created Stripe Checkout Session.
Signed webhooks resolve the account/product from the registered Stripe Customer,
then retrieve the current subscription, Checkout and paid invoice. The grant
requires a matching subscription, customer and recurring MYR price. Trialing,
zero-value invoices, and a failed first payment do not grant automatic access.
Renewals extend the verified paid-through period. Failed renewal does not extend
it. Effective cancellation caps the period. Existing manual free/paid/pending/
suspended decisions remain authoritative; untouched new pending and legacy
pending records can be automatically activated. Existing accounts already given
manual access need deliberate reconciliation before migration. No subscription
is created for accounts with an overriding admin decision.

## Release gates

- Staging: use an isolated database and sandbox Stripe account, restricted
  account allowlist, test key, matching two monthly test Price IDs and signed
  webhook endpoint. Set `BESHARE_BILLING_ENABLED=true`,
  `BESHARE_BILLING_AUTO_ACCESS=true`, and
  `BESHARE_BILLING_SANDBOX_AUTO_ACCESS=true` only in that isolated deployment.
  Marketing needs a `BESHARE_MARKETING_PRICE` and amount (default 6900);
  Copilot uses `BESHARE_COPILOT_PRICE` and amount (automatic mode default 4900).
  Configure `BESHARE_BILLING_RETURN_ORIGIN` to its approved HTTPS
  `https://staging.beshareaisolution.com` origin after verifying the separate
  `https://akaun-staging.beshareaisolution.com` account service and database.
  The sandbox refuses production Checkout redirects. Deploy the staging
  account service before the access page. Validate current approved
  prices and billing/tax treatment before enabling payment. Non-production
  never falls back to legacy live payment links, and only accepts a Test-mode
  Checkout Session URL. Production never routes into Test checkout.
  Existing early-access/introductory Copilot RM29 eligibility and subscribers
  remain separate from the RM49 normal plan; do not switch them implicitly.
- After the first successful sandbox checkout, verify access in the signed-in
  workspace and verify scheduled publishing respects the same grant. Check
  renewal failure and expiry, duplicate events, cancellation, disabled feature,
  two accounts/two products, and admin override. Production and the public 
  Hostinger website must not be pointed at a sandbox; use an approved staging
  origin for customer redirects and session tests.
- Live mode requires a separate live key/catalogue, production webhook delivery
  approval, `BESHARE_BILLING_LIVE_APPROVED=true` and explicit rollout approval.
  Existing payment-link subscribers do not migrate automatically. Confirm how
  refunds/disputes are handled before broad rollout; no new refund logic here.
- WhatsApp AI OS uses a separate tenant, WhatsApp setup requirement and billing
  flow. This change does not alter its checkout, usage or access.

## Verification evidence, 11 December 2026

Stripe Test mode issued and paid two synthetic hosted sessions using its test
card: normal Copilot MYR 49 and Marketing MYR 69. Each was reconciled from the
actual Stripe invoice into a private disposable SQLite database on the VPS.
The matching product opened only for its synthetic owner; duplicate processing
did not grant twice. Stripe issued URLs with /g/pay/ (the browser also supports
/c/pay/). No live pricing, checkout, account grant or data changed.
The redirect target on public staging still returned HTTP 404; inbound signed
webhook delivery into staging and full staging dashboard activation are not
verified. Direct reconciliation in this exercise was not webhook delivery.

## Read-only production cutover check, 11 December 2026

The Stripe Live Subscriptions All view showed no subscription records. The
standard monthly BeShare prices are Copilot MYR 49 and Marketing MYR 69; their
legacy Payment Links are still active. No RM29 plan or link appeared in the
active Live catalogue and Payment Links list reviewed. BeShare's product access
check found no paid Copilot or Marketing grants and no Stripe invoice references
in their access audit. Manual free or suspended access is not a subscription and
must remain untouched; these findings cannot rule out arrangements kept
outside BeShare and Stripe.

Keep RM29 Early Access on its separate eligibility route (first 50 paying
customers, 12 months while eligible/active). A user already approved for RM29
must not be pushed into RM49 standard checkout. No production switch was made.
Re-run the Stripe and access check just before any approved live activation,
because the old links are still active and a new subscription could arrive.

Production preflight: matching invoices must have paid Invoice Payments tied to
Stripe PaymentIntents, covering the invoice amount paid. Manual out-of-band
marks, external payment records, partial allocations and wrong-mode records
must not grant automatic access. This is distinct from handling later refunds,
disputes and credits, which remain a release decision.

## Billing after purchase

Each product has a separate Stripe Customer binding. Copilot’s portal cannot manage a Marketing subscription for the same BeShare login. The launch copy explicitly routes Marketing invoice, payment-method and renewal-cancellation requests to the existing payment support mailbox; do not describe this as self-service. Confirm ownership and an operational response route before switching public checkout. Before offering Marketing self-service, exercise one sandbox login with both plans, each correct portal customer and return URL, and cancellation of Marketing only without touching Copilot. Keep customer portal subscription price and quantity changes disabled unless separately designed and tested.

The restricted Live checkout credential does not have portal write access. Both
Live products use payment@beshareaisolution.com for invoice and cancellation
requests at launch; Copilot exposes this support link instead of a portal button.
