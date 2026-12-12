-- TwoNest: families shared by two phones, with end-to-end encrypted records.
-- The server only ever stores scrambled data (data + iv). It cannot tell what a record is.

create table public.families (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  recovery_hash text                      -- sha256 of the recovery secret, never the secret itself
);

create table public.members (
  family_id uuid not null references public.families(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (family_id, user_id)
);
create unique index members_one_family_per_user on public.members(user_id);

create table public.invites (
  code_hash text primary key,             -- sha256 of the 6-character code
  family_id uuid not null references public.families(id) on delete cascade,
  created_by uuid not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  used_by uuid
);

create table public.attempts (            -- wrong invite / recovery codes, for rate limiting
  user_id uuid not null,
  at timestamptz not null default now()
);
create index attempts_user_at on public.attempts(user_id, at);

create table public.records (
  family_id uuid not null references public.families(id) on delete cascade,
  id text not null check (length(id) between 8 and 64),
  iv text not null check (length(iv) < 64),
  data text not null check (length(data) < 200000),
  deleted boolean not null default false,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  primary key (family_id, id)
);

-- ---------- helpers ----------
create function public.sha256_hex(t text) returns text
language sql immutable set search_path = '' as $$
  select encode(extensions.digest(convert_to(t, 'UTF8'), 'sha256'), 'hex')
$$;

create function public.my_family() returns uuid
language sql stable security definer set search_path = '' as $$
  select family_id from public.members where user_id = auth.uid()
$$;

create function public.is_member(fid uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.members where family_id = fid and user_id = auth.uid())
$$;

create function public.too_many_attempts() returns boolean
language sql stable security definer set search_path = '' as $$
  select count(*) >= 10 from public.attempts where user_id = auth.uid() and at > now() - interval '1 hour'
$$;

-- Records: the server stamps who changed them and when; the id and family can't be changed.
create function public.records_stamp() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  if tg_op = 'UPDATE' and (new.family_id <> old.family_id or new.id <> old.id) then
    raise exception 'records cannot move';
  end if;
  return new;
end $$;
create trigger records_stamp before insert or update on public.records
  for each row execute function public.records_stamp();

-- ---------- family actions (the only way to touch families, members and invites) ----------
create function public.create_family() returns uuid
language plpgsql security definer set search_path = '' as $$
declare fid uuid;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  fid := public.my_family();
  if fid is not null then return fid; end if;
  insert into public.families default values returning id into fid;
  insert into public.members (family_id, user_id) values (fid, auth.uid());
  return fid;
end $$;

create function public.create_invite(p_code text) returns timestamptz
language plpgsql security definer set search_path = '' as $$
declare fid uuid; exp timestamptz := now() + interval '48 hours';
begin
  fid := public.my_family();
  if fid is null then raise exception 'not in a family'; end if;
  if p_code !~ '^[A-Z0-9]{6}$' then raise exception 'bad code'; end if;
  delete from public.invites where family_id = fid and (expires_at < now() or used_at is not null);
  insert into public.invites (code_hash, family_id, created_by, expires_at)
    values (public.sha256_hex(p_code), fid, auth.uid(), exp);
  return exp;
end $$;

-- Returns the family id, or null when the code is wrong, used or expired.
create function public.join_family(p_code text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare fid uuid;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if public.my_family() is not null then return public.my_family(); end if;
  if public.too_many_attempts() then raise exception 'too many tries, wait an hour'; end if;
  update public.invites set used_at = now(), used_by = auth.uid()
    where code_hash = public.sha256_hex(upper(p_code)) and used_at is null and expires_at > now()
    returning family_id into fid;
  if fid is null then
    insert into public.attempts (user_id) values (auth.uid());
    return null;
  end if;
  insert into public.members (family_id, user_id) values (fid, auth.uid());
  return fid;
end $$;

create function public.set_recovery(p_secret text) returns void
language plpgsql security definer set search_path = '' as $$
declare fid uuid;
begin
  fid := public.my_family();
  if fid is null then raise exception 'not in a family'; end if;
  if length(p_secret) < 20 then raise exception 'secret too short'; end if;
  update public.families set recovery_hash = public.sha256_hex(p_secret) where id = fid;
end $$;

-- Returns the family id, or null when the recovery secret doesn't match.
create function public.recover_family(p_family uuid, p_secret text) returns uuid
language plpgsql security definer set search_path = '' as $$
declare ok boolean;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  if public.my_family() is not null then return public.my_family(); end if;
  if public.too_many_attempts() then raise exception 'too many tries, wait an hour'; end if;
  select recovery_hash is not null and recovery_hash = public.sha256_hex(p_secret) into ok
    from public.families where id = p_family;
  if not coalesce(ok, false) then
    insert into public.attempts (user_id) values (auth.uid());
    return null;
  end if;
  insert into public.members (family_id, user_id) values (p_family, auth.uid());
  return p_family;
end $$;

create function public.leave_family() returns void
language plpgsql security definer set search_path = '' as $$
declare fid uuid;
begin
  fid := public.my_family();
  if fid is null then return; end if;
  delete from public.members where family_id = fid and user_id = auth.uid();
  delete from public.families f where f.id = fid
    and not exists (select 1 from public.members m where m.family_id = fid);
end $$;

-- ---------- locks ----------
alter table public.families enable row level security;
alter table public.members  enable row level security;
alter table public.invites  enable row level security;
alter table public.attempts enable row level security;
alter table public.records  enable row level security;

revoke all on public.families, public.members, public.invites, public.attempts, public.records from anon, authenticated;
grant select on public.members to authenticated;
grant select, insert, update on public.records to authenticated;

create policy "see my family's members" on public.members
  for select to authenticated using (public.is_member(family_id));

create policy "read my family's records" on public.records
  for select to authenticated using (public.is_member(family_id));
create policy "add to my family's records" on public.records
  for insert to authenticated with check (public.is_member(family_id));
create policy "change my family's records" on public.records
  for update to authenticated using (public.is_member(family_id)) with check (public.is_member(family_id));

revoke execute on all functions in schema public from public, anon;
grant execute on function public.create_family(), public.create_invite(text), public.join_family(text),
  public.set_recovery(text), public.recover_family(uuid, text), public.leave_family(),
  public.my_family(), public.is_member(uuid) to authenticated;

-- Live updates between the two phones (still filtered by the locks above).
alter publication supabase_realtime add table public.records;
