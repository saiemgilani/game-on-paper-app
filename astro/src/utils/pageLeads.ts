/**
 * 'easy-read': the plain sentence a page opens with, saying what it has before the pickers and tables. GenericPage puts it under
 * the heading of any page here that doesn't write its own (Lead.astro). A path is the league-relative one of siteMenu.ts, with
 * `/year/2026/` read as `/year/`; `/*` at its end stands for every page below it. A board that is a view of one page (basketball's
 * /leaderboards) is named by its `board` and `group`. Write for someone who has never seen the page: no seasons or counts that change.
 */
import { isBasketball, type League } from './league';
import { isFeatureEnabled, isPlusClosed } from './features';
import { boardAsked } from './leaderboards';
import { pageKey } from './siteMenu';

const NAMES: Record<League, string> = { cfb: 'college football', nfl: 'NFL', nba: 'NBA', wnba: 'WNBA', mbb: "men's college basketball", wbb: "women's college basketball" };

type Leads = Readonly<Record<string, string>>;

const FOOTBALL: Leads = {
    '/tv': "This week's {league} games by day, network and kickoff time.",
    '/watch': 'Follow up to six games on one page: the score, the win chance and the last big play.',
    '/best-games': 'The most exciting {league} games, by how far the win chance swung from play to play.',
    '/teams': 'Find a {league} team and open its page: results, stats, players and charts.',
    '/teams/compare': 'Put {league} teams from any season side by side, from points added per play (EPA) to national rank.',
    '/series': 'The record between any two {league} teams, and every meeting we have a result for.',
    '/game/matchup': 'Pick two {league} teams from any season and see where each one has the edge.',
    '/rankings': 'Every {league} team from best to worst, with how far each one moved from the week before.',
    '/standings': "Where every {league} team stands in its conference, with its record and results.",
    '/predictions': 'How our pregame picks have done: the winners we called, and how close the scores were.',
    '/history/champions': 'Every national title game, with its winner.',
    '/search/seasons': 'Find every player season that meets the numbers you set.',
    '/search/team-seasons': 'Find every team season that meets the numbers you set.',
    '/games/find': 'Find every game that meets the numbers you set.',
    '/charts/trends': 'How {league} teams have played from season to season: scoring, passing, running and more.',
    '/charts/builder': 'Plot any two team stats against each other and see where every {league} team lands.',
    '/charts/team-epa': "One team's season as a chart: points added per play (EPA), week by week.",
    '/charts/league': "One small chart per team, all on one scale: each team's points added per play (EPA) by week.",
    '/leaders/special-teams': "The {league}'s best kickers, punters and returners, by the stat you pick.",
    '/leaders/teams': 'The best {league} teams of every season we have, by the stat you pick.',
    '/players/compare': 'Put players side by side: points added per play (EPA), success rate and where each one ranks.',
    '/roles': "The players whose share of their team's carries or targets changed most over its last three games.",
    '/records': 'The most points, biggest margins, highest-scoring games and biggest crowds.',
    '/kneel': "Enter the clock, the down and the defense's timeouts to see whether the offense can kneel out the game.",
    '/glossary': 'What every number on the {league} pages means, in plain words.',
    '/guides': 'Short guides to reading the numbers on this site.',
    '/metrics': 'One page for each number we make: what it measures, how it is made and how well it works.',
    '/changelog': 'What is new on Game on Paper, newest first.',
    '/data-sources': 'Where the {league} numbers on this site come from.',
    '/coaches/pace': "Every head coach's seasons in one list, ranked by how fast the offense played.",
    '/year/coaches/pace': 'How fast each head coach has the offense play.',
    '/year/coaches/fourth-downs': 'Which head coaches go for it on fourth down when the numbers say they should.',
    '/year/teams/differential': "Every team's offense set against what its defense allows: points added per play (EPA), success rate and more.",
    '/year/teams/offensive': 'How well every team moves the ball: points added per play (EPA), success rate and more.',
    '/year/teams/defensive': 'How well every team stops the other side. Fewer points added per play (EPA) is better.',
    '/year/players/passing': 'Every regular passer, ranked by how many points each one added.',
    '/year/players/rushing': 'Every regular runner, ranked by how many points each one added.',
    '/year/players/receiving': 'Every regular receiver, ranked by how many points each one added.',
    '/year/players/usage': "How much of the team's offense runs through each player: touches, targets and first downs.",
    '/year/ngs/*': "The NFL's own player tracking (Next Gen Stats): throws, runs and catches measured by the chips players wear.",
    '/year/form': 'Who is hot and who is cold: the last few games set against the season so far.',
    '/form': 'Who is hot and who is cold: the last few games set against the season so far.',
    '/all-time/players/*': 'The best {league} players across every season we have, by the stat you pick.',
};

const CFB: Leads = {
    '/play': 'Four college football games a day: guess the team, the player and the playoff field.',
    '/leaders/special-teams': "College football's best kickers, punters and returners, by the stat you pick.",
    '/field-matchup': "Two teams' usual starters across from each other, with where each position group ranks.",
    '/conferences': 'Every FBS conference from strongest to weakest, by how good its teams are on average.',
    '/conferences/history': 'Which teams were in each conference, and when they joined or left.',
    '/head-coaches/records': 'Head coaches by wins and win rate, with their records against ranked teams and in bowls.',
    '/head-coaches/compare': 'Put two head coaches side by side by their records.',
    '/rankings': "The AP Top 25, the Coaches Poll and the playoff committee's rankings, and how far each team moved this week.",
    '/playoff': 'Who makes the College Football Playoff, and how far each team is likely to go.',
    '/playoff/pick': 'Fill in a College Football Playoff bracket, see the chance that every pick comes true, and share it.',
    '/playoff/history': 'Every College Football Playoff bracket, with records by seed, school and conference, and every upset.',
    '/portal': 'How many players each FBS team has lost and gained in the transfer portal.',
    '/continuity': "How much of each team came back from last season.",
    '/stay-or-go': 'What an NFL rookie contract pays at every pick, beside the college pay that would make up for waiting a year.',
    '/realignment': 'Move teams between conferences and see how far they travel, how good each league gets and which rivalries last.',
    '/travel': 'How far every team travels, how many time zones it crosses and how much rest it gets.',
};

const NFL: Leads = {
    '/rankings': 'NFL teams ranked each week by points added per play (EPA), adjusted for the opponents they faced.',
    '/playoff-picture': 'Where the NFL playoff race stands: who is in, and who is still chasing a place.',
    '/history/champions': 'The Super Bowl of every NFL season, with its winner.',
};

const BASKETBALL: Leads = {
    '/leaderboards?board=teams&group=ratings': 'How good every team is: points scored and allowed per 100 possessions.',
    '/leaderboards?board=teams&group=factors': 'The four things that decide most games: shooting, turnovers, rebounds and free throws.',
    '/leaderboards?board=teams&group=strength': 'How good every team is once the schedule it played is taken into account.',
    '/leaderboards?board=teams&group=flow': 'How games go for every team: the usual margin, time in the lead, scoring runs and droughts.',
    '/leaderboards?board=lineups': 'The groups of players that have done best on the floor together.',
    '/leaderboards?board=impact': "How much each player lifts the team's scoring margin per 100 possessions.",
    '/leaderboards?board=value': "How many wins each player has been worth over a replacement-level player.",
    '/leaderboards?board=poe': 'Who makes more shots than an average shooter would from the same spots.',
    '/daily': "Last night's biggest movers and why, and today's games.",
    '/best-games': 'The most exciting {league} games, by how far the win chance swung.',
    '/projections': "Every player's likely minutes, points, rebounds and assists in the next game.",
    '/teams': 'Find a {league} team and open its page: results, stats, lineups and charts.',
    '/teams/tonight': 'Every team rated by the players it has tonight, and what each injury costs.',
    '/teams/compare': 'Put {league} teams side by side, stat by stat.',
    '/teams/wall': 'Every minute of a whole season in one picture: green when the team led, purple when it trailed.',
    '/teams/rotation': 'Which players are on the floor in each minute of the game, for any team.',
    '/players/minutes': "Every player's likely minutes and chance of playing in the next game.",
    '/teams/networks': 'Who passes to whom for a basket, and who blocks whom, for any team.',
    '/teams/garbage-time': "Every team's ratings with the end of decided games left out.",
    '/teams/range': "How bad and how good every team's games get: its worst, its usual and its best.",
    '/teams/history': "Any team's ratings, season by season.",
    '/teams/betting': 'How every team has done against the closing point spread and total.',
    '/teams/timeouts': 'How coaches use their timeouts: how many, how early, and after how big a run.',
    '/teams/trade': "Move players between two teams and see what it does to each one's rating and win pace.",
    '/teams/preseason': 'Every team before the season: how good it should be, and the players it kept, added and lost.',
    '/lineups/find': 'How a team has done with the players you pick on the floor, or off it.',
    '/lineups/build': 'Put any five players on the floor together and see how good they should be.',
    '/coaches': 'Every {league} head coach, ranked by win rate, team ratings and pace.',
    '/coaches/staff': "Every team's head coach and assistants.",
    '/conferences': 'Every conference by how good its teams are, from its best to its worst.',
    '/players': 'Find a {league} player and open the player page: stats, shots and ratings.',
    '/players/compare': 'Put {league} players side by side, stat by stat.',
    '/players/table': 'Build your own player table: pick the stats, the seasons and the players, then share the link.',
    '/players/rating': 'One number for every Division I player, from the box score, last season and results on the floor.',
    '/players/ranks': 'Where each regular player ranks in the league, stat by stat.',
    '/players/ratings': "Every player's daily rating as it stood on a past date, and where it is now.",
    '/players/skills': 'Ten skills for every regular player, scored from tracking and hustle numbers.',
    '/players/shot-defense': 'What shooters make against each defender, set against what they usually make.',
    '/players/multi-year': 'How much each player has helped over several seasons at once, with the margin of error.',
    '/players/stretches': "The best five straight seasons of each player's career.",
    '/leaders': 'Who is shooting best over the last few games.',
    '/all-time/players/*': 'The {league} career leaders, by the stat you pick.',
    '/shots': "Where every team shoots from, and how it does from each spot against the rest of the league.",
    '/standings': 'Where every team stands, with its record and results.',
    '/cup': 'The NBA Cup: group tables, the wild-card race, the bracket and every team\'s chances.',
    '/series': "Every playoff series: each game, both teams' totals and how each player did.",
    '/series/scorers': 'The top playoff scorers, set against what the defenses they faced usually allow.',
    '/bracketology': 'Who should make the NCAA tournament, who is on the bubble and who will win each conference.',
    '/bracketology/pick': 'Fill in the projected NCAA tournament bracket and see the chance that every pick comes true.',
    '/tournaments': "Every tournament of the season: conference tournaments, the NCAA tournament and the rest.",
    '/tournaments/early': 'Every early-season tournament, with its teams, dates and results.',
    '/tournaments/ncaa': 'NCAA tournament brackets with every seed and score, back through the years.',
    '/draft': 'Every draft pick with what the player did in college, and a board you can put in your own order.',
    '/pros': 'The NBA players each college has sent.',
    '/predictions': 'How our pregame picks have done: the winners we called, and how close the scores were.',
    '/games/find': 'Find every game that meets the numbers you set.',
    '/search/seasons': 'Find every player season that meets the numbers you set.',
    '/scatter': 'Plot any two stats against each other and see where everyone lands.',
    '/play': 'Four games a day: name the mystery player, call the averages, fill the grid and pick a perfect five.',
    '/methods': 'What each of our ratings measures, how it is made, how it tested and where it fails.',
    '/glossary': 'What every number on the {league} pages means, in plain words.',
    '/changelog': 'What is new on Game on Paper, newest first.',
    '/data-sources': 'Where the {league} numbers on this site come from.',
};

export const PAGE_LEADS: Record<League, Leads> = {
    cfb: { ...FOOTBALL, ...CFB }, nfl: { ...FOOTBALL, ...NFL }, nba: BASKETBALL, wnba: BASKETBALL, mbb: BASKETBALL, wbb: BASKETBALL,
};

/** The opening sentence for a league-relative path, or null. `viewer` settles which board /leaderboards opens on. */
export function pageLead(league: League, path: string, query: URLSearchParams, viewer: App.Locals): string | null {
    const leads = PAGE_LEADS[league];
    const at = pageKey(path);
    let key = at;
    if (at === '/leaderboards' && isBasketball(league)) {
        const { board, group } = boardAsked(query, league, isFeatureEnabled('bball-war-boards', viewer), isPlusClosed(viewer));
        key = `${at}?board=${board}${board === 'teams' ? `&group=${group}` : ''}`;
    }
    const lead = leads[key] ?? leads[at.replace(/\/[^/]+$/, '/*')];
    return lead ? lead.replaceAll('{league}', NAMES[league]) : null;
}

/**
 * Put the sentence in a page's own HTML: under its first heading, or first when the page draws none. A page that has one of its own
 * (`data-lead`) is left alone. In a wrapping row beside a heading's buttons the sentence takes a line of its own below them.
 */
export function withLead(html: string, lead: string): string {
    if (/\sdata-lead\b/.test(html)) return html;
    const p = (cls: string) => `<p class="${cls}" data-lead>${lead.replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</p>`;
    const h1 = /<h1\b[^>]*>/.exec(html);
    const end = h1 && !/\bvisually-hidden\b/.test(h1[0]) ? html.indexOf('</h1>', h1.index) : -1;
    if (end < 0) return `<div class="container">${p('m-0 mb-2')}</div>${html}`;
    return `${html.slice(0, end + 5)}${p('w-100 order-last m-0 mb-1')}${html.slice(end + 5)}`;
}
