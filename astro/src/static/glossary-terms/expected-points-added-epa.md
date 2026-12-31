---
slug: expected-points-added-epa
related: [epa-per-play-epa-play, adjusted-epa-play, win-probability-wp, explosive-play-explosiveness]
usedIn: ['/charts/trends', '/charts/builder']
exampleGameId: '401752696'
---
## How We Calculate It

Expected points answer one question: which team scores next, and how many points is it worth? Our models read the down, the distance, the yards to the goal line and the time left in the half. The college model also reads the score. The NFL model reads each team's timeouts, which team is at home and the type of roof instead. Each model gives a chance to each way the next score can happen: a touchdown, a field goal or a safety for either team, or no more scoring. The expected points are the average of those outcomes, with the likelier ones counting for more. They can be negative. A team backed up near its own goal line is more likely to give up the next score than to get it.

EPA is the expected points after the play minus the expected points before it.

- **Scores count for what they are.** A touchdown with the extra point is worth 7, a field goal 3 and a safety 2.
- **A turnover flips the sign.** The other team's expected points count against the offense that lost the ball.
- **Timeouts are worth 0.**
- **The clock can run out.** If a half ends with no score, the offense loses whatever it was expected to get.
- **The defense gets the opposite number.** A play worth +1 to the offense is worth -1 to the defense.

## An Example

[Wisconsin at Alabama](/game/401752696) on September 13, 2025 shows how the numbers move.

- Wisconsin started at its own 25 on 1st & 10, worth 0.74 expected points. A 9-yard completion made it 2nd & 1 at the 34, worth 1.83. The play added **1.09 EPA**.
- Later in the first quarter, Wisconsin had 1st & 10 at the Alabama 46, worth 2.96. An interception gave Alabama the ball in a spot worth 1.95 to Alabama. The play cost Wisconsin about **4.9 EPA**: the 2.96 it had, plus the 1.95 it handed over.
- Early in the third quarter, a 75-yard touchdown pass took Alabama from 2.92 expected points to 7. That is **4.08 EPA**. The offense was already expected to score some of those points, so it does not get credit for all seven.

## What It Tells You

EPA puts every play on the same scale, in points. Yards can't do that. Nine yards on 1st & 10 is a good play, and nine yards on 3rd & 15 usually brings on the punter. EPA knows the difference because it looks at where the play left the offense.

Add it up and you get a player's or a team's total. Divide by plays and you get [EPA per play](/glossary/epa-per-play-epa-play), which is better for comparing teams that ran a different number of snaps.

## What It Leaves Out

- **Who did it.** A long touchdown pass is one number. The line, the receiver and the quarterback all share it.
- **The opponent.** Four points of EPA against a weak defense look the same as four against a strong one. [Adjusted EPA/Play](/glossary/adjusted-epa-play) corrects for that.
- **The stakes.** A touchdown in a lost game still earns full EPA. [Win probability](/glossary/win-probability-wp) tells you whether a play changed the result.
