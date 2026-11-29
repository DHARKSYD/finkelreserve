# Finkel Reserve — Deployment Guide

Everything needed to take this repository from zero to a live, working store: environment setup,
database migration, seeding, local development, production build, and Cloudflare deployment —
plus a consolidated checklist for verifying it actually works, since nothing in this project has
been run against a live Supabase project or a live Paystack account from any environment this was
built in.

Read this top to bottom the first time; after that, use it as a reference.

---

## 0. Prerequisites

- **Node.js 20.6+** (needed for `--env-file`, used by the seed script)
- A [Supabase](https://supabase.com) account — free tier is enough to start
- A [Cloudflare](https://cloudflare.com) account (Workers, free tier is enough to start)
- Optional: a [Paystack](https://paystack.com) account, if you want online payment in addition to
  pay-on-delivery
- The [Supabase CLI](https://supabase.com/docs/guides/cli): `npm install -g supabase` (or use
  `npx supabase` everywhere below without installing it globally)

---

## 1. Install and configure

```bash
npm ci
cp .env.example .env
```

On PowerShell, use `Copy-Item .env.example .env` for the second command. Open `.env` and fill in
the Supabase URL, publishable key and service-role key from the next step. The `VITE_` Supabase
values are the public browser configuration and must match their non-prefixed counterparts. Never
put the service-role key in a `VITE_` variable. Paystack, email, SMS and WhatsApp settings are
optional.

---

## 2. Create and configure your Supabase project

1. **Create a project** at [supabase.com/dashboard](https://supabase.com/dashboard/projects).
2. **Get your keys**: Project Settings → API. Set these in `.env`:
   - `SUPABASE_URL` and `VITE_SUPABASE_URL` — the Project URL (same value, both variables)
   - `SUPABASE_PUBLISHABLE_KEY` and `VITE_SUPABASE_PUBLISHABLE_KEY` — the project's publishable
     key (same value, both variables; older projects may label this the `anon` key)
   - `SUPABASE_SERVICE_ROLE_KEY` — the `service_role` key. **This one has no `VITE_` twin, on
     purpose** — it bypasses Row Level Security entirely and must never reach the browser. Never
     put this value in a `VITE_`-prefixed variable.
3. **Link the CLI to your project**:
   ```bash
   npx supabase login
   npx supabase link --project-ref your-project-ref
   ```
   (Your project ref is in the dashboard URL: `supabase.com/dashboard/project/<this-part>`.)

---

## 3. Run the database migrations

The timestamped migrations in `supabase/migrations/` are applied in filename order (alphabetical
order is chronological order). Together they build up the entire
schema — every table, every RLS policy, every Postgres function this app relies on — from a fresh
project to the current, full feature set (catalog/variants, checkout, payments/refunds,
promotions, shipping, returns, admin platform + audit log, inventory import, store settings,
customer accounts + addresses + deletion, product customization).

**For a production database, take or verify a current backup first. Then inspect the linked
project and pending migrations before applying anything:**

```bash
npx supabase migration list --linked
npx supabase db push --linked
```

This applies pending migrations in order; it tracks which ones have already been applied. Review
the CLI output and confirm the linked project is the intended production database before
proceeding. Do not apply the same files manually in the SQL Editor and then run `db push` without
reconciling migration history.

**A note on migration failures**: a few migrations look up foreign-key constraint names at runtime
instead of assuming them, but that does not make partially applied migrations safe to blindly
retry. Read the error, inspect the database state and migration history, and resolve the cause
before continuing.

**Fresh project only**: if you choose to use the SQL Editor instead, apply every migration in
filename order and verify the schema and RLS policies afterward. Never use this shortcut on an
existing database or when migration history is unclear.

---

## 4. Regenerate TypeScript types

The migrations create real tables, but the app's committed `src/integrations/supabase/types.ts`
was generated against an earlier schema — several recent tables and columns aren't in it yet (each
site that works around this is commented `// documented types.ts gap` in the code, so they're easy
to find). Regenerate it against your actual live schema:

```bash
npx supabase gen types typescript --linked > src/integrations/supabase/types.ts
```

In Windows PowerShell, use
`npx supabase gen types typescript --linked | Set-Content -Encoding utf8 src/integrations/supabase/types.ts`
to avoid legacy shell redirection encoding the file as UTF-16.

This is optional for the app to _run_ (every gap has a documented, working type-cast fallback) but
recommended — it gives you real autocomplete and type-checking on every table going forward, and
is a good one-time cleanup: once regenerated, you can grep for `documented types.ts gap` and
simplify those spots to use the real generated types directly.

---

## 5. Populate the catalog

The starter catalog contains illustrative producers, placeholder prices and stock photography.
**Do not seed it into production as-is.** The seed script upserts by slug and will overwrite
existing rows with matching starter slugs if run again.

For local development or a disposable demo database only:

```bash
npm run db:seed
```

This upserts sample products and creates/updates the `FINKEL10` first-order coupon. If you use a
different production catalog, add real products through the admin UI or import them as inactive
drafts with `scripts/import-catalog.mjs` (dry-run first, then `--commit` after reviewing the
preview). Create the `FINKEL10` coupon in Admin → Promotions only if you intend to honor the code
advertised on the homepage.

Before launch, verify product sourcing, prices, bottle/box stock, delivery zones and product
photography in the production admin.

---

## 6. Create your first admin account

There's no self-service way to become the first admin — by design, only an existing admin can
grant the role, so the very first one has to be set directly in the database:

1. Sign up once through the running app's `/auth` page (see step 9 to get it running locally
   first if you haven't yet).
2. In the Supabase SQL Editor, run:
   ```sql
   insert into public.user_roles (user_id, role)
   select id, 'admin' from auth.users where email = 'you@example.com';
   ```
3. Sign out and back in (or just refresh) — `/admin` should now be reachable, and you can promote
   further admins the same way you'd do anything else in the admin UI from here.

---

## 6a. Create the super admin (the owner account)

A super admin can see how every other admin is doing and can add, suspend or remove admins from
**Admin, Team**. Nobody can become a super admin through the app. It is set once, directly in the
database, for the owner account:

1. Run both super admin migrations first (`20261116100000_super_admin_role`, then
   `20261116110000_super_admin_team_management`). If you paste them into the SQL Editor, run them
   one at a time: a new role value cannot be used in the same transaction that adds it.
2. In the Supabase SQL Editor, run (change the email):
   ```sql
   insert into public.user_roles (user_id, role)
   select id, 'admin' from auth.users where email = 'owner@example.com'
   on conflict (user_id, role) do nothing;
   insert into public.user_roles (user_id, role)
   select id, 'super_admin' from auth.users where email = 'owner@example.com'
   on conflict (user_id, role) do nothing;
   ```
   A super admin must also hold the `admin` role, which is why there are two rows.
3. Sign out and back in. **Team** now appears in the admin menu.

Good to know:

- After the second migration nobody can change roles through the API, not even other admins.
  Admins are added, suspended and removed only from the Team page (super admins only) or in the
  SQL Editor.
- Super admins cannot be suspended or removed from the Team page, and the last super admin cannot
  be removed at all. To hand over ownership, add the new super admin first, then remove the old one.
- The Team numbers come from the audit trail plus the refund and stock records. Price edits are not
  in the audit trail today, so they are not flagged.
- Run the two audit trail migrations as well (`20261116120000_attribute_server_order_changes`, then
  `20261116130000_lock_down_audit_log_writes`). The first makes order status changes made from the
  Orders screen count towards the admin who made them (without it, "Orders handled" stays close to
  zero). The second stops anyone forging audit entries. It does not affect the server or the
  database triggers. A script of your own that writes to `activity_log` with a user key, rather
  than the service key, would stop working.

---

## 6b. Order alerts for admins

Admins are told by email, and optionally by text, when an order is placed (pay on delivery) or paid
(online). It uses the SendGrid and Twilio settings you already have for customer messages, so the only
new step is the database one:

1. Run `20261123100000_admin_order_alerts` and then `20261123110000_admin_alerts_whatsapp` (two private
   tables, a function, and the WhatsApp option).
2. Make sure email is configured (`SENDGRID_API_KEY`, `NOTIFY_FROM_EMAIL`). Text alerts also need
   `NOTIFY_SMS_ENABLED=true` and your Twilio settings, and Twilio's Nigeria rules apply (see the README).
   WhatsApp alerts need `NOTIFY_WHATSAPP_ENABLED=true`, `TWILIO_WHATSAPP_FROM` and, in production, an
   approved template in `TWILIO_WHATSAPP_CONTENT_SID`. The README has the exact template text.
3. Deploy. Every active admin starts getting **email** alerts straight away, to the address they sign in
   with. Each admin can switch email off, add a mobile number and turn on texts in **Admin, Settings,
   Order alerts**, and send themselves a test from the same card.

Good to know:

- Only admins get alerts. A suspended or removed admin stops receiving them at once.
- Unpaid online checkouts do not trigger an alert, only confirmed payments do.
- If SendGrid or Twilio is down, the customer's order is never affected. The failure is recorded in
  `admin_alert_log` and retried the next time that order's payment is confirmed.

---

## 7. (Optional) Paystack

Skip this if pay-on-delivery is enough for now — it works with zero extra setup, and everything
else in the app functions normally without Paystack configured.

1. Get a **test secret key**: [Paystack dashboard](https://dashboard.paystack.com) → Settings →
   API Keys & Webhooks. Put it in `.env` as `PAYSTACK_SECRET_KEY`.
2. **Add a webhook**, same settings page, pointing at
   `https://your-deployed-domain.com/api/paystack-webhook`. This confirms payment even if the
   customer closes the tab before returning — the order-confirmation page also double-checks
   directly with Paystack when they do return, so payments still confirm even before the webhook
   is set up.
3. **Refunds** use the same webhook URL. Paystack sends `refund.pending`, `refund.processing`,
   `refund.needs-attention`, `refund.processed` and `refund.failed` to it automatically — there is
   nothing extra to subscribe to. A refund the customer paid for by bank transfer or USSD can come
   back as *needs attention* (Paystack has no card to return the money to); the admin then enters
   a bank account for the customer on the return in Admin → Returns. Once Paystack marks a refund
   *processed* the return completes by itself; the money can still take up to 10 business days to
   reach the customer.
4. Test with [Paystack's test cards](https://paystack.com/docs/payments/test-payments/) before
   going live. Swap in the live secret key only once you've verified the full flow — see the
   checklist below.

---

## 8. (Optional) Google and Apple sign-in

The sign-in and sign-up pages show **Continue with Google** and **Continue with Apple** buttons.
They only work once the provider is switched on in Supabase; until then, tapping one shows
"… sign-in isn't available yet. Please use your email for now." Email/password (including
forgot/reset password) works on its own either way.

**Always (both providers):** Supabase Dashboard → Authentication → URL Configuration →
**Redirect URLs** → add `https://your-domain.com/**` (and `http://localhost:3000/**` for local
work). People return to `/auth` after the provider, and it sends them home.

**Google** — Supabase → Authentication → Providers → Google, which shows the callback URL to
copy (`https://<project-ref>.supabase.co/auth/v1/callback`). In
[Google Cloud Console](https://console.cloud.google.com/apis/credentials) create an *OAuth client
ID* (type **Web application**), add that callback under *Authorized redirect URIs*, then paste the
client ID and secret back into Supabase.

**Apple** — needs a paid Apple Developer Program membership. In the Apple Developer portal create
an *App ID*, a *Services ID* (this is the "client ID"; enable Sign in with Apple and add your
domain plus the same Supabase callback URL), and a *Key* (download the `.p8` once). Supabase →
Providers → Apple asks for the Services ID and a client secret generated from the key; Supabase's
docs have the generator. **Apple client secrets expire after 6 months** — put a reminder in your
calendar to regenerate it, or Apple sign-in will silently stop working.

**Hide a button you haven't set up:** set `VITE_AUTH_PROVIDERS` at build time to the ones you want
(`google`, `apple`, `google,apple`, or empty for neither). Unset = both.

Customers who sign in with a provider are 18+-confirmed by the notice under the buttons; their
name and photo come from the provider when it shares them (Apple often shares the name only once).

Other build-time variable added with the mobile bottom bar: `VITE_WHATSAPP_NUMBER` (digits only,
e.g. `2348012345678`) powers the WhatsApp card on the Contact page and the desktop chat button.
Without it the site simply shows email instead — it never links to a made-up number.

---

## 9. Configure production URLs and run locally

For production, configure the Supabase Auth **Site URL** and allowed redirect URLs to include your
real HTTPS domain. Set `SITE_URL` to that origin and set `VITE_SITE_URL` to the same origin before
the production build. `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_SITE_URL` and
`VITE_WHATSAPP_NUMBER` are build-time client settings; changing them requires a new build and
deployment. Do not put secrets in any `VITE_` variable.

For local development, keep the `.env.example` defaults for the local site URL, fill in your
Supabase values, and run:

```bash
npm run dev
```

Open http://localhost:3000. The database migrations must be applied first; seed sample data only
if this is a development/demo project.

---

## 10. Build and deploy

```bash
npm run build
```

This produces `.output/server/`, ready for Cloudflare Workers, with its own generated
`wrangler.json`. On memory-constrained machines, this project may need a larger Node.js heap
during bundling. If `npm run build` fails with a heap-out-of-memory error, use:

```bash
$env:NODE_OPTIONS = "--max-old-space-size=3200"
npm run build
```

Set the four build-time client variables in `.env` (or your CI build environment) before building:
`VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`, `VITE_SITE_URL`, and, if needed,
`VITE_WHATSAPP_NUMBER`. The server-only values are configured on the Worker at runtime and are
not baked into the client bundle.

**Deploy** (after configuring Worker runtime variables/secrets in Cloudflare):

```bash
npx nitro deploy --prebuilt
```

This prompts for a Cloudflare login on first run. If you'd rather use Wrangler directly:
`cd .output/server && npx wrangler deploy`.

Set the server-side values in the Cloudflare Worker settings (Dashboard → Worker → Settings →
Variables and Secrets, or Wrangler). Do not set the `VITE_` values as Worker secrets; those are
only used at build time. Required runtime settings:

```bash
npx wrangler secret put SUPABASE_URL
npx wrangler secret put SUPABASE_PUBLISHABLE_KEY
npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
```

Also configure `SITE_URL` as a Worker variable. Add `PAYSTACK_SECRET_KEY` only when online
payments are enabled. For order emails, set `SENDGRID_API_KEY` and `NOTIFY_FROM_EMAIL`; optionally
set `NOTIFY_FROM_NAME` and `NOTIFY_REPLY_TO`. SMS is disabled by default: read the restrictions in
README.md before enabling it, then set `NOTIFY_SMS_ENABLED=true` and the required Twilio
credentials. `wrangler secret put NAME` prompts for the secret value; never put it in a command
argument or commit it.

After deployment, confirm the Worker is healthy, check Cloudflare logs, and complete the relevant
RLS, authentication, order, payment and notification checks below using test accounts and payment
credentials before switching to live payments.

The `VITE_`-prefixed variables don't need a separate Worker secret — they're baked into the
client bundle at build time, so they just need to be set in `.env` _before_ you run `npm run
build`.

---

## 11. Verification checklist

This consolidates the specific things flagged as "implemented but never run against a live
system" across every pass, organized by feature. Work through it once after your first deploy;
after that, the parts relevant to whatever you're changing are worth re-checking on any future
schema change.

### RLS — the actual security boundary, not just the UI

- [ ] Signed out / anon: can read active products, reviews, active shipping zones, active
      customization types, store settings — nothing else.
- [ ] As customer A, confirm you cannot read customer B's profile, orders, addresses, returns, or
      wishlist (profiles specifically: direct REST call for another user's row should return
      nothing or an error, not their phone number — this was a real bug found and fixed in an
      earlier pass, worth re-confirming after any RLS-touching change).
- [ ] As a non-admin, confirm every `/admin/*` route and every admin-only table write is actually
      rejected server-side, not just hidden from the nav.

### Checkout / payments

- [ ] Place one order pay-on-delivery, one via Paystack test card, confirm both land correctly in
      `/admin/orders` with the right `payment_status`.
- [ ] Confirm the Paystack webhook fires and updates the order (check Paystack's dashboard →
      webhook delivery log after a test payment).
- [ ] Try submitting checkout with a tampered price or a nonexistent size/color for a real product
      — should be rejected server-side, not silently accepted.

### Product customization

- [ ] Add a customized item (name + number + a patch) to cart, reload the page, confirm it's
      still there with the right price.
- [ ] Complete an order with that item, confirm the full customization breakdown (not just a flat
      fee) shows correctly on both the customer confirmation page and `/admin/orders`.
- [ ] Try to approve a return containing that item without checking the override box in
      `/admin/returns` — should be rejected; check it — should succeed.

### Account lifecycle

- [ ] Full signup → email confirm (if enabled) → sign in → sign out cycle.
- [ ] Forgot password → check inbox for the reset link → set new password → sign in with it.
- [ ] Create a test account with no orders, delete it — confirm it's actually gone from Auth
      (Supabase dashboard → Authentication → Users), and that any orders it _did_ place (test
      this with a second account that has one) still show up correctly in `/admin/orders` with
      `user_id` null but customer name/email/phone intact.

### Inventory / returns / refunds

- [ ] Upload a test Excel/CSV via `/admin/inventory` import, confirm the preview and commit both
      behave as expected.
- [ ] Request a return as a customer, move it through the full admin status pipeline
      (`requested → under_review → approved → item_received → refund_initiated → completed`),
      confirm a real refund attempt reaches Paystack for a card-paid order.

### General

- [ ] `sitemap.xml` and `robots.txt` resolve correctly on your actual deployed domain (not
      `localhost` or the fallback `finkelreserve.com` — confirms `SITE_URL` is set correctly).
- [ ] Spot-check the storefront on an actual phone, not just a resized browser window — mobile
      layout was reviewed carefully at the code level throughout, but nothing in this project has
      been checked on a real device from any environment it was built in.

---

## Troubleshooting

**`npm run build` runs out of memory** — see step 10 above (`NODE_OPTIONS=--max-old-space-size`).

**A migration fails partway through** — read the actual error; several later migrations look up
constraint names dynamically rather than assuming them specifically to avoid this, but a genuinely
broken prior state (e.g., a migration applied out of order by hand via the SQL editor) can still
cause one. `npx supabase migration list --linked` shows exactly what your project thinks is
applied.

**Checkout/admin pages show errors mentioning a missing column** — you're running against a
Supabase project that hasn't had the full migration set applied yet, or `types.ts` is stale enough
that a code path isn't hitting its fallback correctly. Re-run step 3, then step 4.

**A newly created admin can't reach `/admin`** — sign out and back in (or hard-refresh) so the
client picks up the new role from a fresh session; the role check happens on the current session's
claims, not live on every request.

**If you ever add a new server function file under `src/lib/actions/`**: keep each file's
_client-imported_ exports limited to `createServerFn(...)` results (plus types). A file that
exports a plain function alongside a `createServerFn` — where client code imports that
`createServerFn` directly — can leak the plain function's server-only code (including any
`supabaseAdmin`/service-role usage) into the client bundle, even though the actual secret _value_
still resolves to `undefined` there. This happened twice in this codebase (the original Paystack
webhook, and later `shipping.ts`/`coupons.ts`) before being fixed by splitting the plain,
`supabaseAdmin`-using logic into its own file that only other server-only files import. If you're
ever unsure whether something's leaking, the reliable check is grepping the actual built output,
not reasoning about it in the abstract:

```bash
npm run build
grep -rl "SUPABASE_SERVICE_ROLE_KEY\|supabaseAdmin\|service_role" .output/public/
```

Clean means nothing found.

---

## Updating an existing install (migrations)

New migrations in this update, applied in order by `supabase db push`:

| Migration | What it does | Touches data? |
| --- | --- | --- |
| `20261030100000_fix_anon_catalog_reads` | Logged-out visitors (and a page refresh) could not read products — see the file's header. | No — replaces one function, adds a grant. |
| `20261030110000_profile_names_and_social_signup` | First/last name columns, social-sign-up aware new-user trigger. | Adds columns; fills first/last name only where an existing display name has two or more words. |
| `20261030120000_paystack_refund_sync` | Refund webhook matching by transaction, auto-complete returns, customer refund status. | No — replaces/adds functions only. |
| `20261116100000_super_admin_role` | Adds the `super_admin` role value. | No. |
| `20261116110000_super_admin_team_management` | Team register, guard rails and the Team screens' functions. Removes the API's ability to write roles (only super admin functions can). See section 6a. | Adds a table and fills it from the current admins. |
| `20261116120000_attribute_server_order_changes` | Records which admin changed an order when a server function made the change, so the Team screens can credit it. Replaces one trigger function. | No. |
| `20261116130000_lock_down_audit_log_writes` | Signed-in users can no longer write audit entries through the API (they could forge them). The server and the database triggers are unaffected. | No. |
| `20261123100000_admin_order_alerts` | Each admin's order alert settings, a private alert log, and the list of who to alert. See section 6b. | No. Adds two private tables and a function. |
| `20261123110000_admin_alerts_whatsapp` | Adds WhatsApp as a third alert channel (a switch per admin, and the log accepts it). Replaces the recipients function. See section 6b. | No. |

All of these are safe to run more than once and none deletes data. Run the super admin
migrations one at a time, in order. Take a database backup first
(Supabase → Database → Backups) as you would for any production change.

**Admin access:** the public site no longer links to the admin area, and `/admin` is not listed in
`robots.txt`. Go to `/admin` directly (bookmark it); it is still protected by sign-in and the admin
role, and tells search engines not to index it.
