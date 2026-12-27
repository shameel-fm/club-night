// The 9pm rush: many people booking at the same moment, on separate connections.
//
// Hosted Supabase cancels any statement from `authenticated` after 8s by default:
// https://supabase.com/docs/guides/database/postgres/timeouts
// These tests don't get that limit (`set local role` doesn't apply a role's statement_timeout),
// so the 2s check on the 7pm rush is the guard.
//
// Positions and "32 in" are worked out when a list is read, so they look right even if bookings
// race. What a race does break is what people were told: the position or "in" each call returned.
import { beforeEach, expect, test } from 'vitest'
import { asUser, makeNight, makePerson, resetData, setClock, sql } from './helpers.js'

type Person = { id: string; email: string }
type Booked = { bookingId: string; sessionId: string; position: number; state: string }

let night: string
let s7: string
let s8: string

beforeEach(async () => {
  await resetData()
  ;({ nightId: night, s7, s8 } = await makeNight('2027-01-13'))
  await setClock('2027-01-12T21:00:00') // booking has just opened
})

const people = (count: number, kind: 'member' | 'guest' = 'member') =>
  Promise.all(Array.from({ length: count }, (_, i) => makePerson(`P${i}`, { kind })))

/** Opens all 20 pooled connections, so calls fired next start together. */
const warm = () => Promise.all(Array.from({ length: 20 }, () => sql('select pg_sleep(0.05)')))

/** Like Promise.all, but lets every call finish before failing, so none runs into the next test. */
async function together<T>(calls: Promise<T>[]): Promise<T[]> {
  const results = await Promise.allSettled(calls)
  return results.map((r) => {
    if (r.status === 'rejected') throw r.reason
    return r.value
  })
}

/**
 * A public booking function called as this person. `ms` is how long it ran once its connection
 * started it, including waiting for the night lock. `firedMs` also has the wait for a connection.
 */
async function call(p: Person, fn: string, params: unknown[]) {
  const fired = performance.now()
  const [row] = await asUser(
    p.email,
    `select ${fn} as r, extract(epoch from clock_timestamp() - statement_timestamp()) * 1000 as ms`,
    params,
  )
  return { r: row.r as Booked[], ms: Number(row.ms), firedMs: performance.now() - fired }
}

const book = (p: Person, ...sessions: string[]) =>
  call(p, 'public.book_sessions($1, $2)', [p.id, sessions])

function logTimes(label: string, calls: { ms: number; firedMs: number }[]) {
  const worst = (key: 'ms' | 'firedMs') => Math.round(Math.max(...calls.map((c) => c[key])))
  console.log(
    `${label}: ${calls.length} calls, worst ${worst('ms')}ms running, ${worst('firedMs')}ms from fired`,
  )
}

/** Every listed booking, after checking each list is numbered 1..n in rank order with at most 32 in. */
async function lists(): Promise<any[]> {
  const rows = await sql(
    `select s.id as session, l.booking_id as id, l.person_id as person, l.tier, l."position",
       l.is_in, b.tier_seq::int as seq
     from app.sessions s
     cross join lateral app.session_list(s.id) l
     join app.bookings b on b.id = l.booking_id
     where s.night_id = $1
     order by s.starts_at, l."position"`,
    [night],
  )
  for (const session of [s7, s8]) {
    const list = rows.filter((r) => r.session === session)
    expect(list.map((r) => r.position)).toEqual(list.map((_, i) => i + 1))
    const ranked = [...list].sort((a, b) => a.tier - b.tier || a.seq - b.seq)
    expect(list).toEqual(ranked)
    expect(list.filter((r) => r.is_in).length).toBeLessThanOrEqual(32)
  }
  return rows
}

/** Everyone told they were "in" still is, at tier 1. */
function expectPromisesKept(rows: any[], responses: Booked[]) {
  for (const b of responses.filter((r) => r.state === 'in')) {
    expect(rows.find((r) => r.id === b.bookingId)).toMatchObject({ tier: 1, is_in: true })
  }
}

/** Members (not guests) whose number of tier 1 bookings isn't exactly one. */
const notOneTier1 = () =>
  sql(
    `select person_id from app.bookings where status <> 'cancelled' and not is_guest
     group by person_id having count(*) filter (where tier = 1) <> 1`,
  )

test('calls at 20:59:59 are all refused and leave nothing behind', async () => {
  const members = await people(40)
  await setClock('2027-01-12T20:59:59')
  await warm()
  const results = await Promise.allSettled(members.map((p) => book(p, s7, s8)))
  expect(results.map((r) => r.status === 'rejected' && r.reason.message)).toEqual(
    members.map(() => 'Booking is not open yet'),
  )
  expect(await sql('select * from app.bookings')).toEqual([])
  expect(await sql('select * from app.email_queue')).toEqual([])
})

test('100 members book 7pm at once: 100 bookings, exactly 32 in, positions 1..100 with no gaps', async () => {
  const members = await people(100)
  await warm()
  const calls = await together(members.map((p) => book(p, s7)))
  logTimes('100 at 7pm', calls)

  const rows = await lists()
  expect(rows).toHaveLength(100)
  expect(rows.filter((r) => r.is_in)).toHaveLength(32)
  // Each person was told the position they really have, so no two were told the same one.
  expect(calls.map((c) => c.r[0].position)).toEqual(
    members.map((p) => rows.find((r) => r.person === p.id).position),
  )
  expect(calls.filter((c) => c.r[0].state === 'in')).toHaveLength(32)
  expectPromisesKept(rows, calls.flatMap((c) => c.r))
  expect(Math.max(...calls.map((c) => c.ms))).toBeLessThan(2000)
}, 30_000)

test('60 members book 7pm+8pm while 40 book only 8pm: at 8pm all in-places go to tier 1 first, never over 32', async () => {
  const members = await people(100)
  await warm()
  // Three of every five book both, so the two kinds arrive mixed together.
  const calls = await together(members.map((p, i) => (i % 5 < 3 ? book(p, s7, s8) : book(p, s8))))
  logTimes('60 both + 40 8pm only', calls)

  const rows = await lists()
  expect(rows.filter((r) => r.session === s7)).toHaveLength(60)
  expect(rows.filter((r) => r.session === s8)).toHaveLength(100)
  for (const session of [s7, s8]) {
    const playing = rows.filter((r) => r.session === session && r.is_in)
    expect(playing.map((r) => r.tier)).toEqual(Array(32).fill(1))
  }
  expect(await notOneTier1()).toEqual([])
  expectPromisesKept(rows, calls.flatMap((c) => c.r))
}, 30_000)

test('40 guests try to hold the last 3 tier 1 places: exactly 3 succeed', async () => {
  const members = await people(29)
  const guests = await people(40, 'guest')
  await together(members.map((p) => book(p, s8)))
  await warm()
  // For the payment service, not signed-in users, so this runs as the owner.
  const results = await Promise.allSettled(
    guests.map((p) => sql('select app.hold_guest_place($1, $2)', [p.id, s8])),
  )
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3)
  expect(results.flatMap((r) => (r.status === 'rejected' ? [r.reason.message] : []))).toEqual(
    Array(37).fill('8pm is full this week'),
  )
  expect(await sql("select 1 from app.bookings where status = 'held'")).toHaveLength(3)
}, 30_000)

// The seed fixes the random draws, not the order the calls arrive in.
const SEED = 20270113
const ROUNDS = 50

/** A small seeded random number generator (mulberry32), giving numbers in [0, 1). */
function seeded(seed: number) {
  return () => {
    let t = (seed = (seed + 0x6d2b79f5) | 0)
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// What is protected: a tier 1 booking that is in stays tier 1 and in, in the same session, until
// that booking is cancelled. settle only moves members who have no tier 1 place that is in, so a
// place only goes if its owner cancels it. A member's other bookings are not protected: after they
// cancel, the one that becomes tier 1 goes to the back of that list, and waitlisted tier 1
// bookings can move between their sessions.
test('50 rounds of random book, cancel, hold, confirm and release: after each, no session is over 32 and nobody loses a tier 1 place unless they cancelled', async () => {
  const random = seeded(SEED)
  const pick = <T>(from: T[], r: number) => from[Math.floor(r * from.length)]
  const members = await people(60)
  const guests = await people(20, 'guest')
  const protectedIds = new Set<string>()
  const cancelled = new Set<string>() // ids a member asked to cancel
  const confirmed = new Set<string>()
  const releaseCalls = new Set<string>() // ids passed to release_hold
  const refused = new Set<string>() // ids confirm_guest_place said no to
  const done = { waitlisted: 0, hold: 0, full: 0, confirmRefused: 0 }
  let lastHoldRound = 0
  await warm()

  for (let round = 1; round <= ROUNDS; round++) {
    try {
      // Targets come from the bookings as the round starts. Every operation draws three numbers,
      // used or not, so the database can't shift what the seed picks next.
      const before = await sql(
        'select id, person_id, session_id, status from app.bookings order by booked_seq',
      )
      const operations = Array.from({ length: 30 }, () => [random(), random(), random()]).map(
        ([kind, who, which]) => async () => {
          const member = pick(members, who)
          const guest = pick(guests, who)
          const theirs = before.findLast((b) => b.person_id === guest.id)?.id
          let responses: Booked[] = []
          if (kind < 0.4) {
            responses = (await book(member, ...pick([[s7], [s8], [s7, s8]], which))).r
          } else if (kind < 0.65) {
            const target = pick(
              before.filter((b) => b.person_id === member.id && b.status === 'active'),
              which,
            )
            if (!target) return
            cancelled.add(target.id)
            responses = (await call(member, 'public.cancel_booking($1)', [target.id])).r
          } else if (kind < 0.8) {
            try {
              await sql('select app.hold_guest_place($1, $2)', [guest.id, s8])
              done.hold++
              lastHoldRound = round
            } catch (error: any) {
              const full = error.message === '8pm is full this week'
              const twice = error.message.startsWith('You already have a place or a payment')
              if (error.code !== 'P0001' || !(full || twice)) throw error
              if (full) done.full++
            }
          } else if (theirs && kind < 0.83) {
            const [{ ok }] = await sql('select app.confirm_guest_place($1) as ok', [theirs])
            if (ok) confirmed.add(theirs)
            else {
              refused.add(theirs)
              done.confirmRefused++
            }
          } else if (theirs) {
            releaseCalls.add(theirs)
            await sql('select app.release_hold($1)', [theirs])
          }
          for (const r of responses) {
            if (r.state === 'in') protectedIds.add(r.bookingId)
            if (r.state === 'waitlisted') done.waitlisted++
          }
        },
      )
      await together(operations.map((run) => run()))

      const rows = await lists()
      const gone = new Set(
        (await sql("select id from app.bookings where status = 'cancelled'")).map((b) => b.id),
      )
      // A tier 1 booking only waits once all 32 tier 1 places are taken, held ones included.
      const held = await sql(
        "select session_id as session from app.bookings where tier = 1 and status = 'held'",
      )
      for (const session of [s7, s8]) {
        const joined = rows.filter((r) => r.session === session && r.tier === 1)
        if (joined.every((r) => r.is_in)) continue
        const taken =
          joined.filter((r) => r.is_in).length + held.filter((h) => h.session === session).length
        expect(taken, 'tier 1 waitlisted with a place free').toBe(32)
      }
      // Only a release cancels a guest booking, so a refusal or cancellation means one was asked for.
      const cancelledGuests = await sql(
        "select id from app.bookings where is_guest and status = 'cancelled'",
      )
      for (const id of [...refused, ...cancelledGuests.map((b) => b.id)]) {
        expect(releaseCalls, 'guest booking refused or cancelled without a release').toContain(id)
      }
      for (const id of confirmed) {
        expect(rows.find((r) => r.id === id), 'confirmed guest').toMatchObject({ is_in: true })
      }
      for (const id of protectedIds) {
        if (gone.has(id)) {
          expect(cancelled, 'lost without cancelling').toContain(id)
          protectedIds.delete(id)
        } else {
          expect(rows.find((r) => r.id === id), 'protected place').toMatchObject({
            tier: 1,
            is_in: true,
          })
        }
      }
      for (const r of rows) if (r.tier === 1 && r.is_in) protectedIds.add(r.id)
      expect(await notOneTier1()).toEqual([])
    } catch (error: any) {
      error.message = `seed ${SEED}, round ${round}: ${error.code ?? ''} ${error.message}`
      throw error
    }
  }

  // Repeat confirms and releases do nothing, so count the holds that really changed. The night
  // is never called off, so release is the only way a guest booking gets cancelled.
  const [{ released }] = await sql(
    "select count(*)::int as released from app.bookings where is_guest and status = 'cancelled'",
  )
  const reached = { ...done, cancel: cancelled.size, confirmed: confirmed.size, released }
  console.log(`random rounds, seed ${SEED}:`, reached, `last hold in round ${lastHoldRound}`)
  // The run has to have reached the cases it is meant to test. How often it does depends on the
  // arrival order, which the seed doesn't fix. A confirm has to beat the release, so one will do.
  for (const [what, count] of Object.entries(reached)) {
    expect(count, what).toBeGreaterThan(what === 'confirmed' ? 0 : 5)
  }
}, 60_000)
