import { describe, expect, test } from 'vitest'
import { drawSession, type Level, type Player, type Round, type Seat } from '../../supabase/functions/_shared/draw/draw.js'
import { dropOut } from '../../supabase/functions/_shared/draw/dropout.js'

// Frozen, so any change to the input throws.
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') Object.values(value).forEach(freeze)
  return Object.freeze(value)
}
const round = (court: number, seats: Seat[], subs: string[]): Round => ({
  courts: [{ court, pairA: [seats[0]!, seats[1]!], pairB: [seats[2]!, seats[3]!] }],
  subs,
})

// x sits in a different seat each round; court numbers don't match their position.
const rounds = freeze([
  round(3, ['x', 'a', 'b', 'c'], ['s1', 's2', 's3']),
  round(4, ['a', 'b', 'c', 'x'], ['s2', 's3']),
  round(5, ['a', 'x', 'b', 'c'], ['s3']),
])

describe('dropOut', () => {
  test('substitute 1 takes the seat in each remaining round and the others move up', () => {
    expect(dropOut(rounds, 'x', 0)).toEqual({
      rounds: [
        round(3, ['s1', 'a', 'b', 'c'], ['s2', 's3']),
        round(4, ['a', 'b', 'c', 's2'], ['s3']),
        round(5, ['a', 's3', 'b', 'c'], []),
      ],
      changes: [
        { round: 0, court: 3, out: 'x', in: 's1' },
        { round: 1, court: 4, out: 'x', in: 's2' },
        { round: 2, court: 5, out: 'x', in: 's3' },
      ],
    })
  })

  test('rounds before fromRound are untouched', () => {
    const result = dropOut(rounds, 'x', 2)
    expect(result.rounds.slice(0, 2)).toEqual(rounds.slice(0, 2))
    expect(result.changes).toEqual([{ round: 2, court: 5, out: 'x', in: 's3' }])
    expect(dropOut(rounds, 'x', 3)).toEqual({ rounds, changes: [] })
    expect(dropOut(rounds, 'nobody', 0)).toEqual({ rounds, changes: [] })
  })

  test('a round with no substitutes leaves a null seat and reports in: null', () => {
    const first = dropOut(freeze([round(1, ['a', 'b', 'x', 'c'], [])]), 'x', 0)
    expect(first).toEqual({
      rounds: [round(1, ['a', 'b', null, 'c'], [])],
      changes: [{ round: 0, court: 1, out: 'x', in: null }],
    })
    // A later drop-out doesn't fill the old gap, even with a substitute waiting.
    const later = dropOut(freeze([round(1, ['a', 'b', null, 'c'], ['s1'])]), 'a', 0)
    expect(later.rounds).toEqual([round(1, ['s1', 'b', null, 'c'], [])])
  })

  test('two courts: substitutes go out in the order the players leave, not by court', () => {
    const two = freeze<Round[]>([{
      courts: [
        { court: 1, pairA: ['a', 'b'], pairB: ['c', 'd'] },
        { court: 2, pairA: ['e', 'f'], pairB: ['g', 'h'] },
      ],
      subs: ['s1', 's2'],
    }])
    const first = dropOut(two, 'g', 0) // court 2 leaves first
    const second = dropOut(freeze(first.rounds), 'b', 0)
    expect([...first.changes, ...second.changes]).toEqual([
      { round: 0, court: 2, out: 'g', in: 's1' },
      { round: 0, court: 1, out: 'b', in: 's2' },
    ])
    expect(second.rounds).toEqual([{
      courts: [
        { court: 1, pairA: ['a', 's2'], pairB: ['c', 'd'] },
        { court: 2, pairA: ['e', 'f'], pairB: ['s1', 'h'] },
      ],
      subs: [],
    }])
  })

  test('a substitute who drops out is removed from subs, with no court change', () => {
    const result = dropOut(rounds, 's2', 0)
    expect(result.changes).toEqual([])
    expect(result.rounds.map(r => r.courts)).toEqual(rounds.map(r => r.courts))
    expect(result.rounds.map(r => r.subs)).toEqual([['s1', 's3'], ['s3'], ['s3']])
  })

  test('three drop-outs in one round: nobody is seated twice and nobody who left remains', () => {
    const players: Player[] = Array.from({ length: 26 }, (_, i) => ({ id: `p${i}`, level: ((i % 3) + 1) as Level }))
    let current = freeze(drawSession({ players, met: [], seed: 1, iterations: 1000 }))
    // The second to leave is the substitute who has just come on.
    const [first, promoted] = [current[0]!.courts[0]!.pairA[0]!, current[0]!.subs[0]!]
    const leavers = [first, promoted, current[0]!.courts[1]!.pairB[1]!]
    for (const id of leavers) current = freeze(dropOut(current, id, 0).rounds)

    const staying = players.map(p => p.id).filter(id => !leavers.includes(id)).sort()
    for (const r of current) {
      const seats = r.courts.flatMap(c => [...c.pairA, ...c.pairB])
      expect([...seats.filter(s => s !== null), ...r.subs].sort()).toEqual(staying)
    }
    // Two substitutes, three leavers: the first round is one short.
    expect(current[0]!.courts.flatMap(c => [...c.pairA, ...c.pairB]).filter(s => s === null)).toHaveLength(1)
  })

  test('dropping the same player twice changes nothing the second time', () => {
    const once = freeze(dropOut(rounds, 'x', 0))
    expect(dropOut(once.rounds, 'x', 0)).toEqual({ rounds: once.rounds, changes: [] })
  })
})
