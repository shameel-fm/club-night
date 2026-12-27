import type { Court, Round, Seat } from './draw.ts'

export function dropOut(rounds: Round[], playerId: string, fromRound: number) {
  const changes: { round: number; court: number; out: string; in: Seat }[] = []
  const next = rounds.map((round, r): Round => {
    if (r < fromRound) return round
    const subs = round.subs.filter(id => id !== playerId)
    const courts = round.courts.map((c): Court => {
      if (![...c.pairA, ...c.pairB].includes(playerId)) return c
      const replacement = subs.shift() ?? null
      const swap = (seat: Seat) => (seat === playerId ? replacement : seat)
      changes.push({ round: r, court: c.court, out: playerId, in: replacement })
      return { court: c.court, pairA: [swap(c.pairA[0]), swap(c.pairA[1])], pairB: [swap(c.pairB[0]), swap(c.pairB[1])] }
    })
    return { courts, subs }
  })
  return { rounds: next, changes }
}
