# Adjusted POE per 100 field goal attempts

The adjustment estimates a player's scoring above the league benchmark for a
single stint with one team. We report it alongside the observed rate. The
estimate can reflect role, defensive pressure and shot selection as well as
shooting ability. A traded player has a separate estimate for each team.

For each player/team row let `n` be attempts, `y = 100 × poe / n` and
`s = 100 × poe_se / n`. We approximate the sampling distribution by a
normal distribution with variance `s²`, conditional on independent shots
with fixed make probabilities. The league prior is normal with mean zero
and variance `v`. Its posterior mean is `y × v / (v + s²)`. This shrinks
noisier rates more. Raw scores, z-scores and the shooting band stay unchanged.

We estimate `v = Σ n(y² − s²) / Σ n` per league on the 2022–24 seasons.
Weighting by attempts gives high-volume stints more influence. Current
coverage is 2025–27. Recheck before extending that window.

## Replay

From `astro`, run `node scripts/fit-poe-talent.mjs` with `SDV_AUTH_TOKEN`
set for read-only access, or pass a directory of captured API responses
named `<schema>-<season>.json`. Use the script's player-row query for
`shot_quality_season` for 2022–26. Each league uses its own season labels.

The Dec 30, 2026 replay used 2025 rates to estimate 2026 rates for returning
player/team pairs. Errors are root mean square points per 100 FGA, weighted
by 2026 attempts. Zero predicts the league benchmark for everyone.

| League | Training stints | Returning pairs | Raw | Adjusted | Zero |
| --- | ---: | ---: | ---: | ---: | ---: |
| NBA | 1,955 | 325 | 10.17 | 7.40 | 8.65 |
| WNBA | 513 | 85 | 11.31 | 8.91 | 11.90 |
| MBB | 14,527 | 1,510 | 17.09 | 11.39 | 12.45 |
| WBB | 13,670 | 1,848 | 16.20 | 11.33 | 13.28 |

This holdout checks the adjustment over one transition. It excludes
players without a returning team match and one 2025 WNBA attempt with
an unassigned team. It uses the current upstream shot model. Historical
corrections can move the fitted values, and this check does not validate
the underlying make probabilities or generalization to new teams.
