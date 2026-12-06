begin;

-- One entry per administrator key and source IP, updated as the site reports activity.
create table if not exists public.admin_recent_ip (
  key_hash text not null,
  ip inet not null,
  seen_at timestamptz not null,
  primary key (key_hash, ip)
);
create index if not exists admin_recent_ip_seen_idx
  on public.admin_recent_ip (seen_at desc, key_hash, ip);

alter table public.admin_recent_ip enable row level security;
revoke all on public.admin_recent_ip from public, anon, authenticated;

insert into public.admin_recent_ip (key_hash, ip, seen_at)
select key_hash, ip, max(seen_at)
from (
  select key_hash, ip, login_at as seen_at from public.admin_login_history
  union all
  select key_hash, last_ip, last_seen_at from public.admin_sessions
) as known
where ip is not null and seen_at >= now() - interval '90 days'
group by key_hash, ip
on conflict (key_hash, ip) do update
set seen_at = greatest(public.admin_recent_ip.seen_at, excluded.seen_at);

create or replace function public.admin_record_recent_ip()
returns trigger
language plpgsql security definer set search_path = pg_catalog
as $$
begin
  if new.last_ip is null or new.last_seen_at is null then
    return new;
  end if;

  insert into public.admin_recent_ip (key_hash, ip, seen_at)
  values (new.key_hash, new.last_ip, new.last_seen_at)
  on conflict (key_hash, ip) do update
  set seen_at = greatest(public.admin_recent_ip.seen_at, excluded.seen_at);

  delete from public.admin_recent_ip where seen_at < now() - interval '90 days';
  return new;
end;
$$;
revoke all on function public.admin_record_recent_ip() from public, anon, authenticated;

drop trigger if exists admin_sessions_record_recent_ip on public.admin_sessions;
create trigger admin_sessions_record_recent_ip
after insert or update of last_seen_at, last_ip on public.admin_sessions
for each row execute function public.admin_record_recent_ip();

create or replace function public.admin_recent_ip_activity(p_token uuid)
returns table (label text, ip text, seen_at timestamptz, online boolean)
language plpgsql stable security definer set search_path = pg_catalog
as $$
begin
  if not public.admin_check(p_token) then
    raise exception 'unauthorized' using errcode = '42501';
  end if;

  return query
  select coalesce(k.label, '管理员'), host(a.ip), a.seen_at,
         coalesce(k.enabled, false) and exists (
           select 1 from public.admin_sessions s
           where s.key_hash = a.key_hash and s.last_ip = a.ip
             and s.expires_at > now() and s.last_seen_at >= now() - interval '5 minutes'
         )
  from public.admin_recent_ip a
  left join public.admin_keys k on k.key_hash = a.key_hash
  where a.seen_at >= now() - interval '90 days'
  order by a.seen_at desc, a.key_hash, a.ip
  limit 200;
end;
$$;
revoke all on function public.admin_recent_ip_activity(uuid) from public, anon, authenticated;
grant execute on function public.admin_recent_ip_activity(uuid) to anon;

notify pgrst, 'reload schema';
commit;
