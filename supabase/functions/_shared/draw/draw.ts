// No imports: this runs under Node in tests and under Deno in the Edge Function.
export type Level = 1 | 2 | 3
export type Player = { id: string; level: Level }
export type Met = { a: string; b: string; as: 'partner' | 'opponent'; weeksAgo: 0 | 1 | 2 } // 0 = earlier tonight
export type Seat = string | null            // null = "Needs a player"
export type Court = { court: number; pairA: [Seat, Seat]; pairB: [Seat, Seat] }
export type Round = { courts: Court[]; subs: string[] } // subs[0] is substitute 1

// Costs of one meeting. History is indexed by weeksAgo.
const PARTNER_TONIGHT = 1000
const OPPONENT_TONIGHT = 300
const PARTNER_HISTORY = [0, 80, 60] as const
const OPPONENT_HISTORY = [0, 10, 7] as const
// By size of gap. 68, not 64, so a gap of 3 never ties with a gap of 1 plus a partner from two weeks ago.
const GAP_COST = [0, 4, 16, 68, 100] as const
const ITERATIONS = 500_000

// `seed` must be an integer. `met` takes pairs in either order and ignores absent people; repeated entries add up.
export function drawSession(input: { players: Player[]; met: Met[]; seed: number; iterations?: number }): Round[] {
  const { met, seed, iterations = ITERATIONS } = input
  const n = input.players.length
  const courts = Math.min(6, Math.floor(n / 4))
  if (courts === 0) return []

  // mulberry32
  let state = seed | 0
  const random = () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  const shuffle = <T>(list: T[]) => {
    for (let i = list.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1))
      ;[list[i], list[j]] = [list[j]!, list[i]!]
    }
    return list
  }

  // Sorted first, so the order the caller read them in changes nothing.
  const players = shuffle([...input.players].sort((a, b) => (a.id < b.id ? -1 : 1)))
  const index = new Map(players.map((p, i) => [p.id, i]))
  const key = (a: number, b: number) => (a < b ? a * n + b : b * n + a)

  const partners = new Int32Array(n * n) // meetings tonight
  const opponents = new Int32Array(n * n)
  const partnerHistory = new Int32Array(n * n)
  const opponentHistory = new Int32Array(n * n)
  for (const m of met) {
    const a = index.get(m.a)
    const b = index.get(m.b)
    if (a === undefined || b === undefined) continue
    const k = key(a, b)
    if (m.weeksAgo === 0) (m.as === 'partner' ? partners : opponents)[k]!++
    else if (m.as === 'partner') partnerHistory[k]! += PARTNER_HISTORY[m.weeksAgo]
    else opponentHistory[k]! += OPPONENT_HISTORY[m.weeksAgo]
  }

  // Sit-outs walk round the shuffled list, so nobody sits twice before everyone has sat once.
  const sitting = n - 4 * courts
  const timesFirst = new Array<number>(n).fill(0)
  const subs: number[][] = []
  const seats: number[][] = []
  for (let r = 0; r < 4; r++) {
    const out = Array.from({ length: sitting }, (_, i) => (r * sitting + i) % n)
    seats.push(shuffle(players.map((_, i) => i).filter(i => !out.includes(i))))
    out.sort((a, b) => timesFirst[a]! - timesFirst[b]!)
    if (sitting > 0) timesFirst[out[0]!]!++
    subs.push(out)
  }

  // Each repeat costs more than the last, which spreads them when they can't be avoided.
  const meet = (counts: Int32Array, history: Int32Array, weight: number, a: number, b: number, sign: 1 | -1) => {
    const k = key(a, b)
    if (sign === -1) counts[k]!--
    const cost = weight * counts[k]! + history[k]!
    if (sign === 1) counts[k]!++
    return sign * cost
  }
  // Puts one court into the tallies (or takes it out) and returns the change in score.
  const tally = (round: number[], court: number, sign: 1 | -1) => {
    const a = round[court * 4]!, b = round[court * 4 + 1]!, x = round[court * 4 + 2]!, y = round[court * 4 + 3]!
    const gap = players[a]!.level + players[b]!.level - players[x]!.level - players[y]!.level
    return sign * GAP_COST[Math.abs(gap)]!
      + meet(partners, partnerHistory, PARTNER_TONIGHT, a, b, sign)
      + meet(partners, partnerHistory, PARTNER_TONIGHT, x, y, sign)
      + meet(opponents, opponentHistory, OPPONENT_TONIGHT, a, x, sign)
      + meet(opponents, opponentHistory, OPPONENT_TONIGHT, a, y, sign)
      + meet(opponents, opponentHistory, OPPONENT_TONIGHT, b, x, sign)
      + meet(opponents, opponentHistory, OPPONENT_TONIGHT, b, y, sign)
  }

  // Simulated annealing. Scores are relative to the starting draw. It starts hot because a colder start cannot climb out of an
  // equal-opponents arrangement to reach one that also avoids last week's partners; it ends low so the points gap still counts.
  let score = 0
  for (const round of seats) for (let c = 0; c < courts; c++) score += tally(round, c, 1)
  let bestScore = score
  let best = seats.map(round => [...round])
  const hot = PARTNER_TONIGHT
  const cooling = (1 / hot) ** (1 / iterations)
  let temperature = hot
  for (let it = 0; it < iterations; it++, temperature *= cooling) {
    const round = seats[Math.floor(random() * 4)]!
    const i = Math.floor(random() * round.length)
    const j = Math.floor(random() * round.length)
    if (i >> 1 === j >> 1) continue // same pair: nothing would change
    const first = i >> 2
    const second = j >> 2
    const swap = () => { [round[i], round[j]] = [round[j]!, round[i]!] }
    const retally = (sign: 1 | -1) => tally(round, first, sign) + (second === first ? 0 : tally(round, second, sign))
    let delta = retally(-1)
    swap()
    delta += retally(1)
    if (delta <= 0 || random() < Math.exp(-delta / temperature)) {
      score += delta
      if (score < bestScore) {
        bestScore = score
        best = seats.map(s => [...s])
      }
    } else {
      retally(-1)
      swap()
      retally(1)
    }
  }

  const id = (i: number) => players[i]!.id
  return best.map((round, r) => ({
    courts: Array.from({ length: courts }, (_, c): Court => ({
      court: c + 1,
      pairA: [id(round[c * 4]!), id(round[c * 4 + 1]!)],
      pairB: [id(round[c * 4 + 2]!), id(round[c * 4 + 3]!)],
    })),
    subs: subs[r]!.map(id),
  }))
}
