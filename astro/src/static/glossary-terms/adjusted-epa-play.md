---
slug: adjusted-epa-play
related: [epa-per-play-epa-play, net-epa-per-play, garbage-time, adjusted-epa-drive]
usedIn: ['/charts/builder']
exampleGameId: '401752696'
---
## How We Calculate It

There are three steps.

1. **Pick the plays.** We keep passes and runs that are not in [garbage time](/glossary/garbage-time). College numbers use games between two FBS teams. NFL numbers use the regular season and the same rule.
2. **Rate every opponent.** One model looks at all of those plays together. It splits the [EPA](/glossary/expected-points-added-epa) of each play into the offense, the defense and home field. A team with few plays is pulled toward the league average, because a small sample can fool you. At 43 plays, the model keeps about half of a team's own signal. At 430 plays it keeps about 91%.
3. **Adjust each game.** A defense's rating is what an average offense would be expected to average against it. We take the offense's EPA per play in a game and subtract that rating. A defense gets the same treatment against the offense it faced. The season number is the average of a team's games, and each game counts the same.

A team needs at least two games before it gets a number. Net is the offense's number minus the defense's number.

Zero is close to an average team. Lower is better for a defense, because the number is EPA allowed.

## An Example

[Wisconsin at Alabama](/game/401752696) on September 13, 2025 shows how much the first step can matter. Alabama led 35-7 in the third quarter, a margin of 28 points. That is more than 27, so the rest of the game was garbage time.

- **Raw:** Alabama ran 52 plays and averaged 0.36 EPA.
- **Without garbage time:** 35 of those plays are left, and they averaged 0.61.

So Alabama's game goes into the adjustment at 0.61. The next step subtracts the rating of Wisconsin's defense. Suppose an average offense would be expected to average -0.05 against it, a good defense. The game would then count as 0.66. Against a weak defense with a rating of 0.10, the same 0.61 would count as only 0.51.

## What It Tells You

This is the number to use when you compare two teams that did not play the same schedule. That is most of college football, where a team sees only a small part of the FBS in a season. An offense that averages 0.10 against strong defenses can be better than one that averages 0.15 against weak ones.

It moves for a reason you may not expect. When an old opponent has a good or bad week, that opponent's rating changes, and your team's number changes too, even on a bye.

## What It Leaves Out

- **Special teams.** Only passes and runs count.
- **Injuries and lineups.** An opponent has one rating for the season, even if its quarterback missed the game against you.
- **When a game was played.** September counts as much as November.
- **A prediction.** It describes what a team has done against the teams it has played. [Net EPA per play](/glossary/net-epa-per-play) puts both sides of the ball in one number.
