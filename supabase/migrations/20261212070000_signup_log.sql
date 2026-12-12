-- Rate limit for the new-account function (only the server function touches this table).
create table public.signup_log (
  ip_hash text not null,
  at timestamptz not null default now()
);
create index signup_log_ip_at on public.signup_log(ip_hash, at);
alter table public.signup_log enable row level security;
revoke all on public.signup_log from anon, authenticated;
