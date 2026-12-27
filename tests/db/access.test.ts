import { expect, test } from 'vitest'
import { asUser, sql } from './helpers.js'

// Functions a signed-in user may run, in name order. Everything else is closed to browsers.
const forAuthenticated = ['public.book_sessions', 'public.cancel_booking', 'public.my_people']

const email = 'sam@example.test'

// Tables, partitioned tables, views, materialised views and sequences that no extension owns.
const relations = `
  select n.nspname as schema, format('%I.%I', n.nspname, c.relname) as name, c.oid, c.relkind as kind, c.relrowsecurity as rls
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname in ('app', 'public') and c.relkind in ('r', 'p', 'v', 'm', 'S')
    and not exists (select 1 from pg_depend d
      where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e')`

test('no table or view can be reached from a browser', async () => {
  const tables = await sql(
    `select t.name, t.schema, t.kind, t.rls, r.role,
       has_table_privilege(r.role, t.oid, 'select, insert, update, delete, truncate, references, trigger') as table,
       has_any_column_privilege(r.role, t.oid, 'select, insert, update, references') as column
     from (${relations}) t, unnest(array['anon', 'authenticated']) as r(role)
     where t.kind <> 'S'`,
  )
  expect(tables.map((t) => t.name)).toContain('app.people')
  for (const { name, schema, kind, rls, role, table, column } of tables) {
    expect({ name, role, table, column }).toEqual({ name, role, table: false, column: false })
    if (schema === 'app' && (kind === 'r' || kind === 'p')) expect(rls, name).toBe(true)
  }
  for (const name of new Set(tables.map((t) => t.name))) {
    for (const who of [null, email]) {
      await expect(asUser(who, `select * from ${name}`), name).rejects.toMatchObject({
        code: '42501',
        message: expect.stringContaining('permission denied'),
      })
    }
  }
})

test('browsers have no usage on the app schema or its sequences', async () => {
  for (const role of ['anon', 'authenticated']) {
    const [schema] = await sql("select has_schema_privilege($1, 'app', 'usage') as usage", [role])
    const sequences = await sql(
      `select t.name, has_sequence_privilege($1, t.oid, 'usage, select, update') as granted
       from (${relations}) t where t.kind = 'S' and t.schema = 'app'`,
      [role],
    )
    expect(schema.usage, role).toBe(false)
    expect(sequences.map((s) => s.name)).toContain('app.booking_seq')
    expect(sequences.filter((s) => s.granted), role).toEqual([])
  }
})

test('no function can be run from a browser unless listed', async () => {
  const functions = await sql(
    `select n.nspname || '.' || p.proname as name,
       has_function_privilege('anon', p.oid, 'execute') as anon,
       has_function_privilege('authenticated', p.oid, 'execute') as authenticated
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname in ('app', 'public')
     order by 1`,
  )
  expect(functions.map((f) => f.name)).toContain('app.create_night')
  expect(functions.filter((f) => f.anon).map((f) => f.name)).toEqual([])
  expect(functions.filter((f) => f.authenticated).map((f) => f.name)).toEqual(forAuthenticated)
})

test('new objects in public start closed to browsers', async () => {
  try {
    await sql('create table public.zz_probe (n int)')
    await sql('create sequence public.zz_probe_seq')
    await sql('create function public.zz_probe() returns int language sql as $$ select 1 $$')
    for (const role of ['anon', 'authenticated']) {
      const [rights] = await sql(
        `select
           has_table_privilege($1, 'public.zz_probe', 'select, insert, update, delete, truncate') as table,
           has_sequence_privilege($1, 'public.zz_probe_seq', 'usage, select, update') as sequence,
           has_function_privilege($1, 'public.zz_probe()', 'execute') as function`,
        [role],
      )
      expect(rights, role).toEqual({ table: false, sequence: false, function: false })
    }
  } finally {
    await sql('drop table if exists public.zz_probe')
    await sql('drop sequence if exists public.zz_probe_seq')
    await sql('drop function if exists public.zz_probe()')
  }
})
