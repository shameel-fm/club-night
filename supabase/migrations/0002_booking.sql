-- Booking and ranking. Each session is one list, ranked by tier, then tier_seq:
--   1  joined: a member's first session, and paying guests. Nobody here can be bumped.
--   2  extra sessions.
--   3  low priority, for one night, after a late cancel or a no-show.
-- The top 32 play. Every function that changes bookings works in this order: lock the night,
-- read the clock and check, save who is in, make the change, then call app.settle.

-- People whose low-priority flag counts for this night. A flag counts for the first night after
-- its cause that is on, unless the cause night itself was called off. One cleared at or after
-- closing still counts, so a drawn list stays put.
create function app.flagged(p_night uuid) returns setof uuid
language sql stable security definer set search_path = '' as $$
  select f.person_id
  from app.priority_flags f
  join app.nights cause on cause.id = f.cause_night_id and cause.status = 'on'
  join app.nights n on n.id = p_night and n.status = 'on' and n.play_date > cause.play_date
  where (f.cleared_at is null or f.cleared_at >= n.closes_at)
    and not exists (
      select 1 from app.nights earlier
      where earlier.status = 'on'
        and earlier.play_date > cause.play_date and earlier.play_date < n.play_date
    )
$$;

-- The active bookings for a session in rank order. A held guest place isn't listed, but it
-- counts against tier 1. It bumps no extra until it is paid.
-- Every hold is tier 1 today. A held place in tier 2 or 3 would need this ranking changed.
create function app.session_list(p_session uuid)
returns table (booking_id uuid, person_id uuid, tier int, "position" int, is_in boolean)
language sql stable security definer set search_path = '' as $$
  with reserved as (
    -- place: rank among tier 1 (held included), or among tiers 2 and 3
    select b.id, b.person_id, b.tier, b.tier_seq, b.status,
      row_number() over (partition by b.tier = 1 order by b.tier, b.tier_seq) as place
    from app.bookings b
    where b.session_id = p_session and b.status in ('active', 'held')
  )
  select r.id, r.person_id, r.tier,
    (row_number() over (order by r.tier, r.tier_seq))::int,
    case
      when r.tier = 1 then r.place <= 32
      else r.place + (
        select count(*) from reserved j where j.tier = 1 and j.status = 'active' and j.place <= 32
      ) <= 32
    end
  from reserved r
  where r.status = 'active'
  order by 4
$$;

-- Ids of the bookings that are in, across the night.
create function app.who_is_in(p_night uuid) returns uuid[]
language sql stable security definer set search_path = '' as $$
  select coalesce(array_agg(l.booking_id), '{}')
  from app.sessions s cross join lateral app.session_list(s.id) l
  where s.night_id = p_night and l.is_in
$$;

-- Puts tiers right after a change, then emails anyone who was bumped or promoted.
-- Does nothing for a night that is called off.
-- The caller must hold the night lock. p_before is who_is_in from before the change.
create function app.settle(p_night uuid, p_before uuid[], p_actor uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_after uuid[];
  v_next record;
  v_cursor bigint := 0;
  v_changed boolean := false;
begin
  if not exists (select 1 from app.nights where id = p_night and status = 'on') then
    return;
  end if;

  -- A member who is no longer low priority has no tier 3 bookings.
  update app.bookings b set tier = 2, tier_seq = b.booked_seq
  from app.sessions s
  where s.id = b.session_id and s.night_id = p_night
    and b.tier = 3 and b.status = 'active' and not b.is_guest
    and b.person_id not in (select app.flagged(p_night));

  -- Every member should hold one tier 1 place that is in. Each pass goes through those who
  -- don't, in the order they first booked, and passes repeat until one changes nothing.
  -- It stops: a change either gives a member a tier 1 place that is in, which they then keep,
  -- or gives a member with no tier 1 booking a waitlisted one. Each happens once per member.
  loop
    with night as (
      select b.id, b.person_id, b.tier, b.status, b.is_guest, b.booked_seq,
        -- tier 1 rows in the session, and this row's rank among them if it is one
        count(*) filter (where b.tier = 1) over (partition by b.session_id) as joined,
        row_number() over (partition by b.session_id, b.tier = 1 order by b.tier_seq) as place
      from app.bookings b join app.sessions s on s.id = b.session_id
      where s.night_id = p_night and b.status <> 'cancelled'
    ), member as (
      select n.person_id,
        min(n.booked_seq) as first_seq,
        bool_or(n.tier = 1) as has_joined,
        bool_or(n.tier = 1 and n.place <= 32) as playing,
        (array_agg(n.id order by n.booked_seq))[1] as first_booking,
        -- the earliest booking in a session with fewer than 32 tier 1 rows besides their own
        (array_agg(n.id order by n.booked_seq)
          filter (where n.joined - (n.tier = 1)::int < 32))[1] as booking_with_room
      from night n
      where n.status = 'active' and not n.is_guest
        and n.person_id not in (select app.flagged(p_night))
      group by n.person_id
    )
    select m.person_id, m.first_seq, coalesce(m.booking_with_room, m.first_booking) as booking_id
    into v_next
    from member m
    where m.first_seq > v_cursor and not m.playing
      and (m.booking_with_room is not null or not m.has_joined)
    order by m.first_seq
    limit 1;

    if not found then
      exit when not v_changed;
      v_cursor := 0; -- start the next pass
      v_changed := false;
      continue;
    end if;

    update app.bookings set tier = 1, tier_seq = nextval('app.booking_seq')
    where id = v_next.booking_id and tier <> 1;
    -- Only one tier 1 booking each.
    update app.bookings b set tier = 2, tier_seq = b.booked_seq
    from app.sessions s
    where s.id = b.session_id and s.night_id = p_night
      and b.person_id = v_next.person_id and b.id <> v_next.booking_id
      and b.tier = 1 and b.status = 'active' and not b.is_guest;
    v_cursor := v_next.first_seq;
    v_changed := true;
  end loop;

  v_after := app.who_is_in(p_night);
  -- The sequence number in the key lets a second bump of the same booking send again.
  insert into app.email_queue (dedupe_key, kind, person_id, payload)
  select c.kind || ':' || b.id || ':' || nextval('app.booking_seq'), c.kind, b.person_id,
    jsonb_build_object('bookingId', b.id, 'sessionId', b.session_id)
  from app.bookings b
  join app.sessions s on s.id = b.session_id
  cross join lateral (
    select case when b.id = any (v_after) then 'promoted' else 'bumped' end as kind
  ) c
  where s.night_id = p_night and b.status = 'active' and b.person_id is distinct from p_actor
    and (b.id = any (p_before)) <> (b.id = any (v_after))
  order by b.booked_seq;
end $$;

-- A person's bookings for a night, as the booking functions return them.
create function app.my_bookings(p_person uuid, p_night uuid) returns json
language sql stable security definer set search_path = '' as $$
  select coalesce(json_agg(json_build_object(
    'bookingId', l.booking_id,
    'sessionId', s.id,
    'tier', l.tier,
    'position', l."position",
    'state', case when not l.is_in then 'waitlisted' when l.tier = 1 then 'in' else 'in_for_now' end
  ) order by s.starts_at), '[]')
  from app.sessions s cross join lateral app.session_list(s.id) l
  where s.night_id = p_night and l.person_id = p_person
$$;

-- Guest places. For the payment service: sign-in is not checked here.

create function app.hold_guest_place(p_person uuid, p_session uuid) returns uuid
language plpgsql security definer set search_path = '' as $$
declare
  v_night app.nights;
  v_session app.sessions;
  v_person app.people;
  v_now timestamptz;
  v_before uuid[];
  v_seq bigint;
  v_booking uuid;
begin
  select * into v_night from app.nights
  where id = (select night_id from app.sessions where id = p_session)
  for update;
  if not found then
    raise exception 'That session is not available';
  end if;
  v_now := app.now();
  select * into v_session from app.sessions where id = p_session;
  select * into v_person from app.people where id = p_person;

  if v_person.active is not true then
    raise exception 'That person cannot take a guest place';
  elsif v_person.paused then
    raise exception 'Please contact the club about your membership';
  elsif v_person.can_book_free then
    raise exception 'You can book free sessions, so there is nothing to pay';
  elsif v_night.status <> 'on' then
    raise exception 'Club night is off this week';
  elsif v_now < v_night.opens_at then
    raise exception 'Booking is not open yet';
  elsif v_now >= v_night.closes_at then
    raise exception 'Booking has closed';
  elsif (v_session.starts_at at time zone 'Pacific/Auckland')::time <> time '20:00' then
    raise exception 'Guest places are only for the 8pm session';
  elsif not v_session.enabled then
    raise exception 'That session is not available';
  elsif exists (
    select 1 from app.bookings
    where session_id = p_session and person_id = p_person and status <> 'cancelled'
  ) then
    raise exception 'You already have a place or a payment in progress for this session';
  elsif (
    select count(*) from app.bookings
    where session_id = p_session and tier = 1 and status in ('active', 'held')
  ) >= 32 then
    raise exception '8pm is full this week';
  end if;

  v_before := app.who_is_in(v_night.id);
  v_seq := nextval('app.booking_seq');
  insert into app.bookings
    (session_id, person_id, is_guest, status, tier, booked_seq, tier_seq, hold_expires_at)
  values (p_session, p_person, true, 'held', 1, v_seq, v_seq, v_now + interval '30 minutes')
  returning id into v_booking;
  perform app.settle(v_night.id, v_before, p_person);
  return v_booking;
end $$;

-- True if the booking is active afterwards. False means the guest needs a refund: the hold had
-- gone, or the night was called off. Works after closing, and after hold_expires_at, until the
-- hold is released.
create function app.confirm_guest_place(p_booking uuid) returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_night uuid;
  v_status text;
  v_booking app.bookings;
  v_before uuid[];
begin
  select s.night_id into v_night
  from app.bookings b join app.sessions s on s.id = b.session_id
  where b.id = p_booking;
  if not found then
    return false;
  end if;
  select status into v_status from app.nights where id = v_night for update;
  select * into v_booking from app.bookings where id = p_booking;

  if v_booking.status = 'held' and v_status <> 'on' then
    update app.bookings set status = 'cancelled', cancelled_at = app.now() where id = p_booking;
    return false;
  elsif v_booking.status = 'held' then
    v_before := app.who_is_in(v_night);
    -- tier_seq is kept, so the guest gets the place that was reserved.
    update app.bookings set status = 'active' where id = p_booking;
    -- The guest is the one acting, so they get no "promoted" email.
    perform app.settle(v_night, v_before, v_booking.person_id);
  end if;
  return v_booking.status <> 'cancelled';
end $$;

-- Gives up an unpaid hold. Does nothing to a paid place.
create function app.release_hold(p_booking uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_night uuid;
  v_before uuid[];
begin
  select s.night_id into v_night
  from app.bookings b join app.sessions s on s.id = b.session_id
  where b.id = p_booking;
  if not found then
    return;
  end if;
  perform 1 from app.nights where id = v_night for update;
  v_before := app.who_is_in(v_night);
  update app.bookings set status = 'cancelled', cancelled_at = app.now()
  where id = p_booking and status = 'held';
  if found then
    perform app.settle(v_night, v_before, null);
  end if;
end $$;

-- Low priority. Both functions first lock every night still to close, so a flag never changes
-- halfway through a booking. They lock in play_date order, so they can't deadlock each other.

-- p_night is the night that caused it. Bookings already made are left alone, because a tier 1
-- place is only lost by cancelling.
create function app.add_priority_flag(p_person uuid, p_night uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  -- p_night too, even once closed: the insert locks it, which would otherwise be out of order.
  perform 1 from app.nights where closes_at > app.now() or id = p_night
  order by play_date for update;
  insert into app.priority_flags (person_id, cause_night_id) values (p_person, p_night)
  on conflict do nothing;
end $$;

-- Always records the clear. Only a night that hasn't closed is re-ranked.
create function app.clear_priority_flag(p_person uuid) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_nights uuid[];
  v_night uuid;
  v_now timestamptz;
begin
  perform 1 from app.nights where closes_at > app.now() order by play_date for update;
  v_now := app.now();
  v_nights := array(
    select n.id from app.nights n
    where n.closes_at > v_now and p_person in (select app.flagged(n.id))
    order by n.play_date
  );
  update app.priority_flags set cleared_at = v_now
  where person_id = p_person and cleared_at is null;
  foreach v_night in array v_nights loop
    perform app.settle(v_night, app.who_is_in(v_night), null);
  end loop;
end $$;

-- Functions a signed-in member calls.

create function public.book_sessions(p_person uuid, p_sessions uuid[]) returns json
language plpgsql security definer set search_path = '' as $$
declare
  v_night app.nights;
  v_person app.people;
  v_session uuid;
  v_now timestamptz;
  v_before uuid[];
  v_seq bigint;
  v_tier int;
begin
  if coalesce(cardinality(p_sessions), 0) = 0 then
    raise exception 'Choose at least one session';
  elsif exists (
    select 1 from unnest(p_sessions) as wanted(id)
    where not exists (select 1 from app.sessions s where s.id = wanted.id)
  ) then
    raise exception 'That session is not available';
  elsif (select count(distinct night_id) from app.sessions where id = any (p_sessions)) > 1 then
    raise exception 'Choose sessions from one night at a time';
  end if;

  select * into v_night from app.nights
  -- Not p_sessions[1]: that is null for a nested array, which would skip every night check.
  where id = (select distinct night_id from app.sessions where id = any (p_sessions))
  for update;
  if not found then
    raise exception 'That session is not available';
  end if;
  v_now := app.now();
  select p.* into v_person
  from app.people p join app.person_private pp on pp.person_id = p.id
  where p.id = p_person and p.active and pp.email = lower(auth.email());

  -- Ownership first: the later messages say something about the person.
  if v_person.id is null then
    raise exception 'That person is not on your account';
  elsif v_person.paused then
    raise exception 'Please contact the club about your membership';
  elsif not v_person.can_book_free then
    raise exception 'You cannot book free sessions';
  elsif v_night.status <> 'on' then
    raise exception 'Club night is off this week';
  elsif v_now < v_night.opens_at then
    raise exception 'Booking is not open yet';
  elsif v_now >= v_night.closes_at then
    raise exception 'Booking has closed';
  elsif exists (select 1 from app.sessions where id = any (p_sessions) and not enabled) then
    raise exception 'That session is not available';
  elsif exists (
    select 1 from app.bookings
    where person_id = p_person and session_id = any (p_sessions)
      and is_guest and status <> 'cancelled'
  ) then
    raise exception 'You already have a guest place for that session';
  end if;

  v_before := app.who_is_in(v_night.id);
  v_tier := case when p_person in (select app.flagged(v_night.id)) then 3 else 2 end;
  -- In the order chosen, so the first one chosen counts as the first one booked. settle sorts out the tiers.
  for v_session in select w.id from unnest(p_sessions) with ordinality as w(id, n) order by w.n loop
    v_seq := nextval('app.booking_seq');
    insert into app.bookings (session_id, person_id, status, tier, booked_seq, tier_seq)
    values (v_session, p_person, 'active', v_tier, v_seq, v_seq)
    on conflict (session_id, person_id) where status <> 'cancelled' do nothing;
  end loop;
  perform app.settle(v_night.id, v_before, p_person);
  return app.my_bookings(p_person, v_night.id);
end $$;

create function public.cancel_booking(p_booking uuid) returns json
language plpgsql security definer set search_path = '' as $$
declare
  v_night app.nights;
  v_booking app.bookings;
  v_before uuid[];
begin
  select * into v_night from app.nights
  where id = (
    select s.night_id from app.bookings b join app.sessions s on s.id = b.session_id
    where b.id = p_booking
  )
  for update;
  select b.* into v_booking
  from app.bookings b join app.person_private pp on pp.person_id = b.person_id
  where b.id = p_booking and pp.email = lower(auth.email());

  if v_booking.id is null then
    raise exception 'Booking not found';
  elsif v_booking.is_guest then
    raise exception 'Guest places cannot be cancelled here. Please talk to an organiser';
  elsif app.now() >= v_night.closes_at then
    raise exception 'Booking has closed';
  end if;

  if v_booking.status = 'active' then
    v_before := app.who_is_in(v_night.id);
    update app.bookings set status = 'cancelled', cancelled_at = app.now() where id = p_booking;
    perform app.settle(v_night.id, v_before, v_booking.person_id);
  end if;
  return app.my_bookings(v_booking.person_id, v_night.id);
end $$;

create function public.my_people() returns json
language sql stable security definer set search_path = '' as $$
  select coalesce(json_agg(json_build_object(
    'personId', p.id,
    'displayName', p.display_name,
    'kind', p.kind,
    'canBookFree', p.can_book_free,
    'paused', p.paused
  ) order by p.created_at, p.id), '[]')
  from app.people p join app.person_private pp on pp.person_id = p.id
  where p.active and pp.email = lower(auth.email())
$$;

-- Internal functions are for server code only. usage lets it reach them, but no tables.
grant usage on schema app to service_role;

revoke execute on function app.flagged(uuid) from public, anon, authenticated;
revoke execute on function app.session_list(uuid) from public, anon, authenticated;
revoke execute on function app.who_is_in(uuid) from public, anon, authenticated;
revoke execute on function app.settle(uuid, uuid[], uuid) from public, anon, authenticated;
revoke execute on function app.my_bookings(uuid, uuid) from public, anon, authenticated;
revoke execute on function app.hold_guest_place(uuid, uuid) from public, anon, authenticated;
revoke execute on function app.confirm_guest_place(uuid) from public, anon, authenticated;
revoke execute on function app.release_hold(uuid) from public, anon, authenticated;
revoke execute on function app.add_priority_flag(uuid, uuid) from public, anon, authenticated;
revoke execute on function app.clear_priority_flag(uuid) from public, anon, authenticated;

grant execute on function app.flagged(uuid) to service_role;
grant execute on function app.session_list(uuid) to service_role;
grant execute on function app.who_is_in(uuid) to service_role;
grant execute on function app.settle(uuid, uuid[], uuid) to service_role;
grant execute on function app.my_bookings(uuid, uuid) to service_role;
grant execute on function app.hold_guest_place(uuid, uuid) to service_role;
grant execute on function app.confirm_guest_place(uuid) to service_role;
grant execute on function app.release_hold(uuid) to service_role;
grant execute on function app.add_priority_flag(uuid, uuid) to service_role;
grant execute on function app.clear_priority_flag(uuid) to service_role;

revoke execute on function public.book_sessions(uuid, uuid[]) from public, anon, service_role;
revoke execute on function public.cancel_booking(uuid) from public, anon, service_role;
revoke execute on function public.my_people() from public, anon, service_role;

grant execute on function public.book_sessions(uuid, uuid[]) to authenticated;
grant execute on function public.cancel_booking(uuid) to authenticated;
grant execute on function public.my_people() to authenticated;
