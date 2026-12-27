import { expect, test } from 'vitest'
import { asUser, sql } from './helpers.js'

test('sql runs a query', async () => {
  expect(await sql('select 1 as n')).toEqual([{ n: 1 }])
})

test('asUser carries the email into auth.email()', async () => {
  expect(await asUser('sam@example.test', 'select auth.email() as e')).toEqual([
    { e: 'sam@example.test' },
  ])
})

test('asUser drops to a locked-down role and gives it back', async () => {
  await expect(asUser('sam@example.test', 'select * from auth.users')).rejects.toMatchObject({
    code: '42501',
  })
  expect(await asUser(null, 'select current_user')).toEqual([{ current_user: 'anon' }])
  expect(await sql('select current_user')).toEqual([{ current_user: 'postgres' }])
})
