---
slug: successful-play-success-rate
related: [epa-per-play-epa-play, explosive-play-explosiveness, expected-points-added-epa, havoc-rate]
usedIn: ['/charts/trends', '/charts/builder']
exampleGameId: '401752696'
---
## How We Calculate It

A play is a success if its [EPA](/glossary/expected-points-added-epa) is above zero. Success rate is the number of successful plays divided by all plays. The size of the gain does not matter: +0.01 and +5 both count once.

The season leaderboards use passes and runs only, without kneel-downs. College numbers use games between two FBS teams, and NFL numbers use the regular season. For a defense, the number is the success rate it allowed, so lower is better.

## An Example

[Wisconsin at Alabama](/game/401752696) on September 13, 2025 has plays that show why we use EPA and not yards.

- Alabama ran for 7 yards on 3rd & 9. The play was worth -0.68 EPA, because the next down was fourth. **Not a success.**
- Wisconsin ran for 3 yards on 2nd & 1 and got the first down. The play was worth -0.16 EPA. The offense was already expected to convert, and a gain of 3 left it slightly worse off than the model expected. **Not a success.**
- Wisconsin ran for 1 yard on 4th & 1. The play was worth 1.67 EPA, because it kept the ball. **A success.**

That second play is the one people argue about. A first down is usually a success. It isn't always one, because the bar is what the offense was expected to do from that spot.

For the game, 27 of Alabama's 52 plays were successful, or **51.9%**. The Crimson Tide succeeded on 19 of 31 pass plays (61.3%) and 8 of 21 runs (38.1%). Wisconsin succeeded on 22 of 51 plays, or **43.1%**.

## What It Tells You

Success rate measures how steady an offense is. A high rate means it keeps moving the ball and stays out of long third downs.

It also resists flukes. One 75-yard touchdown can lift a team's [EPA per play](/glossary/epa-per-play-epa-play) for the whole game, but it adds only one successful play. When the two numbers disagree, look at why:

- **High EPA per play, low success rate:** the offense lived on a few big plays.
- **Low EPA per play, high success rate:** the offense moved the ball, but it lacked big gains or gave points back on turnovers and sacks.

## What It Leaves Out

- **How good the good plays were.** That is the job of [explosiveness](/glossary/explosive-play-explosiveness).
- **How bad the bad plays were.** An interception and a run for no gain both count as one failed play.
- **The opponent.** Our success rate is not adjusted for the schedule.

Be careful when you compare our numbers with another site's. A success rate built on yards sets a fixed target for each down, so the same team can have two different rates.
