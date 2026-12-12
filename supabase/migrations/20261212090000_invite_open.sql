-- Lets a family member check whether their saved invite code can still be used,
-- so the app keeps showing the same code until it's used or about to expire.
create function public.invite_open(p_code text) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.invites
    where family_id = public.my_family() and code_hash = public.sha256_hex(upper(p_code))
      and used_at is null and expires_at > now() + interval '1 hour' and wrapped is not null
  );
$$;
revoke execute on function public.invite_open(text) from public, anon;
grant execute on function public.invite_open(text) to authenticated;
