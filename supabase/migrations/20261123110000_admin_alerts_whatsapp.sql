-- Admin order alerts, part 2: WhatsApp as a third channel next to email and SMS.
--
-- Same rules as the other channels: each admin opts in for themselves (off by default), it uses
-- the mobile number they already saved for texts, and a person who is no longer an admin stops
-- receiving it. Safe to run more than once.

alter table public.admin_alert_prefs
  add column if not exists whatsapp_enabled boolean not null default false;

alter table public.admin_alert_prefs
  drop constraint if exists admin_alert_prefs_whatsapp_needs_phone;
alter table public.admin_alert_prefs
  add constraint admin_alert_prefs_whatsapp_needs_phone
  check (not whatsapp_enabled or phone is not null);

-- The log now records WhatsApp sends too.
alter table public.admin_alert_log
  drop constraint if exists admin_alert_log_channel_check;
alter table public.admin_alert_log
  add constraint admin_alert_log_channel_check
  check (channel in ('email', 'sms', 'whatsapp'));

-- A function cannot change its result columns in place, so replace it.
drop function if exists public.admin_alert_recipients();

create function public.admin_alert_recipients()
returns table (
  user_id uuid,
  email text,
  phone text,
  email_enabled boolean,
  sms_enabled boolean,
  whatsapp_enabled boolean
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
    coalesce(p.sms_enabled, false),
    coalesce(p.whatsapp_enabled, false)
  from (select distinct ur.user_id from public.user_roles ur where ur.role = 'admin') r
  join auth.users u on u.id = r.user_id
  left join public.admin_alert_prefs p on p.user_id = r.user_id
  where u.email is not null
    and u.email_confirmed_at is not null
$$;

-- Server only: it lists every admin's email address and phone number.
revoke execute on function public.admin_alert_recipients() from public, anon, authenticated;
grant execute on function public.admin_alert_recipients() to service_role;
