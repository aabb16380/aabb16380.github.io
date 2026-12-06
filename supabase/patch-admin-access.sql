begin;

alter table public.admin_keys
  add column if not exists browser_hash text;

alter table public.admin_sessions
  add column if not exists last_seen_at timestamptz,
  add column if not exists last_ip inet;

create table if not exists public.admin_login_history (
  id bigint generated always as identity primary key,
  key_hash text not null,
  login_at timestamptz not null default now(),
  ip inet
);
create index if not exists admin_login_history_time_idx
  on public.admin_login_history (login_at desc, id desc);

alter table public.admin_login_history enable row level security;
revoke all on public.admin_keys, public.admin_sessions, public.admin_login_history
  from public, anon, authenticated;

-- The hosted Supabase gateway appends the connection address to X-Forwarded-For.
-- Only read the rightmost address; clients can supply earlier entries.
create or replace function public.admin_request_ip()
returns inet
language plpgsql stable set search_path = pg_catalog
as $$
declare
  v_headers jsonb := nullif(current_setting('request.headers', true), '')::jsonb;
  v_ip text := btrim(regexp_replace(v_headers ->> 'x-forwarded-for', '^.*,', ''));
begin
  if v_ip is null or v_ip = '' or v_ip !~ '^[0-9a-fA-F:.]+$' then
    return null;
  end if;
  return v_ip::inet;
exception when invalid_text_representation then
  return null;
end;
$$;

revoke all on function public.admin_request_ip() from public, anon, authenticated;

-- The old signature would allow sign-in without a browser binding.
drop function if exists public.admin_login(text);

create or replace function public.admin_login(p_key text, p_browser uuid)
returns jsonb
language plpgsql security definer set search_path = pg_catalog, extensions, public
as $$
declare
  v_key_hash text;
  v_browser_hash text;
  v_binding text;
  v_token uuid;
  v_ip inet;
begin
  if p_key is null or length(p_key) > 100 or p_browser is null then
    return jsonb_build_object('status', 'invalid');
  end if;
  v_key_hash := encode(digest(p_key, 'sha256'), 'hex');
  v_browser_hash := encode(digest(p_browser::text, 'sha256'), 'hex');

  select k.browser_hash into v_binding
    from public.admin_keys k where k.key_hash = v_key_hash and k.enabled
    for update;
  if not found then
    return jsonb_build_object('status', 'invalid');
  end if;
  if v_binding is not null and v_binding <> v_browser_hash then
    return jsonb_build_object('status', 'bound');
  end if;
  if v_binding is null then
    update public.admin_keys set browser_hash = v_browser_hash where key_hash = v_key_hash;
  end if;

  v_ip := public.admin_request_ip();
  delete from public.admin_sessions where key_hash = v_key_hash;
  insert into public.admin_sessions (key_hash, expires_at, last_seen_at, last_ip)
    values (v_key_hash, 'infinity', now(), v_ip)
    returning token into v_token;
  delete from public.admin_login_history where login_at < now() - interval '90 days';
  insert into public.admin_login_history (key_hash, ip) values (v_key_hash, v_ip);
  return jsonb_build_object('status', 'ok', 'token', v_token);
end;
$$;

create or replace function public.admin_check(p_token uuid)
returns boolean
language sql stable security definer set search_path = pg_catalog
as $$
  select exists (
    select 1 from public.admin_sessions s
    join public.admin_keys k on k.key_hash = s.key_hash
    where s.token = p_token and s.expires_at > now() and k.enabled
  );
$$;

create or replace function public.admin_presence(p_token uuid)
returns boolean
language sql security definer set search_path = pg_catalog
as $$
  with touched as (
    update public.admin_sessions s
       set last_seen_at = now(), last_ip = public.admin_request_ip()
      from public.admin_keys k
     where s.token = p_token and s.expires_at > now() and k.key_hash = s.key_hash and k.enabled
     returning 1
  )
  select exists (select 1 from touched);
$$;

create or replace function public.admin_ip_activity(p_token uuid)
returns jsonb
language plpgsql security definer set search_path = pg_catalog
as $$
begin
  if not public.admin_check(p_token) then
    raise exception 'unauthorized' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'online', coalesce((
      select jsonb_agg(to_jsonb(a) order by a.seen_at desc)
      from (
        select coalesce(k.label, '管理员') as label, host(s.last_ip) as ip, s.last_seen_at as seen_at
        from public.admin_sessions s join public.admin_keys k on k.key_hash = s.key_hash
        where k.enabled and s.expires_at > now() and s.last_seen_at >= now() - interval '5 minutes'
      ) a
    ), '[]'::jsonb),
    'logins', coalesce((
      select jsonb_agg(to_jsonb(a) - 'id' order by a.seen_at desc, a.id desc)
      from (
        select h.id, coalesce(k.label, '管理员') as label, host(h.ip) as ip, h.login_at as seen_at
        from public.admin_login_history h left join public.admin_keys k on k.key_hash = h.key_hash
        where h.login_at >= now() - interval '90 days'
        order by h.login_at desc, h.id desc
        limit 100
      ) a
    ), '[]'::jsonb)
  );
end;
$$;

create or replace function public.admin_unbind(p_token uuid)
returns boolean
language plpgsql security definer set search_path = pg_catalog
as $$
declare
  v_key_hash text;
begin
  -- Serialise with logins and recheck the session after taking the key lock.
  select k.key_hash into v_key_hash
    from public.admin_keys k
    join public.admin_sessions s on s.key_hash = k.key_hash
    where s.token = p_token and s.expires_at = 'infinity' and k.enabled
    for update of k;
  if not found or not public.admin_check(p_token) then
    return false;
  end if;
  update public.admin_keys set browser_hash = null where key_hash = v_key_hash;
  delete from public.admin_sessions where key_hash = v_key_hash;
  return true;
end;
$$;

revoke all on function public.admin_login(text, uuid), public.admin_check(uuid),
  public.admin_presence(uuid), public.admin_ip_activity(uuid), public.admin_unbind(uuid)
  from public, anon, authenticated;
grant execute on function public.admin_login(text, uuid), public.admin_check(uuid),
  public.admin_presence(uuid), public.admin_ip_activity(uuid), public.admin_unbind(uuid)
  to anon;

notify pgrst, 'reload schema';
commit;
