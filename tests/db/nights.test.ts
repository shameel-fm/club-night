import { beforeEach, describe, expect, test } from 'vitest'
import { makeNight, makePerson, resetData, setClock, sql } from './helpers.js'

beforeEach(resetData)

describe('nights', () => {
  test.each([
    // play date,   opens (UTC),               closes (UTC)
    ['2027-01-13', '2027-01-12T08:00:00.000Z', '2027-01-13T04:30:00.000Z'], // summer, UTC+13
    ['2027-04-07', '2027-04-06T09:00:00.000Z', '2027-04-07T05:30:00.000Z'], // after clocks go back 4 Apr
    ['2027-09-22', '2027-09-21T09:00:00.000Z', '2027-09-22T05:30:00.000Z'], // before clocks go forward
    ['2027-09-29', '2027-09-28T08:00:00.000Z', '2027-09-29T04:30:00.000Z'], // after 26 Sep
  ])('night %s stores the right moments', async (date, opens, closes) => {
    const { nightId } = await makeNight(date)
    const [night] = await sql('select opens_at, closes_at from app.nights where id = $1', [nightId])
    expect(night.opens_at.toISOString()).toBe(opens)
    expect(night.closes_at.toISOString()).toBe(closes)
  })

  test('creating the same night twice returns the same id', async () => {
    const first = await makeNight('2027-01-13')
    await sql('update app.sessions set enabled = true where id = $1', [first.s9])
    expect(await makeNight('2027-01-13')).toEqual(first)
    const [s9] = await sql('select enabled from app.sessions where id = $1', [first.s9])
    expect(s9.enabled).toBe(true)
  })

  test('a night that is not a Wednesday is refused', async () => {
    await expect(makeNight('2027-01-14')).rejects.toThrow('Wednesday')
    expect(await sql('select 1 from app.nights')).toEqual([])
  })

  test('7pm and 8pm are enabled, 9pm is not', async () => {
    await makeNight('2027-01-13')
    const rows = await sql(
      `select to_char(starts_at at time zone 'Pacific/Auckland', 'YYYY-MM-DD HH24:MI') as at, enabled
       from app.sessions order by starts_at`,
    )
    expect(rows).toEqual([
      { at: '2027-01-13 19:00', enabled: true },
      { at: '2027-01-13 20:00', enabled: true },
      { at: '2027-01-13 21:00', enabled: false },
    ])
  })
})

/** Adds people in order and returns the names shown for them. Spaces are passed through untidied. */
async function shown(names: (string | [string, string?])[]): Promise<string[]> {
  const ids: string[] = []
  for (const name of names) {
    const [first, last] =
      typeof name === 'string' ? name.match(/^(\s*\S+)(?:\s([\s\S]*))?$/)!.slice(1) : name
    ids.push((await makePerson(first, { last })).id)
  }
  await sql('select app.refresh_display_names()')
  const rows = await sql('select id, display_name from app.people')
  return ids.map((id) => rows.find((r) => r.id === id).display_name)
}

describe('display names', () => {
  test.each([
    // people                                          names shown
    [['amira khan'],                                   ['Amira']],
    [['pip novak', 'Pip Reid'],                        ['Pip N', 'Pip R']],
    [['Shirley Chen', 'shirley cho', 'Shirley Wong'],  ['Shirley Che', 'Shirley Cho', 'Shirley W']],
    [['DANIELLE smith', 'mary-jane lee', 'EJ Park'],   ['Danielle', 'Mary-Jane', 'EJ']],
    [['LeRoy Hill', '  tom  reid '],                   ['LeRoy', 'Tom']],
    [['māia Ngata', 'HĒMI Parata'],                    ['Māia', 'Hēmi']],
    [['Amy Cho', 'Amy Chong'],                         ['Amy Cho', 'Amy Chon']],
    [['Ben CHEN', 'Ben Cole'],                         ['Ben Ch', 'Ben Co']],
    [['Kim', 'Kim Park'],                              ['Kim', 'Kim P']],
    [['Kim', 'Kim'],                                   ['Kim', 'Kim 2']],
    [['Ana de Silva', 'Ana Dent'],                     ['Ana de S', 'Ana Den']],
    // the same name, however it was typed
    [[['Sam'], ['Sam\t']],                               ['Sam', 'Sam 2']],
    [[['Sam'], ['\u00a0Sam\u00a0']],                      ['Sam', 'Sam 2']],
    [[['Mary  Jane'], ['Mary\u00a0\t Jane']],             ['Mary Jane', 'Mary Jane 2']],
    [[['M\u0101ia'], ['Ma\u0304ia']],                    ['M\u0101ia', 'M\u0101ia 2']],
    // a surname prefix ends in a letter
    [["Sam O'Brien", 'Sam Oman'],                      ["Sam O'B", 'Sam Om']],
    [['Sam Lee.', 'Sam Lee'],                          ['Sam Lee', 'Sam Lee 2']],
    [['Sam -', 'Sam Park'],                            ['Sam', 'Sam P']],
  ])('names %j show as %j', async (people, names) => {
    expect(await shown(people as Parameters<typeof shown>[0])).toEqual(names)
  })

  test('the stored first and last names are not changed by formatting', async () => {
    await shown(['  DANIELLE   smith '])
    expect(await sql('select first_name, last_name from app.person_private')).toEqual([
      { first_name: '  DANIELLE', last_name: '  smith ' },
    ])
  })

  test('identical full names get a number', async () => {
    expect(await shown(['Sam Lee', 'sam lee', 'Sam Lee'])).toEqual([
      'Sam Lee',
      'Sam Lee 2',
      'Sam Lee 3',
    ])
    await sql('select app.refresh_display_names()')
    const rows = await sql('select display_name from app.people order by created_at')
    expect(rows.map((r) => r.display_name)).toEqual(['Sam Lee', 'Sam Lee 2', 'Sam Lee 3'])
  })

  test('a name that looks like another shown name is numbered too', async () => {
    expect(await shown([['Pip N'], 'Pip Novak', 'Pip Reid'])).toEqual([
      'Pip N',
      'Pip N 2',
      'Pip R',
    ])
  })

  test.each(['', '   ', '\t', '\u00a0', ' \u00a0\n'])('a first name of %j is refused', async (first) => {
    await expect(makePerson(first)).rejects.toMatchObject({ code: '23514' })
  })

  test('people added in one transaction keep their order', async () => {
    const rows = await sql(
      `insert into app.people (kind, display_name)
       select 'member', n::text from generate_series(1, 20) as n
       returning display_name, created_at`,
    )
    const times = await sql(
      'select display_name from app.people order by created_at, id',
    )
    expect(rows).toHaveLength(20)
    expect(times.map((r) => r.display_name)).toEqual(rows.map((r) => r.display_name))
  })

  test('inactive people are not compared', async () => {
    const gone = await makePerson('Lee', { last: 'Adams' })
    await sql('update app.people set active = false where id = $1', [gone.id])
    expect(await shown(['Lee Brown'])).toEqual(['Lee'])
  })
})

test('app.now() follows the test clock until the data is reset', async () => {
  await setClock('2027-01-12T21:00:00')
  const [set] = await sql('select app.now() as now')
  expect(set.now.toISOString()).toBe('2027-01-12T08:00:00.000Z')
  await resetData()
  const [real] = await sql('select app.now() as now')
  expect(Math.abs(real.now.getTime() - Date.now())).toBeLessThan(60_000)
})
