-- Admin order alerts: tell every admin, by email or SMS, when an order needs attention.
--
-- WHEN AN ALERT GOES OUT (decided in the server code, see order-alerts-server.ts)
--   Pay-on-delivery order: the moment it is placed.
--   Online-payment order: the moment the payment is confirmed. An unpaid checkout is not an
--   order yet, so it does not wake anyone up.
--
-- WHO GETS IT
--   Every active admin (everyone who holds the admin role, so a suspended or removed admin stops
--   receiving alerts on their own). Email goes to the address they sign in with and is ON unless
--   they switch it off. SMS is OFF until they add a Nigerian mobile number and turn it on.
--   Each admin manages their own choice in Admin, Settings.
--
-- THE TABLES ARE PRIVATE
--   Phone numbers and the alert log are only ever read and written by the server (service key).
--   RLS is on with no policies and the API roles have no privileges, so the browser cannot touch
--   them. The settings screen goes through server functions that check the caller is an admin.
--
-- Safe to run more than once.

-- ---------------------------------------------------------------------------------------------
-- 1. Each admin's own choices
-- ---------------------------------------------------------------------------------------------

create table if not exists public.admin_alert_prefs (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email_enabled boolean not null default true,
  sms_enabled boolean not null default false,
  -- Stored in international form (+234...), the way src/lib/phone.ts normalises it.
  phone text,
  -- Throttles the "send me a test" button.
  last_test_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint admin_alert_prefs_phone_format
    check (phone is null or phone ~ '^\+234[789][01][0-9]{8}$'),
  constraint admin_alert_prefs_sms_needs_phone
    check (not sms_enabled or phone is not null)
);

alter table public.admin_alert_prefs enable row level security;
revoke all on public.admin_alert_prefs from anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 2. What was sent, to whom, and whether it worked
-- ---------------------------------------------------------------------------------------------

create table if not exists public.admin_alert_log (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  channel text not null check (channel in ('email', 'sms')),
  recipient text not null,
  provider text not null,
  status text not null default 'pending' check (status in ('pending', 'sent', 'failed', 'skipped')),
  provider_message_id text,
  error text,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  -- One alert per order, channel and recipient. The payment webhook and the verify-on-return
  -- page can both fire for one payment, and only the first one gets to send.
  constraint admin_alert_log_once unique (order_id, channel, recipient)
);

create index if not exists admin_alert_log_order_idx on public.admin_alert_log (order_id);

alter table public.admin_alert_log enable row level security;
revoke all on public.admin_alert_log from anon, authenticated;

-- ---------------------------------------------------------------------------------------------
-- 3. Who should be told right now
-- ---------------------------------------------------------------------------------------------

-- One row per active admin, with their preferences (defaults for anyone who never opened the
-- settings: email on, SMS off). Only addresses that have been confirmed are used.
create or replace function public.admin_alert_recipients()
returns table (
  user_id uuid,
  email text,
  phone text,
  email_enabled boolean,
  sms_enabled boolean
)
language sql
stable
security definer
set search_path = public
as $$
  select
    r.user_id,
    u.email::text,
    p.phone,
    coalesce(p.email_enabled, true),
    coalesce(p.sms_enabled, false)
  from (select distinct ur.user_id from public.user_roles ur where ur.role = 'admin') r
  join auth.users u on u.id = r.user_id
  left join public.admin_alert_prefs p on p.user_id = r.user_id
  where u.email is not null
    and u.email_confirmed_at is not null
$$;

-- Server only: it lists every admin's email address and phone number.
revoke execute on function public.admin_alert_recipients() from public, anon, authenticated;
grant execute on function public.admin_alert_recipients() to service_role;
