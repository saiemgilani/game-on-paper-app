---
slug: win-probability-wp
related: [expected-points-added-epa, fourth-down-recommendations, win-probability-left-on-the-field, garbage-time]
usedIn: ['/year/{season}/teams/fourth-downs']
exampleGameId: '401752696'
---
## How We Calculate It

Before each play, the model looks at the state of the game and gives the offense a chance to win. It uses:

- the score
- the time left in the half and in the game
- the down, the distance and the yards to the goal line
- each team's timeouts
- which team is at home, and which one gets the second-half kickoff
- the pregame point spread

The college model also uses the quarter and the expected points of the current drive.

The spread matters most at kickoff and then fades. By halftime it carries about 14% of its starting weight. From there, what has happened in the game says much more than what people expected before it.

**Win probability added (WPA)** is the change from one play to the next. If a team goes from 60% to 65%, the play was worth 5 points of win probability. Timeouts are worth 0.

## An Example

Alabama was favored by 18.5 points at home in [Wisconsin at Alabama](/game/401752696) on September 13, 2025. The game was 0-0 at kickoff, but it did not start at 50%. The model gave Alabama 89.8%.

Two interceptions in that game show how win probability differs from [EPA](/glossary/expected-points-added-epa).

- **First quarter, 0-0.** Wisconsin threw an interception from the Alabama 46. It cost 4.92 EPA, and Wisconsin's chance to win fell from 13.6% to 10.6%.
- **Third quarter, down 28.** Wisconsin threw another one from the Alabama 21. It cost more EPA, 5.80. Its chance to win went from 0.5% to 0.1%, because there was almost nothing left to lose.

The biggest play of the day by EPA was Wisconsin's 95-yard kickoff return touchdown, worth 9.14. It came when Wisconsin was down 28-0, and it moved the team's chance to win from 0.2% to 1.0%.

## What It Tells You

Use win probability to follow the story of a game. Each game page draws it as a chart, and a steep move on the chart is a play that mattered. The Most Important Plays list ranks plays by the size of their WPA, for either team.

It is also how we grade decisions. Our [fourth-down recommendations](/glossary/fourth-down-recommendations) compare the win probability of going for it, kicking and punting.

## What It Leaves Out

- **How well a team played.** A great drive in a decided game barely moves it. EPA is the better measure of quality.
- **News the model can't see.** It does not know that a quarterback just got hurt, or that it started to rain.
- **Certainty.** A team at 95% should still lose about one time in 20. An upset does not mean the number was wrong.
