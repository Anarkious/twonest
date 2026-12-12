-- Join with the 6-character code alone (owner's decision, 2026-12-12).
-- The inviting phone leaves a copy of the family key on the server, locked with a slow
-- scramble of the invite code. It is handed out only to someone who enters the right code
-- (wrong tries still count toward the 10-per-hour limit) and is deleted the moment it is
-- used. Copies on expired invites are wiped whenever an invite is made or used.

alter table public.invites add column wrapped text check (wrapped is null or length(wrapped) < 400);

drop function public.create_invite(text);
create function public.create_invite(p_code text, p_wrapped text default null) returns timestamptz
language plpgsql security definer set search_path = '' as $$
declare fid uuid; exp timestamptz := now() + interval '48 hours';
begin
  fid := public.my_family();
  if fid is null then raise exception 'not in a family'; end if;
  if p_code !~ '^[A-Z0-9]{6}$' then raise exception 'bad code'; end if;
  update public.invites set wrapped = null where wrapped is not null and expires_at < now();
  delete from public.invites where family_id = fid and (expires_at < now() or used_at is not null);
  insert into public.invites (code_hash, family_id, created_by, expires_at, wrapped)
    values (public.sha256_hex(p_code), fid, auth.uid(), exp, p_wrapped);
  return exp;
end $$;

-- Returns {"family": id, "wrapped": locked key} or null when the code is wrong, used or expired.
create function public.join_with_code(p_code text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare fid uuid; w text;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if public.my_family() is not null then return null; end if;
  if public.too_many_attempts() then raise exception 'too many tries, wait an hour'; end if;
  update public.invites set wrapped = null where wrapped is not null and expires_at < now();
  select family_id, wrapped into fid, w from public.invites
    where code_hash = public.sha256_hex(upper(p_code)) and used_at is null and expires_at > now()
      and wrapped is not null
    for update;
  if fid is null then
    insert into public.attempts (user_id) values (auth.uid());
    return null;
  end if;
  update public.invites set used_at = now(), used_by = auth.uid(), wrapped = null
    where code_hash = public.sha256_hex(upper(p_code));
  insert into public.members (family_id, user_id) values (fid, auth.uid());
  return jsonb_build_object('family', fid, 'wrapped', w);
end $$;

revoke execute on function public.create_invite(text, text), public.join_with_code(text) from public, anon;
grant execute on function public.create_invite(text, text), public.join_with_code(text) to authenticated;
