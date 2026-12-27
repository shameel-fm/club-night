import { randomUUID } from 'node:crypto'
import pg from 'pg'
import { afterAll } from 'vitest'

// The local Supabase database, on the port set in supabase/config.toml.
const pool = new pg.Pool({
  connectionString: 'postgresql://postgres:postgres@127.0.0.1:54322/postgres',
  max: 20,
})

afterAll(() => pool.end())

/** Runs a query as the database owner. */
export async function sql(text: string, params?: unknown[]): Promise<any[]> {
  return (await pool.query(text, params)).rows
}

/** Runs a query as a signed-in user with this email, or as a visitor when null. */
export async function asUser(
  email: string | null,
  text: string,
  params?: unknown[],
): Promise<any[]> {
  const role = email === null ? 'anon' : 'authenticated'
  const claims = JSON.stringify(email === null ? { role } : { role, email })
  const client = await pool.connect()
  let broken: Error | undefined
  try {
    // Both settings are local to the transaction, so the pooled connection comes back clean.
    await client.query('begin')
    await client.query("select set_config('request.jwt.claims', $1, true)", [claims])
    await client.query(`set local role ${role}`)
    const { rows } = await client.query(text, params)
    await client.query('commit')
    return rows
  } catch (error) {
    await client.query('rollback').catch((e: Error) => (broken = e))
    throw error
  } finally {
    client.release(broken)
  }
}

/** Sets the test clock to a wall-clock time in Auckland, such as '2027-01-12T21:00:00'. */
export async function setClock(isoLocal: string): Promise<void> {
  await sql(
    `insert into app.test_clock (at) values ($1::timestamp at time zone 'Pacific/Auckland')
     on conflict (id) do update set at = excluded.at`,
    [isoLocal],
  )
}

export async function makePerson(
  first: string,
  opts: { last?: string; email?: string; kind?: 'member' | 'guest'; canBookFree?: boolean } = {},
): Promise<{ id: string; email: string }> {
  const { last = null, kind = 'member', canBookFree = kind === 'member' } = opts
  const email = (opts.email ?? `${randomUUID()}@example.test`).toLowerCase()
  const [{ id }] = await sql(
    `with p as (
       insert into app.people (kind, display_name, can_book_free) values ($1, $2, $3) returning id
     )
     insert into app.person_private (person_id, first_name, last_name, email)
     select id, $4, $5, $6 from p returning person_id as id`,
    [kind, first.trim(), canBookFree, first, last, email],
  )
  return { id, email }
}

export async function makeNight(
  date: string,
): Promise<{ nightId: string; s7: string; s8: string; s9: string }> {
  const [{ nightId }] = await sql('select app.create_night($1) as "nightId"', [date])
  const [s7, s8, s9] = (
    await sql('select id from app.sessions where night_id = $1 order by starts_at', [nightId])
  ).map((r) => r.id)
  return { nightId, s7, s8, s9 }
}

/** Empties every app table, including the test clock. */
export async function resetData(): Promise<void> {
  const tables = await sql(
    "select format('%I.%I', schemaname, tablename) as t from pg_tables where schemaname = 'app'",
  )
  await sql(`truncate ${tables.map((r) => r.t).join(', ')} cascade`)
}
