import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { beforeEach, describe, expect, test } from 'vitest'
import { asUser, makeNight, makePerson, resetData, setClock, sql } from './helpers.js'

type Person = { id: string; email: string }

let lastWeek: string
let night: string
let s7: string
let s8: string
let s9: string

beforeEach(async () => {
  await resetData()
  lastWeek = (await makeNight('2027-01-06')).nightId
  ;({ nightId: night, s7, s8, s9 } = await makeNight('2027-01-13'))
  await setClock('2027-01-12T21:00:00') // booking has just opened
})

const member = (first = 'Member') => makePerson(first)
const visitor = () => makePerson('Visitor', { kind: 'guest' })

async function book(p: Person, ...sessions: string[]): Promise<any[]> {
  const [{ r }] = await asUser(p.email, 'select public.book_sessions($1, $2) as r', [p.id, sessions])
  return r
}

async function cancel(p: Person, session: string): Promise<any[]> {
  const [{ r }] = await asUser(p.email, 'select public.cancel_booking($1) as r', [
    await bookingId(p, session),
  ])
  return r
}

async function bookingId(p: Person, session: string): Promise<string> {
  const [{ id }] = await sql(
    "select id from app.bookings where person_id = $1 and session_id = $2 and status <> 'cancelled'",
    [p.id, session],
  )
  return id
}

async function hold(p: Person, session = s8): Promise<string> {
  const [{ id }] = await sql('select app.hold_guest_place($1, $2) as id', [p.id, session])
  return id
}

async function confirm(booking: string): Promise<boolean> {
  const [{ ok }] = await sql('select app.confirm_guest_place($1) as ok', [booking])
  return ok
}

const release = (booking: string) => sql('select app.release_hold($1)', [booking])
const flag = (p: Person, cause = lastWeek) =>
  sql('select app.add_priority_flag($1, $2)', [p.id, cause])
const clearFlag = (p: Person) => sql('select app.clear_priority_flag($1)', [p.id])

/**
 * Fills a session with new members through the real functions. Tier 1 books only this session,
 * tier 2 books 7pm too (which must have room), tier 3 has a real flag.
 */
async function fill(session: string, count: number, tier: 1 | 2 | 3): Promise<Person[]> {
  const people: Person[] = []
  for (let i = 0; i < count; i++) {
    const p = await member(`Filler${i}`)
    if (tier === 3) await flag(p)
    await book(p, ...(tier === 2 ? [s7, session] : [session]))
    people.push(p)
  }
  return people
}

/** A person's tier, position and whether they are in, or undefined if they aren't listed. */
async function place(p: Person, session: string) {
  const [row] = await sql(
    'select tier, "position", is_in from app.session_list($1) where person_id = $2',
    [session, p.id],
  )
  return row && { tier: row.tier, position: row.position, in: row.is_in }
}

async function playing(session: string): Promise<string[]> {
  const rows = await sql(
    'select person_id from app.session_list($1) where is_in order by "position"',
    [session],
  )
  return rows.map((r) => r.person_id)
}

async function emails(): Promise<[string, string][]> {
  const rows = await sql('select person_id, kind from app.email_queue order by id')
  return rows.map((r) => [r.person_id, r.kind])
}

const everyBooking = () => sql('select * from app.bookings order by booked_seq')
const ids = (people: Person[]) => people.map((p) => p.id)

describe('opening and closing', () => {
  test('refused at 20:59:59 Tuesday, accepted at 21:00:00', async () => {
    const ana = await member('Ana')
    await setClock('2027-01-12T20:59:59')
    await expect(book(ana, s7)).rejects.toThrow('Booking is not open yet')
    expect(await everyBooking()).toEqual([])
    await setClock('2027-01-12T21:00:00')
    expect(await book(ana, s7)).toMatchObject([{ sessionId: s7, state: 'in' }])
  })

  test('accepted at 17:29:59 Wednesday, refused at 17:30:00', async () => {
    const [ana, ben] = [await member('Ana'), await member('Ben')]
    await setClock('2027-01-13T17:29:59')
    expect(await book(ana, s7)).toMatchObject([{ sessionId: s7, state: 'in' }])
    await setClock('2027-01-13T17:30:00')
    await expect(book(ben, s7)).rejects.toThrow('Booking has closed')
    expect(await playing(s7)).toEqual([ana.id])
  })

  test('refused when the night is off, the session is disabled, or the member is paused or cannot book free', async () => {
    const ana = await member('Ana')
    await expect(book(ana, s7, s9)).rejects.toThrow('That session is not available')

    const paused = await member('Paused')
    await sql('update app.people set paused = true where id = $1', [paused.id])
    await expect(book(paused, s7)).rejects.toThrow(/^Please contact the club about your membership$/)

    const social = await makePerson('Social', { canBookFree: false })
    await expect(book(social, s7)).rejects.toThrow('cannot book free')

    const gone = await member('Gone')
    await sql('update app.people set active = false where id = $1', [gone.id])
    await expect(book(gone, s7)).rejects.toThrow('not on your account')

    await sql("update app.nights set status = 'off' where id = $1", [night])
    await expect(book(ana, s7)).rejects.toThrow('Club night is off')
    expect(await everyBooking()).toEqual([])
  })

  test('a nested list of sessions cannot skip the night checks', async () => {
    const ana = await member('Ana')
    const nested = [[s7]] as unknown as string[]
    await setClock('2027-01-12T20:59:59')
    await expect(book(ana, ...nested)).rejects.toThrow('Booking is not open yet')
    await setClock('2027-01-13T17:30:00')
    await expect(book(ana, ...nested)).rejects.toThrow('Booking has closed')
    expect(await everyBooking()).toEqual([])
  })

  test('refused for an empty list, an unknown session or sessions from two nights', async () => {
    const ana = await member('Ana')
    const other = await makeNight('2027-01-20')
    await expect(book(ana)).rejects.toThrow('Choose at least one session')
    await expect(book(ana, s7, randomUUID())).rejects.toThrow('That session is not available')
    await expect(book(ana, s7, other.s7)).rejects.toThrow('one night at a time')
    expect(await everyBooking()).toEqual([])
  })
})

describe('whose booking', () => {
  test('refused when the person does not belong to the signed-in email', async () => {
    const [ana, ben] = [await member('Ana'), await member('Ben')]
    await book(ana, s7)
    const anas = await bookingId(ana, s7)
    for (const who of [ben.email, null]) {
      await expect(
        asUser(who, 'select public.book_sessions($1, $2)', [ana.id, [s8]]),
      ).rejects.toThrow(who ? 'That person is not on your account' : 'permission denied')
    }
    // Someone else's booking and one that doesn't exist look the same.
    for (const id of [anas, randomUUID()]) {
      await expect(asUser(ben.email, 'select public.cancel_booking($1)', [id])).rejects.toThrow(
        /^Booking not found$/,
      )
    }
    expect(await everyBooking()).toHaveLength(1)
    expect(await playing(s7)).toEqual([ana.id])
  })

  test('a shared email can book each of its people separately', async () => {
    const email = 'family@example.test'
    const ana = await makePerson('Ana', { email })
    const ben = await makePerson('Ben', { email })
    expect(await book(ana, s7)).toMatchObject([{ position: 1 }])
    expect(await book(ben, s7)).toMatchObject([{ position: 2 }])
    expect(await playing(s7)).toEqual([ana.id, ben.id])
  })

  test('a member imported as Sarah@Example.test can book when signed in as sarah@example.test', async () => {
    const sarah = await makePerson('Sarah', { email: 'Sarah@Example.test' })
    for (const email of ['sarah@example.test', 'SARAH@example.test']) {
      expect(await book({ id: sarah.id, email }, s7)).toMatchObject([{ state: 'in' }])
    }
  })

  test('a stored email is never blank or untidy, and a blank sign-in email gets nobody', async () => {
    const ana = await member('Ana')
    const stored = [
      (email: string | null) =>
        sql('update app.person_private set email = $1 where person_id = $2', [email, ana.id]),
      (email: string | null) =>
        sql("insert into app.roles (email, role) values ($1, 'coach')", [email]),
    ]
    for (const store of stored) {
      for (const email of ['', 'ana@example.test ', 'Ana@example.test']) {
        await expect(store(email), JSON.stringify(email)).rejects.toMatchObject({ code: '23514' })
      }
    }
    await stored[0]!(null)
    expect(await asUser('', 'select public.my_people() as r')).toEqual([{ r: [] }])
  })

  test('my_people lists only the active people on the signed-in email', async () => {
    const email = 'family@example.test'
    const ana = await makePerson('Ana', { email })
    const guest = await makePerson('Gus', { email, kind: 'guest' })
    const gone = await makePerson('Gone', { email })
    await makePerson('Other')
    await sql('update app.people set active = false where id = $1', [gone.id])
    const mine = async (who: string) =>
      (await asUser(who, 'select public.my_people() as r'))[0].r
    expect(await mine('Family@example.test')).toEqual([
      { personId: ana.id, displayName: 'Ana', kind: 'member', canBookFree: true, paused: false },
      { personId: guest.id, displayName: 'Gus', kind: 'guest', canBookFree: false, paused: false },
    ])
    expect(await mine('nobody@example.test')).toEqual([])
  })
})

describe('tiers', () => {
  test('both sent together: the first one chosen is tier 1, whichever starts first', async () => {
    const [ana, ben] = [await member('Ana'), await member('Ben')]
    expect(await book(ben, s8, s7)).toMatchObject([
      { sessionId: s7, tier: 2, state: 'in_for_now' },
      { sessionId: s8, tier: 1, state: 'in' },
    ])
    await cancel(ben, s7)
    await cancel(ben, s8)
    expect(await book(ana, s7, s8)).toEqual([
      { bookingId: await bookingId(ana, s7), sessionId: s7, tier: 1, position: 1, state: 'in' },
      { bookingId: await bookingId(ana, s8), sessionId: s8, tier: 2, position: 1, state: 'in_for_now' },
    ])
    expect(await emails()).toEqual([])
  })

  test('8pm booked first, then 7pm: 8pm is tier 1, 7pm is tier 2', async () => {
    const ana = await member('Ana')
    await book(ana, s8)
    expect(await book(ana, s7)).toMatchObject([
      { sessionId: s7, tier: 2, state: 'in_for_now' },
      { sessionId: s8, tier: 1, state: 'in' },
    ])
  })

  test('booking twice gives one booking and keeps tier_seq', async () => {
    const ana = await member('Ana')
    const first = await book(ana, s7, s7)
    const rows = await everyBooking()
    expect(rows).toHaveLength(1)
    expect(await book(ana, s7)).toEqual(first)
    expect(await everyBooking()).toEqual(rows)
  })

  test('cancel then rebook goes behind people who booked in between', async () => {
    const [ana, ben] = [await member('Ana'), await member('Ben')]
    await book(ana, s7)
    expect(await cancel(ana, s7)).toEqual([])
    await book(ben, s7)
    await book(ana, s7)
    expect(await playing(s7)).toEqual([ben.id, ana.id])
  })

  test('a flagged member ranks below tier 2, even for their first session', async () => {
    const [ana, ben] = [await member('Ana'), await member('Ben')]
    await flag(ana)
    expect(await book(ana, s8)).toMatchObject([{ tier: 3, state: 'in_for_now' }])
    await book(ben, s7, s8)
    expect(await place(ben, s8)).toEqual({ tier: 2, position: 1, in: true })
    expect(await place(ana, s8)).toEqual({ tier: 3, position: 2, in: true })
  })

  test('a night that is called off causes no low priority', async () => {
    const ana = await member('Ana')
    await flag(ana)
    await sql("update app.nights set status = 'off' where id = $1", [lastWeek])
    expect(await book(ana, s7)).toMatchObject([{ tier: 1, state: 'in' }])
  })

  test('a flag applies to the next night that is on, then no longer applies, booked or not', async () => {
    const off = await makeNight('2027-01-20')
    await sql("update app.nights set status = 'off' where id = $1", [off.nightId])
    const next = await makeNight('2027-01-27')
    const later = await makeNight('2027-02-03')
    const [booked, skipped] = [await member('Booked'), await member('Skipped')]
    await flag(booked, night) // caused on 13 January, so it waits for the 27th
    await flag(skipped, night)

    await setClock('2027-01-26T21:00:00')
    expect(await book(booked, next.s7)).toMatchObject([{ tier: 3 }])

    await setClock('2027-02-02T21:00:00')
    expect(await book(booked, later.s7)).toMatchObject([{ tier: 1 }])
    expect(await book(skipped, later.s7)).toMatchObject([{ tier: 1 }])
  })
})

describe('bumping', () => {
  test('32 extras in: a first-session member bumps the last extra, and one "bumped" email is queued', async () => {
    const extras = await fill(s8, 32, 2)
    expect(await playing(s8)).toEqual(ids(extras))
    const ana = await member('Ana')
    expect(await book(ana, s8)).toMatchObject([{ tier: 1, position: 1, state: 'in' }])
    expect(await playing(s8)).toEqual([ana.id, ...ids(extras).slice(0, 31)])
    expect(await place(extras[31], s8)).toEqual({ tier: 2, position: 33, in: false })
    expect(await emails()).toEqual([[extras[31].id, 'bumped']])
  })

  test('32 tier 1 in: the next first-session member is waitlisted and nobody is bumped', async () => {
    const first = await fill(s8, 32, 1)
    const ana = await member('Ana')
    expect(await book(ana, s8)).toMatchObject([{ tier: 1, position: 33, state: 'waitlisted' }])
    expect(await playing(s8)).toEqual(ids(first))
    expect(await emails()).toEqual([])
  })

  test('cancelling lets the first waitlisted person in and queues one "promoted" email', async () => {
    const first = await fill(s8, 32, 1)
    const [ana, ben] = [await member('Ana'), await member('Ben')]
    await book(ana, s8)
    await book(ben, s8)
    await cancel(first[0], s8)
    expect(await place(ana, s8)).toEqual({ tier: 1, position: 32, in: true })
    expect(await place(ben, s8)).toEqual({ tier: 1, position: 33, in: false })
    expect(await emails()).toEqual([[ana.id, 'promoted']])
  })

  test('a booking bumped, promoted and bumped again queues two "bumped" emails', async () => {
    const last = (await fill(s8, 32, 2))[31]
    const [ana, ben] = [await member('Ana'), await member('Ben')]
    await book(ana, s8)
    await cancel(ana, s8)
    await book(ben, s8)
    expect(await place(last, s8)).toMatchObject({ in: false })
    expect(await emails()).toEqual([
      [last.id, 'bumped'],
      [last.id, 'promoted'],
      [last.id, 'bumped'],
    ])
  })
})

describe('tier 1 places are never lost to someone else', () => {
  /** 8pm is full of tier 1, the last a paid guest. Ana holds 7pm, is waitlisted for 8pm, and cancels 7pm. */
  async function anaMovesUp() {
    const first = await fill(s8, 31, 1)
    const guest = await visitor()
    await confirm(await hold(guest))
    const ana = await member('Ana')
    await book(ana, s7, s8)
    expect(await place(ana, s8)).toEqual({ tier: 2, position: 33, in: false })
    await cancel(ana, s7)
    return { first, guest, ana }
  }

  test('cancelling 7pm moves 8pm to tier 1, behind a guest who already paid', async () => {
    const { guest, ana } = await anaMovesUp()
    expect(await place(guest, s8)).toEqual({ tier: 1, position: 32, in: true })
    expect(await place(ana, s8)).toEqual({ tier: 1, position: 33, in: false })
    expect(await emails()).toEqual([])
  })

  test('...and Ana gets the next free 8pm place ahead of a first-session member who booked after she moved up', async () => {
    const { first, ana } = await anaMovesUp()
    const ben = await member('Ben')
    await book(ben, s8)
    await cancel(first[0], s8)
    expect(await place(ana, s8)).toEqual({ tier: 1, position: 32, in: true })
    expect(await place(ben, s8)).toEqual({ tier: 1, position: 33, in: false })
    expect(await emails()).toEqual([[ana.id, 'promoted']])
  })

  test('7pm waitlisted, so 8pm becomes tier 1; when 7pm opens, 8pm stays tier 1 and in', async () => {
    const first = await fill(s7, 32, 1)
    const ana = await member('Ana')
    expect(await book(ana, s7)).toMatchObject([{ tier: 1, state: 'waitlisted' }])
    expect(await book(ana, s8)).toMatchObject([
      { sessionId: s7, tier: 2, state: 'waitlisted' },
      { sessionId: s8, tier: 1, state: 'in' },
    ])
    await cancel(first[0], s7)
    expect(await place(ana, s7)).toEqual({ tier: 2, position: 32, in: true })
    expect(await place(ana, s8)).toEqual({ tier: 1, position: 1, in: true })
    expect(await emails()).toEqual([[ana.id, 'promoted']])
  })

  test('a flag added after booking leaves existing tiers alone', async () => {
    const ana = await member('Ana')
    await book(ana, s7, s8)
    const before = await everyBooking()
    await flag(ana)
    expect(await everyBooking()).toEqual(before)
  })

  /** Ana, flagged, books both sessions, then two others join 7pm. */
  async function flaggedAna() {
    const ana = await member('Ana')
    await flag(ana)
    await book(ana, s7, s8)
    await fill(s7, 2, 1)
    expect(await place(ana, s7)).toEqual({ tier: 3, position: 3, in: true })
    return ana
  }

  test("clearing a flag on a member booked for 7pm and 8pm: 7pm goes to the back of tier 1, 8pm to tier 2", async () => {
    const ana = await flaggedAna()
    const ben = await member('Ben')
    await clearFlag(ana)
    await book(ben, s7)
    expect(await place(ana, s7)).toEqual({ tier: 1, position: 3, in: true })
    expect(await place(ben, s7)).toEqual({ tier: 1, position: 4, in: true })
    expect(await place(ana, s8)).toEqual({ tier: 2, position: 1, in: true })
    expect(await emails()).toEqual([])
  })

  test("clearing a flag at 17:30 changes nobody's place for that night", async () => {
    const ana = await flaggedAna()
    const guest = await visitor()
    const held = await hold(guest)
    const before = await everyBooking()
    await setClock('2027-01-13T17:30:00')
    await clearFlag(ana)
    expect(await everyBooking()).toEqual(before)
    const [{ cleared }] = await sql('select cleared_at is not null as cleared from app.priority_flags')
    expect(cleared).toBe(true)
    // A payment settled after closing must not apply the clear either.
    await confirm(held)
    expect(await place(ana, s7)).toEqual({ tier: 3, position: 3, in: true })
    expect(await place(ana, s8)).toEqual({ tier: 3, position: 2, in: true })
    expect(await emails()).toEqual([])
  })
})

describe('guests', () => {
  test('a held place is refused when active tier 1 plus holds is 32', async () => {
    await fill(s8, 31, 1)
    await hold(await visitor())
    await expect(hold(await visitor())).rejects.toThrow('8pm is full this week')
    expect(await everyBooking()).toHaveLength(32)
  })

  test('a hold bumps no extra; confirming it bumps exactly one', async () => {
    const extras = await fill(s8, 32, 2)
    const guest = await visitor()
    const held = await hold(guest)
    const [row] = await sql(
      `select status, tier, is_guest, hold_expires_at = app.now() + interval '30 minutes' as half_hour
       from app.bookings where id = $1`,
      [held],
    )
    expect(row).toEqual({ status: 'held', tier: 1, is_guest: true, half_hour: true })
    expect(await playing(s8)).toEqual(ids(extras))
    expect(await place(guest, s8)).toBeUndefined()
    expect(await emails()).toEqual([])

    expect(await confirm(held)).toBe(true)
    expect(await playing(s8)).toEqual([guest.id, ...ids(extras).slice(0, 31)])
    expect(await emails()).toEqual([[extras[31].id, 'bumped']])
  })

  test('31 tier 1 plus one hold: a new member waits, the guest confirms and is in', async () => {
    await fill(s8, 31, 1)
    const guest = await visitor()
    const held = await hold(guest)
    const ana = await member('Ana')
    expect(await book(ana, s8)).toMatchObject([{ tier: 1, state: 'waitlisted' }])
    expect(await confirm(held)).toBe(true)
    expect(await place(guest, s8)).toEqual({ tier: 1, position: 32, in: true })
    expect(await place(ana, s8)).toEqual({ tier: 1, position: 33, in: false })
    expect(await emails()).toEqual([])
  })

  test('releasing a hold lets that waiting member in', async () => {
    await fill(s8, 31, 1)
    const guest = await visitor()
    const held = await hold(guest)
    const ana = await member('Ana')
    await book(ana, s8)
    await release(held)
    expect(await place(ana, s8)).toEqual({ tier: 1, position: 32, in: true })
    expect(await place(guest, s8)).toBeUndefined()
    expect(await emails()).toEqual([[ana.id, 'promoted']])
  })

  test('confirming twice returns true both times and changes nothing the second time', async () => {
    await fill(s8, 32, 2)
    const held = await hold(await visitor())
    expect(await confirm(held)).toBe(true)
    const before = [await everyBooking(), await emails()]
    expect(await confirm(held)).toBe(true)
    await release(held) // a paid place is not a hold any more
    expect([await everyBooking(), await emails()]).toEqual(before)
  })

  test('confirming a released hold returns false and adds nobody', async () => {
    const guest = await visitor()
    const held = await hold(guest)
    await release(held)
    expect(await confirm(held)).toBe(false)
    expect(await confirm(randomUUID())).toBe(false)
    expect(await playing(s8)).toEqual([])
  })

  test('a hold taken before closing can still be confirmed or released at 17:31', async () => {
    const [paid, unpaid] = [await visitor(), await visitor()]
    const paidHold = await hold(paid)
    const unpaidHold = await hold(unpaid)
    await setClock('2027-01-13T17:31:00') // long after both holds expired
    expect(await confirm(paidHold)).toBe(true)
    await release(unpaidHold)
    expect(await playing(s8)).toEqual([paid.id])
    expect((await everyBooking()).map((b) => b.status)).toEqual(['active', 'cancelled'])
  })

  test('a waitlisted tier 1 member behind an unpaid hold does not cause an extra to be bumped', async () => {
    await fill(s8, 31, 1)
    const [extra] = await fill(s8, 1, 2)
    await hold(await visitor())
    const ana = await member('Ana')
    await book(ana, s8)
    expect(await place(ana, s8)).toMatchObject({ tier: 1, in: false })
    expect(await place(extra, s8)).toMatchObject({ tier: 2, in: true })
    expect(await emails()).toEqual([])
  })

  test('a member who cannot book free can hold a guest place, and cannot cancel it with cancel_booking', async () => {
    const social = await makePerson('Social', { canBookFree: false })
    const held = await hold(social)
    await expect(cancel(social, s8)).rejects.toThrow('Guest places cannot be cancelled here')
    await confirm(held)
    await expect(cancel(social, s8)).rejects.toThrow('Guest places cannot be cancelled here')
    expect(await playing(s8)).toEqual([social.id])
  })

  test('a hold is refused for 7pm, for 9pm, before opening and after closing', async () => {
    const guest = await visitor()
    await sql('update app.sessions set enabled = true where id = $1', [s9])
    await expect(hold(guest, s7)).rejects.toThrow('only for the 8pm session')
    await expect(hold(guest, s9)).rejects.toThrow('only for the 8pm session')
    await setClock('2027-01-12T20:59:59')
    await expect(hold(guest)).rejects.toThrow('Booking is not open yet')
    await setClock('2027-01-13T17:30:00')
    await expect(hold(guest)).rejects.toThrow('Booking has closed')
    expect(await everyBooking()).toEqual([])
  })

  test('a hold is refused for a free member, a second time, or on a night that is off', async () => {
    const guest = await visitor()
    await expect(hold(await member())).rejects.toThrow('can book free')
    await hold(guest)
    await expect(hold(guest)).rejects.toThrow('already')
    await sql("update app.nights set status = 'off' where id = $1", [night])
    await expect(hold(await visitor())).rejects.toThrow('Club night is off')
  })

  test('the payment service can take, confirm and release a guest place', async () => {
    const guest = await visitor()
    const client = new pg.Client('postgresql://postgres:postgres@127.0.0.1:54322/postgres')
    await client.connect()
    try {
      await client.query('set role service_role')
      const { rows } = await client.query('select app.hold_guest_place($1, $2) as id', [guest.id, s8])
      await client.query('select app.release_hold($1)', [rows[0].id])
      const confirmed = await client.query('select app.confirm_guest_place($1) as ok', [rows[0].id])
      expect(confirmed.rows).toEqual([{ ok: false }])
    } finally {
      await client.end()
    }
  })

  const pause = (p: Person) => sql('update app.people set paused = true where id = $1', [p.id])

  test('a paused person cannot take a hold, and is told only to contact the club', async () => {
    for (const p of [await visitor(), await member('Free')]) {
      await pause(p)
      await expect(hold(p)).rejects.toThrow(/^Please contact the club about your membership$/)
    }
    expect(await everyBooking()).toEqual([])
  })

  test('a hold taken before the person was paused can still be confirmed', async () => {
    const guest = await visitor()
    const held = await hold(guest)
    await pause(guest)
    expect(await confirm(held)).toBe(true)
    expect(await playing(s8)).toEqual([guest.id])
  })

  test('booking a session already held or paid for as a guest refuses the whole call', async () => {
    const social = await makePerson('Social', { canBookFree: false })
    const held = await hold(social)
    await sql('update app.people set can_book_free = true where id = $1', [social.id])
    for (const status of ['held', 'active']) {
      if (status === 'active') await confirm(held)
      await expect(book(social, s7, s8)).rejects.toThrow(
        /^You already have a guest place for that session$/,
      )
      expect((await everyBooking()).map((b) => b.status)).toEqual([status])
    }
    expect(await book(social, s7)).toEqual(await book(social, s7))
  })

  test('cancel is refused at 17:30:00 and for a guest booking', async () => {
    const ana = await member('Ana')
    await book(ana, s7)
    const guest = await visitor()
    await confirm(await hold(guest))
    await expect(cancel(guest, s8)).rejects.toThrow('Guest places cannot be cancelled here')
    await setClock('2027-01-13T17:30:00')
    await expect(cancel(ana, s7)).rejects.toThrow('Booking has closed')
    expect((await everyBooking()).map((b) => b.status)).toEqual(['active', 'active'])
  })
})

describe('a night that is called off', () => {
  const callOff = () => sql("update app.nights set status = 'off' where id = $1", [night])
  const tiers = () =>
    sql("select id, tier, tier_seq from app.bookings where status <> 'cancelled' order by booked_seq")

  test('cancelling still works, but nobody moves up or is emailed', async () => {
    const [first] = await fill(s7, 32, 1)
    const ana = await member('Ana')
    await book(ana, s7)
    await book(ana, s8)
    await callOff()
    const kept = (await tiers()).slice(1) // all but the booking about to be cancelled
    await cancel(first, s7)
    expect(await tiers()).toEqual(kept)
    expect(await emails()).toEqual([])
  })

  test('a cancel that would change tiers changes none', async () => {
    const [ana, ben] = [await member('Ana'), await member('Ben')]
    await book(ana, s7, s8)
    await flag(ben)
    await book(ben, s8)
    await callOff()
    await cancel(ana, s7)
    // Were settle to run, Ana would move to tier 1 and Ben, whose flag skips this night, to tier 2.
    expect(await place(ana, s8)).toMatchObject({ tier: 2 })
    expect(await place(ben, s8)).toMatchObject({ tier: 3 })
    expect(await emails()).toEqual([])
  })

  test('releasing still works, but nobody is emailed', async () => {
    await fill(s8, 31, 1)
    const held = await hold(await visitor())
    const ana = await member('Ana')
    await book(ana, s8)
    await callOff()
    await release(held)
    expect((await everyBooking()).map((b) => b.status)).toContain('cancelled')
    expect(await emails()).toEqual([])
  })

  test('confirming a hold returns false, twice, and cancels it', async () => {
    await fill(s8, 32, 2)
    const held = await hold(await visitor())
    await callOff()
    const before = await tiers()
    expect(await confirm(held)).toBe(false)
    expect(await confirm(held)).toBe(false)
    const [row] = await sql(
      'select status, cancelled_at is not null as stamped from app.bookings where id = $1',
      [held],
    )
    expect(row).toEqual({ status: 'cancelled', stamped: true })
    expect(await tiers()).toEqual(before.filter((b) => b.id !== held))
    expect(await emails()).toEqual([])
  })

  test('confirming a place already paid for returns true and leaves it alone', async () => {
    const held = await hold(await visitor())
    await confirm(held)
    await callOff()
    const before = await everyBooking()
    expect(await confirm(held)).toBe(true)
    expect(await everyBooking()).toEqual(before)
  })

  test('clearing a flag changes no tiers and queues nothing', async () => {
    const ana = await member('Ana')
    await flag(ana)
    await book(ana, s7, s8)
    await callOff()
    const before = await everyBooking()
    await clearFlag(ana)
    expect(await everyBooking()).toEqual(before)
    expect(await emails()).toEqual([])
  })
})

/**
 * Holds the night lock while `call` starts, checks that the call waits for it, runs `meanwhile`,
 * then lets go and returns the call's result.
 */
async function behindTheLock<T>(
  call: () => Promise<T>,
  meanwhile: (locker: pg.Client) => Promise<unknown> = async () => {},
): Promise<T> {
  const locker = new pg.Client('postgresql://postgres:postgres@127.0.0.1:54322/postgres')
  await locker.connect()
  try {
    await locker.query('begin')
    await locker.query('select 1 from app.nights where id = $1 for update', [night])
    const [{ pid }] = (await locker.query('select pg_backend_pid() as pid')).rows
    let finished = false
    const result = call().finally(() => (finished = true))
    result.catch(() => {}) // awaited below
    for (let waiting = false; !waiting; ) {
      expect(finished, 'the call did not wait for the night lock').toBe(false)
      const rows = await sql('select 1 from pg_stat_activity where $1 = any (pg_blocking_pids(pid))', [
        pid,
      ])
      waiting = rows.length > 0
    }
    await meanwhile(locker)
    await locker.query('commit')
    return await result
  } finally {
    await locker.end()
  }
}

describe('waiting for the night lock', () => {
  test('a booking that waited past 17:30 is refused', async () => {
    const ana = await member('Ana')
    await setClock('2027-01-13T17:29:59')
    await expect(
      behindTheLock(
        () => book(ana, s7),
        () => setClock('2027-01-13T17:30:00'),
      ),
    ).rejects.toThrow('Booking has closed')
    expect(await everyBooking()).toEqual([])
  })

  test('cancel, confirm and release wait', async () => {
    const ana = await member('Ana')
    await book(ana, s7)
    expect(await behindTheLock(() => cancel(ana, s7))).toEqual([])
    const paid = await hold(await visitor())
    expect(await behindTheLock(() => confirm(paid))).toBe(true)
    const unpaid = await hold(await visitor())
    await behindTheLock(() => release(unpaid))
    expect((await everyBooking()).map((b) => b.status)).toEqual(['cancelled', 'active', 'cancelled'])
  })

  test('adding a flag waits, so it cannot land in the middle of a booking', async () => {
    const ana = await member('Ana')
    await behindTheLock(() => flag(ana))
    expect(await book(ana, s7)).toMatchObject([{ tier: 3 }])
  })

  test('clearing a flag waits, then sees a flag added while it waited', async () => {
    const ana = await member('Ana')
    await behindTheLock(
      () => clearFlag(ana),
      (locker) =>
        locker.query('insert into app.priority_flags (person_id, cause_night_id) values ($1, $2)', [
          ana.id,
          lastWeek,
        ]),
    )
    expect(await book(ana, s7)).toMatchObject([{ tier: 1 }])
  })
})

// Real races. They fail if hold_guest_place or book_sessions stops taking the night lock.
describe('at the same moment', () => {
  test('only one of many guests gets the last 8pm place', async () => {
    await fill(s8, 31, 1)
    const guests = await Promise.all(Array.from({ length: 12 }, visitor))
    const results = await Promise.allSettled(guests.map((g) => hold(g)))
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(await everyBooking()).toHaveLength(32)
  })

  test('each member who books bumps one extra, with one email each', async () => {
    const extras = await fill(s8, 32, 2)
    const people = await Promise.all(Array.from({ length: 12 }, () => member('Rush')))
    await Promise.all(people.map((p) => book(p, s8)))
    expect((await emails()).sort()).toEqual(
      ids(extras.slice(20))
        .map((id) => [id, 'bumped'])
        .sort(),
    )
  })

  // Checks the outcome only: the window is too small to catch a missing lock, which the
  // 'a flag waits' tests above do.
  test('a flag set or cleared as members book leaves tiers that match the rules', async () => {
    const people = await Promise.all(Array.from({ length: 12 }, () => member('Rush')))
    const toClear = people.slice(6)
    for (const p of toClear) await flag(p)
    // Open the connections first, so the calls really do start together.
    await Promise.all(Array.from({ length: 20 }, () => sql('select pg_sleep(0.05)')))
    const booked = await Promise.all(
      people.map(async (p, i) => {
        const change = () => (i < 6 ? flag(p) : clearFlag(p))
        // Half of each kind fires the flag change first.
        if (i % 2) return (await Promise.all([change(), book(p, s7, s8)]))[1]
        return (await Promise.all([book(p, s7, s8), change()]))[0]
      }),
    )
    for (const [i, p] of people.entries()) {
      const tiers = [(await place(p, s7))!.tier, (await place(p, s8))!.tier]
      // Cleared: as if never flagged. Set: low priority for both if it landed first, else neither.
      const flaggedFirst = i < 6 && booked[i]![0].tier === 3
      expect(tiers).toEqual(flaggedFirst ? [3, 3] : [1, 2])
      if (i < 6) expect(tiers).toEqual(booked[i]!.map((b) => b.tier))
    }
  })
})
