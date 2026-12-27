# Club Night

A booking system for a weekly tennis club night. Members join a session on their phone, and at 5:30pm the site works out a fair doubles draw for everyone who's coming.

I help run a tennis club as a volunteer. I wanted club night to run itself each week, cost nothing a month, and be easy to hand over to whoever comes next.

**Status:** stage 1 of 5 is finished: the look, the booking rules and the draw. There's no live site yet. The screens are working mock-ups, and every player is made up.

![The signup sheet and the draw on a phone](docs/screens.png)

## The hard parts

**Who gets a place.** Each session holds 32. Your first session is safe, and a second one is only yours if there's still room at 5:30pm. A guest who has paid keeps their place. Someone who cancels late goes to the back of the queue the next week, and other players can't see that. All of this has to hold up when lots of people tap Join in the same second.

**A fair draw.** Each session has four rounds of doubles on up to six courts. The draw tries to:

1. never give you the same partner twice in a night, or the same opponent
2. avoid people you've partnered in the last two weeks
3. keep both sides of the net about equally strong

Those goals compete, so I ran ten pretend seasons at seven different turnouts to see what each choice cost. My first version put variety first, and with 32 players about a quarter of matches were lopsided. I decided a close game matters more than a familiar partner. Now it's about 1 in 200 on a full night, and nobody in those seasons got a partner from the last two weeks. Smaller nights are harder, and the [draw report](docs/draw-report.md) shows by how much.

**Keeping details private.** Names are for signed-in members, and contact details are for organisers. The database enforces that, so a mistake on a screen can't leak them.

## How it works

| Part | What it does |
|---|---|
| [`supabase/migrations`](supabase/migrations) | Postgres tables, access rules and booking functions. Every change locks the night first, so simultaneous bookings can't overfill a session |
| [`supabase/functions/_shared/draw`](supabase/functions/_shared/draw) | The draw, which starts with a random one and improves it with simulated annealing, and the rules for replacing someone who drops out |
| [`tests`](tests) | 202 tests, including people booking, cancelling and paying at the same moment |
| [`scripts/simulate-season.ts`](scripts/simulate-season.ts) | The pretend seasons behind the draw report |
| [`mockup`](mockup) | The signup sheet and draw screen in plain HTML. Open `mockup/index.html` and use the Preview menu |

## How I built it

I'm not a developer. I set the rules, chose the design and made the trade-offs, and [Claude Code](https://claude.com/claude-code) wrote the code. Each piece was checked by a separate AI reviewer before I accepted it. One of those checks caught that my first draw figures came from a single lucky season, which is why the report now averages ten.

## Run it

You need Node 26. The database tests also need Docker. The start command uses [Colima](https://github.com/abiosoft/colima) on a Mac.

```sh
npm install
npx vitest run tests/draw   # the draw only, no database needed
npm run db:start            # start the local database
npm run db:reset            # build the tables
npm test                    # everything
npm run draw:report         # rebuild the draw report, takes a few minutes
```

## What's next

The member site, guest payments and weekly emails, organiser tools, then launch.
