import { describe, expect, test } from 'vitest'
import { drawSession, type Level, type Met, type Player, type Round, type Court } from '../../supabase/functions/_shared/draw/draw.js'

const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i)
const people = (n: number): Player[] => range(1, n).map(i => ({ id: `p${i}`, level: ((i % 3) + 1) as Level }))
const seeds = [1, 2, 3]

// The turnout tests share draws, so each is only computed once.
const cache = new Map<string, Round[]>()
function draw(n: number, seed: number): Round[] {
  const key = `${n}:${seed}`
  if (!cache.has(key)) cache.set(key, drawSession({ players: people(n), met: [], seed }))
  return cache.get(key)!
}

type Meeting = { a: string; b: string; as: Met['as'] }
function meetings(rounds: Round[]): Meeting[] {
  return rounds.flatMap(r => r.courts.flatMap(c => {
    const [a, b] = c.pairA as [string, string]
    const [x, y] = c.pairB as [string, string]
    const against = [[a, x], [a, y], [b, x], [b, y]].map(([p, q]) => ({ a: p!, b: q!, as: 'opponent' as const }))
    return [{ a, b, as: 'partner' as const }, { a: x, b: y, as: 'partner' as const }, ...against]
  }))
}
const keys = (list: Meeting[], as: Met['as']) => list.filter(m => m.as === as).map(m => [m.a, m.b].sort().join('+'))
const repeats = (all: string[]) => all.length - new Set(all).size
const asMet = (rounds: Round[], weeksAgo: Met['weeksAgo']): Met[] => meetings(rounds).map(m => ({ ...m, weeksAgo }))

// Two earlier club nights, each with a 7pm and an 8pm draw that remembers what came before it.
function twoWeeks(players: Player[], seed: number): Met[] {
  let history: Met[] = []
  for (let week = 0; week < 2; week++) {
    const seven = asMet(drawSession({ players, met: history, seed: seed + week * 2 }), 0)
    const eight = asMet(drawSession({ players, met: [...history, ...seven], seed: seed + week * 2 + 1 }), 0)
    history = [
      ...[...seven, ...eight].map((m): Met => ({ ...m, weeksAgo: 1 })),
      ...history.map((m): Met => ({ ...m, weeksAgo: 2 })),
    ]
  }
  return history
}
const gapsOf = (players: Player[], rounds: Round[]) => {
  const level = new Map(players.map(p => [p.id, p.level]))
  const sum = (pair: Court['pairA']) => level.get(pair[0]!)! + level.get(pair[1]!)!
  return rounds.flatMap(r => r.courts.map(c => Math.abs(sum(c.pairA) - sum(c.pairB))))
}
const partnered = (a: string, b: string, weeksAgo: Met['weeksAgo']): Met => ({ a, b, as: 'partner', weeksAgo })
// Four players make one court and three possible pairings, so across four rounds exactly one pairing is used twice.
const times = (rounds: Round[], pair: string) => keys(meetings(rounds), 'partner').filter(k => k === pair).length

describe('drawSession', () => {
  test.each(range(0, 32))('%i players: valid draw', n => {
    for (const seed of seeds) {
      const rounds = draw(n, seed)
      if (n < 4) {
        expect(rounds).toEqual([])
        continue
      }
      expect(rounds).toHaveLength(4)
      const courts = Math.min(6, Math.floor(n / 4))
      const sat = new Map(people(n).map(p => [p.id, 0]))
      for (const round of rounds) {
        expect(Object.keys(round).sort()).toEqual(['courts', 'subs'])
        expect(round.courts.map(c => c.court)).toEqual(range(1, courts))
        for (const c of round.courts) expect(Object.keys(c).sort()).toEqual(['court', 'pairA', 'pairB'])
        const seated = round.courts.flatMap(c => [...c.pairA, ...c.pairB])
        expect([...seated, ...round.subs].sort()).toEqual(people(n).map(p => p.id).sort())
        for (const id of round.subs) sat.set(id, sat.get(id)! + 1)
      }
      expect(Math.max(...sat.values()) - Math.min(...sat.values())).toBeLessThanOrEqual(1)
    }
  })

  test('32 players: everyone plays 3 and sits out 1', () => {
    for (const seed of seeds) {
      const subs = draw(32, seed).flatMap(r => r.subs)
      expect(subs).toHaveLength(32)
      expect(new Set(subs).size).toBe(32)
    }
  })

  test.each(range(8, 32))('%i players, no history: no repeat partners', n => {
    for (const seed of seeds) expect(repeats(keys(meetings(draw(n, seed)), 'partner'))).toBe(0)
  })

  test.each(range(24, 32))('%i players, no history: no repeat opponents', n => {
    for (const seed of seeds) expect(repeats(keys(meetings(draw(n, seed)), 'opponent'))).toBe(0)
  })

  test('4 players: all three pairings appear across the four rounds', () => {
    for (const seed of range(1, 20)) {
      expect(new Set(keys(meetings(draw(4, seed)), 'partner')).size).toBe(6)
    }
  })

  test('avoids partners met last week when it can', () => {
    for (const seed of range(1, 10)) {
      const met = asMet(draw(8, seed), 1).filter(m => m.as === 'partner').slice(0, 4)
      // Reversed, doubled and with strangers: all allowed in `met`.
      const messy: Met[] = [
        ...met.map(m => ({ ...m, a: m.b, b: m.a })),
        ...met,
        { a: 'gone', b: 'p1', as: 'partner', weeksAgo: 1 },
        { a: 'gone', b: 'left', as: 'opponent', weeksAgo: 0 },
      ]
      const now = keys(meetings(drawSession({ players: people(8), met: messy, seed: seed + 100 })), 'partner')
      const before = keys(met, 'partner')
      expect(now.filter(k => before.includes(k))).toEqual([])
    }
  })

  test('8pm avoids 7pm partners passed as weeksAgo 0', () => {
    for (const seed of range(1, 10)) {
      const seven = draw(16, seed)
      const eight = drawSession({ players: people(16), met: asMet(seven, 0), seed: seed + 100 })
      const before = new Set(keys(meetings(seven), 'partner'))
      expect(keys(meetings(eight), 'partner').filter(k => before.has(k))).toEqual([])
    }
  })

  test.each([1, 2] as const)('avoids opponents met %i weeks ago when it can', weeksAgo => {
    const players = people(32).map(p => ({ ...p, level: 2 as Level })) // equal levels, so only history decides
    for (const seed of range(1, 5)) {
      const met = asMet(drawSession({ players, met: [], seed }), weeksAgo).filter(m => m.as === 'opponent')
      const before = new Set(keys(met, 'opponent'))
      const now = keys(meetings(drawSession({ players, met, seed: seed + 100 })), 'opponent')
      expect(now.filter(k => before.has(k))).toEqual([])
    }
  })

  test('when a recent partner must be repeated, the pair from two weeks ago is chosen over last week', () => {
    const players = people(4).map(p => ({ ...p, level: 2 as Level }))
    // One partnership from each of the three pairings; only p1+p3 is from two weeks ago.
    const met = [partnered('p1', 'p2', 1), partnered('p1', 'p3', 2), partnered('p1', 'p4', 1)]
    for (const seed of range(1, 20)) expect(times(drawSession({ players, met, seed }), 'p1+p3')).toBe(2)
  })

  test('a gap of 2 is accepted rather than repeating a partner from last week or two weeks ago', () => {
    const players = ([1, 1, 2, 2] as Level[]).map((level, i) => ({ id: `p${i + 1}`, level }))
    // p1+p2 against p3+p4 is the only uneven pairing; each even one holds a recent partnership.
    const met = [partnered('p1', 'p3', 1), partnered('p1', 'p4', 2)]
    for (const seed of range(1, 20)) expect(times(drawSession({ players, met, seed }), 'p1+p2')).toBe(2)
  })

  test('a gap of 3 is accepted to avoid a partner from last week, but not from two weeks ago', () => {
    const players = ([3, 3, 2, 1] as Level[]).map((level, i) => ({ id: `p${i + 1}`, level }))
    // p1+p2 against p3+p4 is a gap of 3; the other two pairings are gaps of 1, and each holds a recent partnership.
    for (const [weeksAgo, used] of [[1, 2], [2, 1]] as const) {
      const met = [partnered('p1', 'p3', weeksAgo), partnered('p1', 'p4', weeksAgo)]
      for (const seed of range(1, 20)) expect(times(drawSession({ players, met, seed }), 'p1+p2')).toBe(used)
    }
  })

  test('a gap of 4 is not accepted to avoid a partner from last week or two weeks ago', () => {
    const players = ([3, 3, 1, 1] as Level[]).map((level, i) => ({ id: `p${i + 1}`, level }))
    // p1+p2 against p3+p4 is a gap of 4; the other two pairings are even, and each holds a recent partnership.
    for (const weeksAgo of [1, 2] as const) {
      const met = [partnered('p1', 'p3', weeksAgo), partnered('p1', 'p4', weeksAgo)]
      for (const seed of range(1, 20)) expect(times(drawSession({ players, met, seed }), 'p1+p2')).toBe(1)
    }
  })

  test.each(range(24, 32))('%i players: nobody faces a 7pm opponent again at 8pm', n => {
    for (const seed of seeds) {
      const seven = draw(n, seed)
      const eight = drawSession({ players: people(n), met: asMet(seven, 0), seed: seed + 100 })
      expect(repeats(keys(meetings([...seven, ...eight]), 'opponent'))).toBe(0)
    }
  })

  test('32 players with two weeks of history: average points gap stays under 0.8', () => {
    const gaps = range(1, 5).flatMap(n => {
      const players = people(32)
      return gapsOf(players, drawSession({ players, met: twoWeeks(players, n * 10), seed: n * 10 + 9 }))
    })
    expect(gaps.reduce((a, b) => a + b, 0) / gaps.length).toBeLessThanOrEqual(0.8) // 40 seeds: five-draw averages 0.36 to 0.51, or 0.94 to 1.13 with the gap costs divided by 4
  }, 30_000) // dozens of full draws

  test('32 players with levels split evenly: average points gap is 0.5 or less, and no gap is over 2', () => {
    for (const seed of range(1, 10)) {
      const gaps = gapsOf(people(32), draw(32, seed))
      expect(gaps.reduce((a, b) => a + b, 0) / gaps.length).toBeLessThanOrEqual(0.5)
      expect(Math.max(...gaps)).toBeLessThanOrEqual(2)
    }
  })

  test('substitute 1 is not the same person in two rounds when there are 8 or more spare turns', () => {
    for (const n of range(4, 32).filter(n => (n - 4 * Math.min(6, Math.floor(n / 4))) * 4 >= 8)) {
      for (const seed of range(1, 5)) {
        const first = draw(n, seed).map(r => r.subs[0])
        expect(new Set(first).size, `${n} players, seed ${seed}`).toBe(4)
      }
    }
  }, 30_000)

  test('same seed gives the same draw, a different seed gives a different one', () => {
    const a = drawSession({ players: people(20), met: [], seed: 7 })
    expect(drawSession({ players: people(20), met: [], seed: 7 })).toEqual(a)
    // The order players arrive in makes no difference.
    expect(drawSession({ players: people(20).reverse(), met: [], seed: 7 })).toEqual(a)
    expect(drawSession({ players: people(20), met: [], seed: 8 })).not.toEqual(a)
  })

  test('32 players with two weeks of history finishes in under 300 ms', () => { // hosted limit is 2 seconds of processing, on slower machines
    const met = twoWeeks(people(32), 50)
    // The fastest of three, so a busy machine does not fail it.
    const times = range(1, 3).map(() => {
      const start = performance.now()
      drawSession({ players: people(32), met, seed: 1 })
      return performance.now() - start
    })
    expect(Math.min(...times)).toBeLessThan(300)
  })
})
