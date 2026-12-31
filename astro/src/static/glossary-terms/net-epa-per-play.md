---
slug: net-epa-per-play
related: [epa-per-play-epa-play, adjusted-epa-play, expected-points-added-epa, garbage-time]
usedIn: ['/charts/builder']
exampleGameId: '401752696'
---
## How We Calculate It

Start with the [EPA per play](/glossary/epa-per-play-epa-play) of a team's offense. Subtract the EPA per play its defense allowed. That's it.

A good defense allows a negative number, and subtracting a negative adds to the total. An offense at 0.10 with a defense at -0.10 has a net of 0.20.

There are two versions on the net leaderboard.

- **Raw** uses every pass and run in the games we count. College numbers use games between two FBS teams, and NFL numbers use the regular season.
- **Adjusted** does the same subtraction with [Adjusted EPA/Play](/glossary/adjusted-epa-play). It corrects for the opponents and leaves out [garbage time](/glossary/garbage-time).

## An Example

In [Wisconsin at Alabama](/game/401752696) on September 13, 2025, Alabama's offense averaged 0.36 EPA per play. Its defense allowed -0.05.

0.36 minus -0.05 is **0.41**. That is Alabama's net EPA per play for the game. Wisconsin's is the same number with the sign flipped, because one team's offense is the other team's defense.

Over a season the two sides no longer mirror each other. A team's net number then compares it with everyone it played.

A net number does not tell you how a team got there. Take two teams at 0.10:

- one with an offense at 0.20 and a defense that allows 0.10
- one with an offense at 0.00 and a defense that allows -0.10

They are equally good on a typical snap, and they play very different games.

## What It Tells You

Net EPA per play is one number for how much better a team is than its opponents, snap for snap. Zero is a team that breaks even.

It has two advantages over point margin.

- **It does not reward pace.** A team that runs 80 plays a game can win by more points than a team that runs 55 and be no better on each one.
- **It has more to work with.** A game has a handful of scores and more than a hundred plays. The number uses all of the plays.

Use the raw version to describe what happened. Use the adjusted version to compare teams, above all in college football, where schedules differ so much.

## What It Leaves Out

- **Special teams.** A return touchdown, a blocked punt or a missed field goal is not in this number. Wisconsin's 95-yard kickoff return touchdown in the Alabama game does not count here.
- **The order of the plays.** A team can win the average snap and lose the game on two plays at the end. For that, look at [win probability](/glossary/win-probability-wp).
- **Balance between the sides.** The average treats offense and defense as equal halves, even if one of them was on the field for far more snaps.

Early in the season, treat it as a first draft. A few games against weak or strong opponents can move it a long way.
