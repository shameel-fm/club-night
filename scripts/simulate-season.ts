// Writes docs/draw-report.md: a handful of made-up seasons. Same output on every run.
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { drawSession, type Level, type Met, type Player, type Round } from '../supabase/functions/_shared/draw/draw.ts'

const TURNOUTS = [32, 30, 25, 24, 17, 13, 6]
const WEEKS = 10
const SEASONS = Array.from({ length: 10 }, (_, i) => i)
const courts = (turnout: number) => Math.min(6, Math.floor(turnout / 4))

// Every second member is a regular, so how often someone comes has nothing to do with their level.
const members = Array.from({ length: 45 }, (_, i) => ({
  id: `m${String(i).padStart(2, '0')}`,
  level: (i % 3 + 1) as Level,
  chance: i % 2 === 0 ? 0.9 : 0.3,
}))
type Member = (typeof members)[number]
const levelOf = new Map<string, number>(members.map(m => [m.id, m.level]))

// mulberry32
const generator = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

// Every turnout, season and draw gets its own seed: draws use 0 to 19 of each hundred, attendance 99.
const seedOf = (turnout: number, number: number) => turnout * 1000 + number * 100

// Who comes each week: a weighted pick without replacement. 8pm keeps about 90% of its players from 7pm.
function attendance(turnout: number, number: number) {
  const random = generator(seedOf(turnout, number) + 99)
  const pick = (from: Member[], count: number) =>
    from.map(m => ({ m, key: random() ** (1 / m.chance) })).sort((a, b) => b.key - a.key).slice(0, count).map(x => x.m)
  return Array.from({ length: WEEKS }, () => {
    const seven = pick(members, turnout)
    const stayed = Math.round(turnout * 0.9)
    const eight = [...pick(seven, stayed), ...pick(members.filter(m => !seven.includes(m)), turnout - stayed)]
    return [seven, eight]
  })
}

type Meeting = Omit<Met, 'weeksAgo'>
const pairKey = (m: Meeting) => `${m.as} ${[m.a, m.b].sort().join(' ')}`
const meetings = (rounds: Round[]) => rounds.flatMap(r => r.courts).flatMap(({ pairA, pairB }) => {
  const [a, b] = pairA as [string, string]
  const [x, y] = pairB as [string, string]
  const partner = (p: string, q: string): Meeting => ({ a: p, b: q, as: 'partner' })
  const opponent = (p: string, q: string): Meeting => ({ a: p, b: q, as: 'opponent' })
  return [partner(a, b), partner(x, y), opponent(a, x), opponent(a, y), opponent(b, x), opponent(b, y)]
})

function season(turnout: number, number: number) {
  const nights: Meeting[][] = []
  const total = { partnerTonight: 0, opponentTonight: 0, partnerLastWeek: 0, partnerTwoWeeksAgo: 0, opponentTwoWeeks: 0, gap: 0 }
  const gaps = [0, 0, 0, 0] // matches with a gap of 0, 1, 2, 3 or more
  let most = 0
  let fewest = Infinity

  for (const [week, sessions] of attendance(turnout, number).entries()) {
    const past = nights.slice(-2).reverse() // last week first
    const history = past.flatMap((night, i) => night.map((m): Met => ({ ...m, weeksAgo: (i + 1) as Met['weeksAgo'] })))
    const tonight: Meeting[] = []

    for (const [session, here] of sessions.entries()) {
      const players: Player[] = here.map(m => ({ id: m.id, level: m.level }))
      const met = [...history, ...tonight.map((m): Met => ({ ...m, weeksAgo: 0 }))]
      const rounds = drawSession({ players, met, seed: seedOf(turnout, number) + week * 2 + session })

      const everyone = here.map(m => m.id).sort()
      const sat = new Map(everyone.map(id => [id, 0]))
      for (const round of rounds) {
        const seated = round.courts.flatMap(c => [...c.pairA, ...c.pairB])
        assert.deepEqual([...seated, ...round.subs].sort(), everyone, 'every round seats each player once')
        for (const id of round.subs) sat.set(id, sat.get(id)! + 1)
        for (const { pairA, pairB } of round.courts) {
          const [a, b, x, y] = [...pairA, ...pairB].map(id => levelOf.get(id!)!) as [number, number, number, number]
          const gap = Math.abs(a + b - x - y)
          total.gap += gap
          gaps[Math.min(gap, 3)]!++
        }
      }
      most = Math.max(most, ...sat.values())
      fewest = Math.min(fewest, ...sat.values())
      tonight.push(...meetings(rounds))
    }

    // Each meeting of the same pair, in the same role, beyond the first is a repeat.
    const keys = new Set(tonight.map(pairKey))
    for (const as of ['partner', 'opponent'] as const) {
      total[`${as}Tonight`] += tonight.filter(m => m.as === as).length - [...keys].filter(k => k.startsWith(as)).length
    }
    // Pairs from tonight who also met, in the same role, in the given earlier nights.
    const again = (from: Meeting[][], as: Meeting['as']) => {
      const before = new Set(from.flat().map(pairKey))
      return [...keys].filter(k => k.startsWith(as) && before.has(k))
    }
    const [lastWeek, twoWeeksAgo] = [past.slice(0, 1), past.slice(1)]
    const fromLastWeek = new Set(again(lastWeek, 'partner'))
    total.partnerLastWeek += fromLastWeek.size
    // These two are totalled from week 3 on, when there are two earlier weeks.
    if (past.length === 2) {
      total.partnerTwoWeeksAgo += again(twoWeeksAgo, 'partner').filter(k => !fromLastWeek.has(k)).length
      total.opponentTwoWeeks += again(past, 'opponent').length
    }
    nights.push(tonight)
  }

  const matches = gaps[0]! + gaps[1]! + gaps[2]! + gaps[3]!
  assert.equal(matches, WEEKS * 2 * 4 * courts(turnout), `matches counted for ${turnout}`)
  return { total, gaps, most, fewest }
}

// Averages the seasons; percentages are of all their matches together.
function average(runs: ReturnType<typeof season>[]) {
  const sum = (of: (run: ReturnType<typeof season>) => number) => runs.reduce((n, run) => n + of(run), 0)
  const matches = sum(r => r.gaps[0]! + r.gaps[1]! + r.gaps[2]! + r.gaps[3]!)
  const percent = (gap: number) => `${Math.round(100 * sum(r => r.gaps[gap]!) / matches)}%`
  const perNight = (key: keyof ReturnType<typeof season>['total'], weeks: number) =>
    (sum(r => r.total[key]) / (runs.length * weeks)).toFixed(1)
  return {
    partnerTonight: perNight('partnerTonight', WEEKS),
    opponentTonight: perNight('opponentTonight', WEEKS),
    partnerLastWeek: perNight('partnerLastWeek', WEEKS - 1),
    partnerTwoWeeksAgo: perNight('partnerTwoWeeksAgo', WEEKS - 2),
    opponentTwoWeeks: perNight('opponentTwoWeeks', WEEKS - 2),
    level: percent(0),
    one: percent(1),
    two: percent(2),
    threePlus: percent(3),
    average: (sum(r => r.total.gap) / matches).toFixed(2),
    most: String(Math.max(...runs.map(r => r.most))),
    fewest: String(Math.min(...runs.map(r => r.fewest))),
  }
}

const ROWS: [keyof ReturnType<typeof average>, string][] = [
  ['partnerTonight', 'Same partner twice in one night (times a night)'],
  ['opponentTonight', 'Same opponent again in one night (times a night)'],
  ['partnerLastWeek', "Last week's partner again (pairs a night)"],
  ['partnerTwoWeeksAgo', 'Partner from two weeks ago again (pairs a night)'],
  ['opponentTwoWeeks', 'Opponent from the last 2 weeks again (pairs a night)'],
  ['level', 'Matches with no points gap'],
  ['one', 'Matches with a gap of 1 point'],
  ['two', 'Matches with a gap of 2 points'],
  ['threePlus', 'Matches with a gap of 3 points or more'],
  ['average', 'Average points gap'],
  ['most', 'Most sit-outs for one player in a session'],
  ['fewest', 'Fewest sit-outs for one player in a session'],
]

const results = new Map(TURNOUTS.map(t => [t, average(SEASONS.map(n => season(t, n)))]))

// Opponent meetings in a night, less the number of pairs who are ever in a session together: at least this many are repeats.
function forcedRepeats(turnout: number) {
  return Math.min(...SEASONS.flatMap(n => attendance(turnout, n)).map(sessions => {
    const possible = new Set(sessions.flatMap(here =>
      here.flatMap(a => here.filter(b => a.id < b.id).map(b => `${a.id} ${b.id}`))))
    return Math.max(0, courts(turnout) * 32 - possible.size)
  }))
}

const table = (head: string[], rows: string[][]) =>
  [head, head.map((_, i) => (i ? '---:' : '---')), ...rows].map(r => `| ${r.join(' | ')} |`).join('\n')

// 7pm and 8pm, four rounds each; a match has two partnerships and four opponent pairings.
const scale: [string, number][] = [['Partnerships in a night', 16], ['Opponent pairings in a night', 32]]

// "5% to 7%": a share across some turnouts, from the rounded figures in the table.
function span(turnouts: number[], share: (row: ReturnType<typeof average>, turnout: number) => number) {
  const all = turnouts.map(t => Math.round(share(results.get(t)!, t)))
  const [low, high] = [Math.min(...all), Math.max(...all)]
  return low === high ? `${low}%` : `${low}% to ${high}%`
}
// 2 points or more, added from the two rows shown so the summary matches the table.
const uneven = (row: ReturnType<typeof average>) => parseInt(row.two) + parseInt(row.threePlus)
const partners = (row: ReturnType<typeof average>, t: number) =>
  100 * (Number(row.partnerLastWeek) + Number(row.partnerTwoWeeksAgo)) / (courts(t) * 16)
const opponents = (row: ReturnType<typeof average>, t: number) => 100 * Number(row.opponentTwoWeeks) / (courts(t) * 32)

const sameNight = (t: number) => span([t], row => 100 * Number(row.opponentTonight) / (courts(t) * 32))

const summary = [
  `Matches are closest with 30 or 32 players, where ${span([32, 30], uneven)} of matches have one pair at least 2 points stronger than the other, against ${span([25, 24], uneven)} with 24 or 25 players and ${span([17, 13, 6], uneven)} with 6, 13 or 17.`,
  `From the last two weeks, a partner comes round again most with 13 or 17 players (${span([17, 13], partners)} of partnerships), less with 24 or 25 (${span([25, 24], partners)}) and hardly ever with 30 or 32, while opponents repeat much more often (${span([25, 24, 17], opponents)} of opponent pairings with 17 to 25 players).`,
  `Within one night, people often face the same opponent twice with 6 players (${sameNight(6)} of opponent pairings) or 13 (${sameNight(13)}) and only now and then with 17 (${sameNight(17)}), and with 6 some also get the same partner twice.`,
].join(' ')

const forced = TURNOUTS.filter(t => forcedRepeats(t) > 0)

// The 17-player claim below was measured: 4.0 repeats a night, 3.5 with twice the search.
const report = `# The draw: how it treats repeats and uneven matches

${summary}

- **Points gap:** each player is level 1, 2 or 3. A pair's points are the two levels added together, and the gap is the difference between the two pairs.
- **What the draw does:** it avoids partners and opponents from the last two club nights, last week counting more, and keeps matches close. To avoid one recent partnership it accepts a gap of 2 points, or 3 if the partnership was last week, but not 4. A recent partner can also come back when keeping them apart would mean several recent opponents, or the same opponent twice in one night. Recent opponents can also tip the balance towards a more uneven match.

## By turnout

${table(
  ['Players at 7pm and again at 8pm', ...TURNOUTS.map(String)],
  [
    ...scale.map(([label, per]) => [label, ...TURNOUTS.map(t => String(courts(t) * per))]),
    ...ROWS.map(([key, label]) => [label, ...TURNOUTS.map(t => results.get(t)![key])]),
  ],
)}

Some repeat opponents cannot be avoided with ${forced.join(' or ')} players: a night has more opponent pairings than there are different pairs of players who could meet, so at least ${forced.map(forcedRepeats).join(' and ')} of them each night must be repeats. With 17 players, not all of the repeat opponents are unavoidable: a draw given longer to search finds fewer.

## How these figures were made

- These are made-up seasons, not real club data. Each figure is the average of ${SEASONS.length} seasons of ${WEEKS} weeks for each turnout. Percentages are of all matches in those seasons, and sit-outs are the most and fewest in any of them.
- There are ${members.length} made-up members, a third at each level. Half are regulars and half come now and then: a regular is much more likely to be among those who turn up (weighted 3 to 1).
- "32 players" means 32 at 7pm and 32 at 8pm. About 9 in 10 of the 8pm players also played at 7pm.
- The draw remembers its own earlier draws. The same regulars come most weeks, so meeting some recent opponents again is normal.
- "In one night" covers 7pm and 8pm together.
- The "last week" figures average weeks 2 to ${WEEKS}, because week 1 has nothing before it. The "two weeks ago" and "last 2 weeks" figures average weeks 3 to ${WEEKS}.
- A pair who partnered in both of the last two weeks is counted under last week only.
- Small differences between figures may be chance.
- Percentages are rounded, so they may not add to exactly 100%.
`

writeFileSync(new URL('../docs/draw-report.md', import.meta.url), report)
