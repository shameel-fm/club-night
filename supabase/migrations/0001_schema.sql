-- Browsers can't reach the app schema. Later migrations add checked functions in public.

-- Nothing new is open to browsers. The first line can't be limited to a schema, because a
-- per-schema revoke doesn't remove Postgres's built-in grant of execute to public.
alter default privileges for role postgres revoke execute on functions from public;
alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on tables from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;

create schema app;

-- Makes names typed differently compare equal, and fixes names typed all in one case.
-- Mixed case and short capitals like EJ stay as entered. The non-breaking spaces are listed
-- because \s doesn't match them in every locale.
create function app.tidy_name(p_name text) returns text language sql immutable as $$
  select case
    when n = lower(n) then initcap(n)
    when n = upper(n) and length(regexp_replace(n, '[^[:alpha:]]', '', 'g')) >= 3 then initcap(n)
    else n
  end
  from (
    select btrim(regexp_replace(normalize(coalesce(p_name, ''), NFC), '[\s\u00a0\u2007\u202f]+', ' ', 'g')) as n
  ) as t
$$;

create table app.people (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('member', 'guest')),
  display_name text not null,
  active boolean not null default true,
  can_book_free boolean not null default false,
  paused boolean not null default false,
  created_at timestamptz not null default clock_timestamp()
);

create table app.person_private (
  person_id uuid primary key references app.people,
  first_name text not null check (app.tidy_name(first_name) <> ''),
  last_name text,
  email text check (email <> '' and email = lower(btrim(email))), -- not unique: families share one
  mobile text
);

create table app.member_settings (
  person_id uuid primary key references app.people,
  level int check (level between 1 and 3),
  remind_open boolean not null default false,
  remind_lunch boolean not null default false,
  onboarded_at timestamptz
);

create table app.organiser_levels (
  person_id uuid primary key references app.people,
  level int not null check (level between 1 and 3),
  set_by text not null,
  set_at timestamptz not null default now()
);

create table app.roles (
  email text not null check (email <> '' and email = lower(btrim(email))),
  role text not null check (role in ('coach', 'organiser')),
  primary key (email, role)
);

create table app.nights (
  id uuid primary key default gen_random_uuid(),
  play_date date not null unique,
  opens_at timestamptz not null,
  closes_at timestamptz not null,
  status text not null default 'on' check (status in ('on', 'off')),
  off_reason text
);

create table app.sessions (
  id uuid primary key default gen_random_uuid(),
  night_id uuid not null references app.nights,
  starts_at timestamptz not null,
  enabled boolean not null,
  unique (night_id, starts_at)
);

-- The single row, when present, is the time app.now() returns. Only tests set it.
create table app.test_clock (
  id boolean primary key default true check (id),
  at timestamptz not null
);

create function app.now() returns timestamptz language sql volatile as $$
  select coalesce((select at from app.test_clock), clock_timestamp())
$$;

-- Booking order. Clock times can tie, so they are never used for it.
create sequence app.booking_seq;

create table app.bookings (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references app.sessions,
  person_id uuid not null references app.people,
  is_guest boolean not null default false,
  status text not null check (status in ('held', 'active', 'cancelled')),
  tier int not null check (tier between 1 and 3),
  booked_seq bigint not null,
  tier_seq bigint not null,
  booked_at timestamptz not null default app.now(),
  hold_expires_at timestamptz,
  cancelled_at timestamptz
);
create unique index on app.bookings (session_id, person_id) where status <> 'cancelled';

create table app.priority_flags (
  person_id uuid not null references app.people,
  cause_night_id uuid not null references app.nights,
  cleared_at timestamptz,
  primary key (person_id, cause_night_id)
);

create table app.email_queue (
  id bigint generated always as identity primary key,
  dedupe_key text not null unique,
  kind text not null,
  person_id uuid not null references app.people,
  payload jsonb not null default '{}',
  created_at timestamptz not null default app.now(),
  sent_at timestamptz
);

-- Creating a night that exists returns it unchanged.
create function app.create_night(p_date date) returns uuid language plpgsql as $$
declare
  v_id uuid;
begin
  if extract(isodow from p_date) <> 3 then
    raise exception 'club night must be a Wednesday, not %', p_date;
  end if;
  insert into app.nights (play_date, opens_at, closes_at)
  values (
    p_date,
    ((p_date - 1) + time '21:00') at time zone 'Pacific/Auckland',
    (p_date + time '17:30') at time zone 'Pacific/Auckland'
  )
  on conflict (play_date) do nothing
  returning id into v_id;
  if v_id is null then
    return (select id from app.nights where play_date = p_date);
  end if;
  insert into app.sessions (night_id, starts_at, enabled)
  select v_id, (p_date + s.t) at time zone 'Pacific/Auckland', s.enabled
  from (values (time '19:00', true), (time '20:00', true), (time '21:00', false)) as s(t, enabled);
  return v_id;
end $$;

-- First name, plus the fewest surname letters that tell active people apart, then a number
-- if that still isn't enough. The earliest person keeps the plain name.
create function app.refresh_display_names() returns void language plpgsql as $$
declare
  r record;
  v_taken text[] := '{}';
  v_name text;
  v_number int;
begin
  -- One refresh at a time, or two could hand out the same name. Not a table lock: two
  -- transactions that had each just added a person would deadlock on it.
  perform pg_advisory_xact_lock(hashtext('app.refresh_display_names'));
  for r in
    with named as (
      -- Trailing punctuation is dropped from surnames: a shown name ends in a letter.
      select p.id, p.created_at, app.tidy_name(pp.first_name) as first,
        regexp_replace(app.tidy_name(pp.last_name), '[^[:alpha:]]+$', '') as last
      from app.people p join app.person_private pp on pp.person_id = p.id
      where p.active
    )
    select m.id, case
        when m.last = '' or not exists (
          select 1 from named o where o.id <> m.id and lower(o.first) = lower(m.first)
        ) then m.first
        else m.first || ' ' || left(m.last, coalesce((
          select min(len) from generate_series(1, length(m.last)) as len
          where left(m.last, len) ~ '[[:alpha:]]$' and not exists (
            select 1 from named o
            where o.id <> m.id and lower(o.first) = lower(m.first)
              and lower(left(o.last, len)) = lower(left(m.last, len))
          )
        ), length(m.last)))
      end as base
    from named m
    order by m.created_at, m.id
  loop
    v_name := r.base;
    v_number := 1;
    while lower(v_name) = any (v_taken) loop
      v_number := v_number + 1;
      v_name := r.base || ' ' || v_number;
    end loop;
    v_taken := v_taken || lower(v_name);
    update app.people set display_name = v_name where id = r.id and display_name is distinct from v_name;
  end loop;
end $$;

do $$
declare
  t text;
begin
  for t in select tablename from pg_tables where schemaname = 'app' loop
    execute format('alter table app.%I enable row level security', t);
  end loop;
end $$;

revoke all on schema app from public, anon, authenticated;
revoke all on all tables in schema app from public, anon, authenticated;
revoke all on all sequences in schema app from public, anon, authenticated;
revoke all on all functions in schema app from public, anon, authenticated;
