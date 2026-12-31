---
slug: garbage-time
related: [adjusted-epa-play, epa-per-play-epa-play, win-probability-wp, net-epa-per-play]
usedIn: ['/year/{season}/teams/differential']
exampleGameId: '401752696'
---
## How We Calculate It

We look at two things: the quarter, and the score before the snap. The bar drops as the game goes on, because there is less time to come back.

| Quarter | Garbage time when the margin is |
| --- | --- |
| First | 44 or more |
| Second | 38 or more |
| Third | 28 or more |
| Fourth and overtime | 22 or more |

It does not matter which team is ahead, or which one has the ball. The rule checks every play on its own, so a game can go into garbage time and come back out. If a team cuts a 28-point lead to 21 in the third quarter, the next play counts again.

Our NFL numbers use the same margins as our college numbers.

## Where We Use It

- **[Adjusted EPA/Play](/glossary/adjusted-epa-play)** drops these plays, both when it rates opponents and when it measures the team.
- **Raw numbers keep them.** [EPA per play](/glossary/epa-per-play-epa-play), success rate, explosive play rate and havoc rate on the season leaderboards count every pass and run.
- **College game pages let you choose.** If a finished game had garbage time, Team Stats has an All view and a Non-garbage view.

## An Example

[Wisconsin at Alabama](/game/401752696) on September 13, 2025 was over early. Alabama led 21-0 at halftime, which is not garbage time. On its first snap of the third quarter it scored again to make it 28-0. That is a 28-point margin, so the game crossed the line. Wisconsin returned the next kickoff for a touchdown, the margin fell to 21, and plays counted again. Then Alabama scored to make it 35-7. Every pass and run after that was garbage time.

Look at what happens to each offense when those plays come out.

- **Alabama:** 52 plays at 0.36 EPA per play. Without garbage time, 35 plays at **0.61**.
- **Wisconsin:** 51 plays at -0.05 EPA per play. Without garbage time, 21 plays at **-0.42**.

The final numbers make Wisconsin's offense look close to average. It did much of that damage after the game was decided. While the result was still open, only 5 of its 21 plays were [successful](/glossary/successful-play-success-rate).

This game is an extreme case. Over a full season of games between FBS teams, the rule drops about 9% of plays.

## What It Leaves Out

- **The clock inside a quarter.** A 21-point lead with a minute left is not garbage time by this rule, even though the game is over.
- **Who is on the field.** The rule does not check whether the starters have come out.
- **Strength.** A 24-point lead in the second quarter counts the same for a heavy favorite and for an underdog.

We keep the rule simple so you can check it yourself from the score and the quarter. For a finer view of when a game was decided, use the [win probability](/glossary/win-probability-wp) chart.
