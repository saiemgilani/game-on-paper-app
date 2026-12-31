---
slug: fourth-down-recommendations
related: [win-probability-wp, fourth-down-agreement-rate, win-probability-left-on-the-field, expected-points-added-epa]
usedIn: ['/year/{season}/teams/fourth-downs']
exampleGameId: '401752696'
---
## How We Calculate It

On every fourth down, we work out the offense's [win probability](/glossary/win-probability-wp) for each choice.

- **Go for it.** The model gives a chance to each possible gain, from a loss of 10 yards to a gain of 65. We find the win probability after each one, then average them so that likelier gains count for more. A gain that is too short hands the ball to the other team.
- **Kick a field goal.** We take the chance of a make and mix two results. A make adds 3 points and leads to a kickoff. A miss gives the other team the ball.
- **Punt.** We average over where punts from that spot have ended up.

The highest number is the recommendation. The confidence label comes from the gap between going for it and the better kick. A small gap means the choices are close.

Long field goals get extra caution. In the college model, a kick from outside the opponent's 42-yard line gets no chance, and a kick from the 35 or farther loses a tenth of its chance. The NFL model does the same with a longer range: no chance from the 45 or farther, and the cut starts at the 38.

## An Example

[Wisconsin at Alabama](/game/401752696) on September 13, 2025 had two close calls for Alabama in the first quarter, both at 0-0.

**4th & 2 at the Alabama 46.**

- Go: **88.5%**
- Punt: 88.0%
- Field goal: 86.1%

The model said go. The gap was half a point, so the confidence was LOW. The chance to convert was 64.1%. A conversion would have put Alabama at 90.1%, and a failure at 85.7%. Alabama went for it and threw an incompletion.

**4th & 1 at the Wisconsin 2.**

- Go: **90.6%**
- Field goal: 89.7%

The kick was close to automatic, at 95.6%. The model still said go, because the chance to convert was 70.3% and a touchdown is worth more than twice a field goal. The confidence was LOW again. Alabama went for it and scored.

The first call failed and the second one worked. Both were the right side of a close decision.

## What It Tells You

Judge the decision by what the coach knew before the snap. A good choice can fail. A gap of half a point is close to a coin flip, and no coach should be blamed for either side of it. A gap of 5 points is a mistake that costs real chances to win.

You can find the recommendation on any fourth down on a game page. Open the play to see each choice, and look for the red label when the team chose something else. The Fourth Down Decisions panel adds up each team's calls.

## What It Leaves Out

- **The people.** The model does not know that your kicker is hurt or that your line is winning every short run.
- **The weather.** Wind and rain are not in the numbers. The NFL model knows what kind of roof the stadium has, and that is all.
- **The play call.** It rates the choice to go, not the play the coach picked.

When the gap is small, those things can and should decide it.
