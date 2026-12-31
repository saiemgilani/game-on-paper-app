/**
 * How the basketball numbers are made and how they tested ('bball-methods', ACC-2026-0468), an entry a rating. Every figure is a recorded test of ours;
 * `source` names the record (a sportsdataverse-py path unless it says otherwise) and is not shown. No test on held-out games: the entry says so.
 */
import { LEAGUES, type BasketballLeague } from './league';

export interface Method {
    id: string; name: string; leagues: readonly BasketballLeague[];
    what: string; how: string;
    /** how it did on what it had not seen: games, possessions, shots or a next season, whichever the test counts (the text says which) */
    test: Partial<Record<BasketballLeague, string>> & { all?: string };
    fails: string; source: string;
}
export interface MethodChange { day: string; ids: string[]; leagues: readonly BasketballLeague[]; text: string; /** whether numbers already published for finished seasons moved */ past: boolean }

const PRO = ['nba', 'wnba'] as const, COLLEGE = ['mbb', 'wbb'] as const, ALL = [...PRO, ...COLLEGE] as const;

export const METHODS: readonly Method[] = [
    { id: 'win-probability', name: 'Live win probability', leagues: ALL,
        what: "The home team's chance to win from this point of the game.",
        how: 'A model trained on past play-by-play, from the score, the time left, who has the ball and how strong the teams were before the game.',
        test: {
            nba: 'On all 1,321 games of 2025-26, which it was not trained on, its Brier score was 0.145, against 0.152 for the version it replaced. Lower is better, and always saying 50% scores 0.250.',
            wnba: 'On all 312 games of 2025, which it was not trained on, its Brier score was 0.165. Lower is better, and always saying 50% scores 0.250.',
            mbb: 'On 6,275 games of 2025-26, which it was not trained on, its Brier score was 0.132, against 0.134 for a simple formula from the score and the clock. Lower is better, and always saying 50% scores 0.250.',
            wbb: 'On 6,011 games of 2025-26, which it was not trained on, its Brier score was 0.120, against 0.121 for a simple formula from the score and the clock. Lower is better, and always saying 50% scores 0.250.',
        },
        fails: 'It does not know who is hurt, who has fouled out or who is on the floor.',
        source: 'tools/models/nba_prediction/in_game_wp_{nba,wnba}_holdout.json; mbb/models/{mbb,wbb}_in_game_wp.card.json fit_holdout.holdout.hfa_prior' },
    { id: 'pregame', name: 'Pregame projection', leagues: ALL,
        what: 'The expected margin and each team\'s chance to win before tip-off.',
        how: 'The gap between the two teams\' adjusted ratings, plus home court. Early in a season last season\'s ratings count too, and fade as games are played.',
        test: {
            nba: 'On 3,961 games from 2023-24 to 2025-26 it was far better than home court alone (log loss 0.609 against 0.689, lower is better) and behind the closing betting line (0.584).',
            wbb: 'The chances were made bolder after a test planned in advance: on 2025-26, which it had not seen, that cut log loss by 0.004.',
            mbb: 'We tested making the chances bolder, as in the women\'s game, and it did not help, so they come straight from the margin.',
            wnba: 'Home court and the spread of results were set on 2024 games. It has not been compared with a simpler method on seasons it had not seen.',
        },
        fails: 'It does not know about injuries, rest or travel.',
        source: 'tools/models/nba_prediction/in_game_wp_nba_card_metrics.json prior_gate; model_ledger.json wbb/mbb pregame_prob_calibration, wnba pregame_constants' },
    { id: 'team-strength', name: 'Adjusted team ratings', leagues: ALL,
        what: 'Points scored and allowed per 100 possessions, adjusted for the opponents faced.',
        how: 'Every team\'s offense and defense are solved for together over the whole season, so beating a good team counts for more. Few games pull a rating toward average.',
        test: {
            nba: 'As the base of our season odds, on 3,376 games from 2023-24 to 2025-26 it did slightly better than ratings from box scores (log loss 0.617 against 0.619).',
            wnba: 'As the base of our season odds, on 461 games from 2024 and 2025 it tied ratings from box scores.',
            // the plain margin has its own fitted scale and temperature
            mbb: 'Used the way our pregame projection uses it, with last season\'s ratings blended in, it did far better than a team\'s plain margin per 100 possessions so far in each season from 2022-23 to 2025-26: a log loss of 0.535 against 0.601 on 22,963 games, each forecast from earlier games only. Lower is better. It missed the final margin by 9.1 points on average, against 10.2. The plain margin is an easy rival, because it ignores the schedule, and some of our settings were chosen after seeing these seasons.',
            wbb: 'Used the way our pregame projection uses it, with last season\'s ratings blended in, it did far better than a team\'s plain margin per 100 possessions so far in each season from 2022-23 to 2025-26: a log loss of 0.464 against 0.565 on 22,316 games, each forecast from earlier games only. Lower is better. It missed the final margin by 9.9 points on average, against 11.9. The plain margin is an easy rival, because it ignores the schedule, and some of our settings were chosen after seeing these seasons.',
        },
        fails: 'It rates the season so far: a trade or an injury last week barely moves it.',
        source: 'nba/nba_season_sim.py SIM_CONSTANTS comment; tools/models/mbb_prediction/rating_ideas_check.json raw_against_today' },
    { id: 'daily-rating', name: 'Current impact', leagues: PRO,
        what: 'How many points per 100 possessions a player is worth today, on offense and defense.',
        how: 'It starts from what the player\'s box scores of the last year say, then moves with how the team does when the player is on the floor, game by game.',
        test: { nba: 'Five players\' ratings added up should predict the five. Over 673,157 possessions from 2023-24 to 2025-26, a point of the sum was worth 0.90 to 0.96 points on offense and 0.95 to 1.10 on defense; 1 would be perfect. In each of the 13 seasons to 2025-26 it also guessed the next four weeks of possessions better than a rating from the season so far.',
            wnba: 'Its settings were fitted on 2007 to 2013. In each of the 13 seasons from 2014 to 2026 it guessed the next four weeks of possessions better than a rating from the season so far. The gain is small on any one possession, because one possession is mostly luck.' },
        fails: 'A rookie, or a player back from a long absence, is mostly the starting guess. It says nothing about fit.',
        source: 'nba/nba_current_impact.py; lineup-sum/RESULT.md (project files); tests/fixtures/wnba_current_impact/report.json gate_vs_season_to_date.current' },
    { id: 'season-impact', name: 'RAPM, BPM and WAR', leagues: PRO,
        what: 'What a player was worth over one season: from who was on the floor (RAPM), from the box score (BPM), and as wins (WAR).',
        how: 'RAPM solves for every player at once from each possession\'s ten players. BPM weighs box-score numbers. WAR turns value and playing time into wins above a replacement player.',
        test: { all: 'They describe a season that happened. We check them against published versions, not on games they had not seen.' },
        fails: 'One season of RAPM is noisy: teammates who always play together are hard to tell apart. BPM sees little of defense.',
        source: 'model_ledger.json nba player_impact_rapm_family' },
    { id: 'epv', name: 'Expected possession value', leagues: ALL,
        what: 'The points a possession is worth at each moment, and how much each play changed that.',
        how: 'A model trained on past possessions, from how the possession began, the clock, the score, the last event and where the shot came from.',
        test: { all: 'On a whole later season it was not trained on, its error was smaller than that of a table of averages for the same situations, in all four leagues.' },
        fails: 'It sees the play-by-play, not the court: an open three and a guarded one count the same until the shot goes in or not.',
        source: 'tools/models/nba_epv/epv_{nba,wnba,mbb,wbb}_holdout.json paired_vs_cell_mean (upper bounds all below 0)' },
    { id: 'shot-quality', name: 'Points over expected', leagues: ALL,
        what: 'How many points a player\'s or team\'s field goals should have brought, and how many more or fewer they did.',
        how: 'Each shot is priced at the league\'s make rate from that spot, distance and shot value over the year before the game. A spot with few shots is pulled toward the rate at its distance. POE/100 expresses the difference between scored and expected points per 100 attempts. The typical swing assumes independent shots with fixed make chances. The z-score divides total POE by that swing. For 2025–27, adjusted player rates use a league prior fitted on 2022–24 to pull noisier estimates toward zero.',
        // Brier scores are the holdout seasons' weighted by shots; "within" is the worst season's sum(xpts) / sum(pts)
        test: {
            nba: 'On 657,388 shots from 2023-24 to 2025-26 its Brier score was 0.230, against 0.241 for the league\'s rates on twos and threes alone. Lower is better. It was only a little better than distance alone. Expected points came within 0.4% of the points scored in every season. The size of a spot was chosen after seeing these seasons, so the college tests are the cleaner ones.',
            wnba: 'On 178,774 shots from 2022 to 2026, which its settings had not seen, its Brier score was 0.230, against 0.241 for the league\'s rates on twos and threes alone. Lower is better. It did no better than distance alone. Expected points came within 0.8% of the points scored in every season.',
            mbb: 'On 1,406,809 shots from 2024-25 and 2025-26, which its settings had not seen, its Brier score was 0.230, against 0.240 for the league\'s rates on twos and threes alone. Lower is better. It also beat distance alone, by a little. Expected points came within 0.2% of the points scored in both seasons.',
            wbb: 'On 1,311,410 shots from 2024-25 and 2025-26, which its settings had not seen, its Brier score was 0.228, against 0.237 for the league\'s rates on twos and threes alone. Lower is better. It also beat distance alone, by a little. Expected points came within 1% of the points scored in both seasons.',
        },
        fails: 'It does not see the defender or the kind of shot: an open jumper and a guarded one from the same spot are priced the same. Free throws are left out.',
        source: 'sdv-db tests/fixtures/shot_quality/README.md, Holdout results' },
    { id: 'play-styles', name: 'Player roles', leagues: ALL,
        what: 'The kind of player someone is, such as a primary ball handler or a spot-up shooter.',
        how: 'Players are grouped by what they do on the floor, not by how well. Each season\'s players are placed in the same fixed groups.',
        test: {
            mbb: 'Grouping 2025-26 again from scratch put players together the same way far more than chance would (agreement 0.80, against 0.48 with the numbers shuffled).',
            wbb: 'Grouping 2025-26 again from scratch put players together the same way far more than chance would (agreement 0.73, against 0.47 with the numbers shuffled).',
            wnba: 'Grouping 2023 to 2026 again from scratch put players together the same way more than chance would (agreement 0.50, against 0.22 with the numbers shuffled).',
            nba: 'Grouping later seasons again from scratch put players together on offense the same way far more than chance would (agreement 0.47, against 0.12 with the numbers shuffled).',
        },
        fails: 'Many players sit between two roles, and a label hides that.',
        source: 'model_ledger.json play_style_archetypes; nba/models/*_play_style*.json; mbb/models/*_play_style_player.json' },
    { id: 'skill-scores', name: 'Skill scores', leagues: ['nba'],
        what: 'How good a player is at ten things, such as driving, passing or protecting the rim, against the season\'s other regulars.',
        how: 'Each skill averages two or three tracking and hustle numbers. A number from few chances is pulled toward average, by an amount fitted on 2013-14 to 2023-24.',
        test: { nba: 'On 2024-25 and 2025-26, which the fitting had not seen, every number used guessed a player\'s next season better than the league average did. The skills themselves carried over well: a correlation of 0.61 for ball security to 0.92 for rim protection. Added up into an expected RAPM, they helped guess the next season: in 2023-24 to 2025-26, RAPM and the expected number together missed by less than RAPM alone.' },
        fails: 'It says what a player does well, not how much it wins. Defense away from the ball, and who was guarding whom, are not in it.',
        source: 'skills/RESULT.md and skills-impact/RESULT.md (project files)' },
    { id: 'season-odds', name: 'Season odds', leagues: PRO,
        what: 'Each team\'s chances of the playoffs, a seed and the title.',
        how: 'The rest of the season is played out thousands of times from today\'s adjusted ratings, starting from last season\'s when few games are in.',
        test: {
            nba: 'Projecting every later game from weekly cutoffs in 2023-24 to 2025-26, it beat ratings from box scores by a little (log loss 0.617 against 0.619). Starting from last season\'s ratings helped most in the first weeks.',
            wnba: 'Projecting every later game from weekly cutoffs in 2024 and 2025, it tied ratings from box scores.',
        },
        fails: 'It plays every game with the team as rated now. It does not know about future trades, rest or injuries.',
        source: 'nba/nba_season_sim.py SIM_CONSTANTS and PRESEASON comments' },
];

/** Newest first. Only changes to published numbers, each from its record. */
export const METHOD_CHANGES: readonly MethodChange[] = [
    // project record hoop-impact-bench/offset/FINDING.md, hoopR-nba-stats-data PR #108, wehoop-wnba-stats-data PR #61
    { day: '2026-12-26', ids: ['daily-rating'], leagues: PRO, past: true, text: 'Zero now means the league average on every date, weighted by possessions played. It used to sit too low, so most ratings came down: by about 0.6 to 1 point per 100 possessions in the NBA and 0.9 to 2.4 in the WNBA. That part moved everyone on a date by the same amount. Every season was also built again from the newest play-by-play, which moved a typical player up to three places in a season\'s ranking.' },
    // project record darko-impact/, hoopR-nba-stats-data PRs #83, #90, #92
    { day: '2026-12-23', ids: ['season-impact'], leagues: ['nba'], past: true, text: 'RAPM and the ratings built on it were fit again for 29 of the 31 seasons, after the play-by-play behind them was corrected. 1996-97 and 2003-04 kept their numbers, because their corrected files did not pass our checks.' },
];

export const methodsFor = (league: BasketballLeague): Method[] => METHODS.filter((m) => m.leagues.includes(league));
export const changesFor = (league: BasketballLeague): MethodChange[] => METHOD_CHANGES.filter((c) => c.leagues.includes(league));
export function testOf(m: Method, league: BasketballLeague): string {
    const t = m.test[league] ?? m.test.all;
    if (!t) throw new Error(`${m.id} says nothing about how it tested in the ${LEAGUES[league].shortName}`);
    return t;
}
