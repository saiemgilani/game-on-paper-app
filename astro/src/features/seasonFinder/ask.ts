/**
 * The season finders' question box ('season-finder-ask', ACC-2026-0457): a typed question becomes the finder's own filter, by
 * fixed rules (no model). "NFL quarterbacks with 4,000 yards and under 10 interceptions since 2015" is the NFL Season Finder at
 * Pass Yds at least 4,000, INT at most 9, 2015 on, quarterbacks. The pattern is the Ask box of sportsdataverse-web
 * (lib/platform/ask/parse.ts) on this page's stats:
 *
 * - The answer is a link the page already has. The filter is read back through parseSeasonFinder, so a question can never reach
 *   anything a shared link could not.
 * - Every rule marks the words it used. What no rule used comes back in `ignored` for the page to show, never dropped silently.
 * - A word that would change the meaning is left unused, and so shown, rather than half read: "yards per attempt" is not Pass Yds,
 *   "last 5 games" is not 5 games played, "against Alabama" is not Alabama.
 */
import {
    FINDER_CONDITIONS, finderConferences, finderStats, parseSeasonFinder,
    type FinderCondition, type FinderKind, type FinderLeague, type FinderOptions, type FinderPosition, type SeasonFinderFilter,
} from './filters';

export const ASK_PARAM = 'ask';
/** The longest question read; the input stops there too. */
export const ASK_MAX = 300;

export interface AskSetup { options: FinderOptions; teams: readonly { id: number; name: string }[]; current: number }
export interface SeasonAsk {
    kind: FinderKind;
    league: FinderLeague;
    filter: SeasonFinderFilter;
    /** false: there is nothing to search for, or what the question asks about is among the unused words */
    understood: boolean;
    /** the question's words no rule used, in its own spelling */
    ignored: string[];
    /** true: it asks for something no list here answers (a stat the finder has not, two teams, "or"), whatever else was read */
    refused: boolean;
    /** true: and no part of it is a season list either ("in a game", two teams, "or"), where a stat the finder lacks may sit beside one it has */
    never: boolean;
}

interface Tok { raw: string; w: string; start: number; end: number; num: number | null; pct: boolean; plus: boolean; comma: boolean; used: boolean }
type Table<T> = readonly (readonly [readonly string[], T])[];
type Role = 'pass' | 'rush' | 'rec';
type Side = 'off' | 'def';

// `49ers`, `3rd` and `2010s` are words; `4,000`, `4.5k`, `.2`, `-0.05`, `45%` and `30+` are numbers
const TOKEN_RE = /\d+(?!k\b)[a-z]+|(?<![\w.%)])[-−](?=[.\d])(?:\d+(?:\.\d+)?|\.\d+)(?:%|\+)?|(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?k?%?\+?|\.\d+%?\+?|\p{L}[\p{L}\p{M}\p{N}&'’]*|>=|<=|[≥≤<>/%+,;=–-]/giu;
const NUMBER_RE = /^([-−]?)([\d,]*\.?\d+)(k?)(%?)(\+?)$/i;
/** One spelling per word, so the tables below hold each phrase once. */
const SAME: Record<string, string> = {
    yard: 'yards', yds: 'yards', yd: 'yards', yardage: 'yards', td: 'touchdowns', tds: 'touchdowns', touchdown: 'touchdowns', scores: 'touchdowns',
    pass: 'passing', rush: 'rushing', rec: 'receiving', int: 'interceptions', ints: 'interceptions', interception: 'interceptions', picks: 'interceptions',
    catches: 'receptions', grabs: 'receptions', rushes: 'carries', pts: 'points', '3rd': 'third', pct: 'percent', percentage: 'percent', point: 'points', st: 'state', forcing: 'forced', force: 'forced', present: 'now', today: 'now',
    adj: 'adjusted', teams: 'team', offenses: 'offense', offensive: 'offense', off: 'offense', offence: 'offense', offences: 'offense', defences: 'defense', defenses: 'defense', defensive: 'defense', def: 'defense', defence: 'defense',
    allowed: 'allowed', allowing: 'allowed', allow: 'allowed', allows: 'allowed', surrendered: 'allowed', conceded: 'allowed', giveaway: 'giveaways', takeaway: 'takeaways', turnover: 'turnovers', '/': 'per', zero: '0',
    years: 'seasons', year: 'season', least: 'least', '≥': '>=', '≤': '<=', '–': '-',
};
/** Words long enough that one slip still leaves only one of them: "quaterback", "recieving", "interseptions". */
const SPELLED = ['quarterback', 'quarterbacks', 'receiver', 'receivers', 'receiving', 'receptions', 'interception', 'interceptions', 'touchdown', 'touchdowns', 'completions', 'attempts', 'scrimmage', 'offenses', 'defenses',
    'takeaways', 'giveaways', 'turnovers', 'explosive', 'rushing', 'passing'];
/** Words of their own that are one letter from those. */
const OWN_WORD = new Set(['received', 'receives', 'attempt', 'turnover', 'takeaway', 'giveaway', 'offense', 'defense', 'reception', 'completion', 'parsing', 'pushing', 'crushing', 'brushing', 'cushing', 'defensed']);
/** One letter wrong, missing, extra, or two swapped. */
function slip(a: string, b: string): boolean {
    if (Math.abs(a.length - b.length) > 1) return false;
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    if (a.length !== b.length) return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
    return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}
const plain = (raw: string) => {
    const typed = raw.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/['’]s?$/, '').replace(/['’]/g, '');
    const w = typed.length > 6 && !OWN_WORD.has(typed) && !SPELLED.includes(typed) ? SPELLED.find((s) => slip(typed, s)) ?? typed : typed;
    return Object.hasOwn(SAME, w) ? SAME[w] : w;
};
const WRITTEN: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twenty: 20 };
/** More of them, only for checking a model's numbers (numbersIn): the rules don't read these. */
const WRITTEN_TOO: Record<string, number> = { one: 1, once: 1, twice: 2, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
function tokenize(q: string): Tok[] {
    const toks = [...q.matchAll(TOKEN_RE)].map((m) => {
        const raw = m[0], n = NUMBER_RE.exec(raw), w = plain(raw);
        const num = Object.hasOwn(WRITTEN, w) ? WRITTEN[w] : n ? Number(`${n[1] ? '-' : ''}${n[2].replace(/,/g, '')}`) * (n[3] ? 1000 : 1) : w === '0' ? 0 : null;
        return { raw, w, start: m.index, end: m.index + raw.length, num, pct: n?.[4] === '%', plus: n?.[5] === '+', comma: raw.includes(','), used: false };
    });
    // "gave up" is what "allowed" says
    toks.forEach((t, i) => { if (['gave', 'give', 'gives', 'giving'].includes(t.w) && toks[i + 1]?.w === 'up') { t.w = 'allowed'; toks[i + 1].used = true; } });
    // "w/ 13 wins", "w/o a turnover"
    toks.forEach((t, i) => {
        if (t.w !== 'w' || toks[i + 1]?.raw !== '/') return;
        const without = toks[i + 2]?.w === 'o';
        t.w = without ? 'without' : 'with';
        for (const x of toks.slice(i + 1, i + (without ? 3 : 2))) x.used = true;
    });
    // "single digit interceptions" is 9 at most, "double-digit touchdowns" 10 at least
    toks.forEach((t, i) => {
        const at = toks[i - 1]?.w === '-' ? i - 2 : i - 1, w = toks[at]?.w;
        if (!/^digits?$/.test(t.w) || (w !== 'single' && w !== 'double')) return;
        Object.assign(t, w === 'single' ? { num: 9 } : { num: 10 });
        toks[at].w = w === 'single' ? 'max' : 'min';
        if (at === i - 2) toks[i - 1].w = '';
    });
    for (let i = toks.length - 1; i >= 0; i--) if (toks[i].w === '') toks.splice(i, 1);
    // "held teams under 40%", "holding opponents to 4 yards per play": what a defense allowed
    toks.forEach((t, i) => {
        const next = toks[i + 1]?.w ?? '', whom = ['team', 'opponents', 'opponent', 'offense', 'them'].includes(next);
        // "offenses held under 4 yards per play" is the offense's own
        if (!['held', 'hold', 'holds', 'holding'].includes(t.w) || !(whom || (['to', 'under'].includes(next) && toks[i - 1]?.w === 'defense'))) return;
        t.w = 'allowed';
        if (whom && next !== 'team') toks[i + 1].used = true;
    });
    // "which Michigan back had the most carries": a running back, where "back to 2010" is not
    toks.forEach((t, i) => { if (t.w === 'back' && !['running', 'defensive'].includes(toks[i - 1]?.w ?? '') && ['who', 'with', 'had', 'has', 'that'].includes(toks[i + 1]?.w ?? '')) t.w = 'backs'; });
    // a defensive back is a player, not a defense
    toks.forEach((t, i) => { if (/^defensive$/i.test(t.raw) && /^(backs?|ends?|line|lineman|linemen|tackles?|players?)$/.test(toks[i + 1]?.w ?? '')) t.w = 'defensive'; });
    return toks;
}
const phrase = (s: string) => tokenize(s).map((t) => t.w);
const table = <T>(o: readonly (readonly [string, T])[]): Table<T> => o.flatMap(([text, v]) => text.split('|').map((s) => [phrase(s), v] as const));

/** Words that carry no filter: used silently, never shown as unused. */
const FILLER = new Set(phrase(
    'a an the and but with who whose that which what is are was were be been had has have having in on of for by to from at as it its did does do '
    + 'only all any every each show me find list give get tell us please many much how when where there players player guys season seasons single stats stat football '
    + 'ever history time during between per than their his one ones got get posted threw thrown ran had put up recorded finished lead led leading league college '
    + 'hit reached went posting throw catch anyone anybody name score up ran rushed caught passed least most gained gain made scored minimum maximum plus while also then converting . , ; + / % = - rate percent',
));
/** What may sit between a number and its stat, and between a stat and its number. */
const BETWEEN = new Set(['of', 'is', 'are', 'was', 'were', 'a', 'an', '-', '=', 'with', 'at', 'total']);
const AVERAGE = new Set(['average', 'averaged', 'averages', 'averaging']);
const BETWEEN_AFTER = new Set([...BETWEEN, 'on', 'average', 'averaging', 'allowed', 'offense', 'defense']);

const PLAYER_ALIASES = table<string>([
    ['passing yards|yards passing|yards through the air', 'pass_yards'],
    ['passing touchdowns|touchdowns passing|touchdown passes', 'pass_td'],
    ['interceptions|interceptions thrown', 'pass_int'],
    ['completions|passing completions', 'pass_cmp'],
    ['passing attempts|passes|attempts passing', 'pass_att'],
    ['passing epa|epa passing', 'pass_epa'],
    ['rushing yards|yards rushing|yards on the ground', 'rush_yards'],
    ['rushing touchdowns|touchdowns rushing', 'rush_td'],
    ['carries|rushing attempts', 'rush_att'],
    ['rushing epa|epa rushing', 'rush_epa'],
    ['receptions', 'rec'],
    ['targets', 'targets'],
    ['receiving yards|yards receiving', 'rec_yards'],
    ['receiving touchdowns|touchdowns receiving|touchdown catches', 'rec_td'],
    ['receiving epa|epa receiving', 'rec_epa'],
    ['scrimmage yards|yards from scrimmage', 'scrimmage_yards'],
    ['scrimmage touchdowns|touchdowns from scrimmage', 'scrimmage_td'],
    ['games|games played', 'games'],
]);
/** A stat named by half ("30 touchdowns"): which one depends on the player asked about. */
const HALVES = table<string>([['yards', 'yards'], ['touchdowns', 'td'], ['attempts', 'att'], ['epa', 'epa']]);
const HALF_OF: Record<Role, Record<string, string>> = {
    pass: { yards: 'pass_yards', td: 'pass_td', att: 'pass_att', epa: 'pass_epa' },
    rush: { yards: 'rush_yards', td: 'rush_td', att: 'rush_att', epa: 'rush_epa' },
    rec: { yards: 'rec_yards', td: 'rec_td', epa: 'rec_epa' },
};
const roleOf = (key: string): Role | null => (/^pass_/.test(key) ? 'pass' : /^rush_/.test(key) ? 'rush' : /^(rec|targets)/.test(key) ? 'rec' : null);

/** Team stats with a side of the ball: `side_key` is the finder's, the side comes from the words around it. */
const SIDED = table<string>([
    ['epa per play|epa', 'epa_play'],
    ['success rate|success percent|success', 'success'],
    ['explosive rate|explosive play rate|explosive percent|explosive plays|explosiveness|explosive', 'explosive'],
    ['passing epa per play|passing epa|epa per passing|epa per passing play|epa per dropback', 'pass_epa'],
    ['rushing epa per play|rushing epa|epa per rushing|epa per carry', 'rush_epa'],
    ['passing success rate|passing success', 'pass_success'],
    ['rushing success rate|rushing success', 'rush_success'],
    ['yards per play|yards a play', 'yards_play'],
    ['yards per game|yards a game|total yards per game', 'yards_game'],
    ['epa per game', 'epa_game'],
    ['epa per drive', 'epa_drive'],
    ['points per drive|points a drive', 'points_drive'],
    ['points per opportunity|points per scoring opportunity', 'points_opp'],
    ['available yards|available yards percent|available yards rate', 'avail_yards'],
    ['third down|third downs|third down rate|third down success|third down success rate|third down percent', 'third_down'],
    ['red zone|red zone rate|red zone success|red zone success rate|red zone percent', 'red_zone'],
    ['line yards|line yards per rushing|line yards per carry', 'line_yards'],
    ['stuff rate|stuffed rate|stuffed|stuff percent', 'stuffed'],
    ['havoc|havoc rate|havoc percent', 'havoc'],
    ['field position|starting field position|start position|starting position', 'start_position'],
    ['turnovers|turnovers per game|turnovers a game', 'turnovers'],
]);
/** Said without a side, these are what a defense does. */
const DEFENSE_STATS = new Set(['stuffed', 'havoc']);
const TEAM_ALIASES = table<string>([
    ['giveaways|giveaways per game|giveaways a game', 'off_turnovers'],
    ['takeaways|takeaways per game|takeaways a game|turnovers forced|turnovers forced per game', 'def_turnovers'],
    ['net adjusted epa|net adjusted epa per play|adjusted epa|adjusted epa per play', 'net_adj_epa'],
    ['epa margin|epa per play margin|net epa|net epa per play', 'epa_margin'],
    ['success rate margin|success margin|net success rate', 'success_margin'],
    ['deserved wins', 'deserved_wins'],
    ['turnover luck', 'turnover_luck'],
    ['games|games played', 'games'],
]);

const POSITION_WORDS = table<{ pos: FinderPosition; role: Role }>([
    ['qb|qbs|qb1|qb1s|quarterback|quarterbacks|signal caller|signal callers', { pos: 'QB', role: 'pass' }],
    ['rb|rbs|rb1|rb1s|running back|running backs|backs|halfback|halfbacks|tailback|tailbacks', { pos: 'RB', role: 'rush' }],
    ['wr|wrs|wr1|wr1s|wide receiver|wide receivers|wide-receiver|wide-receivers|wideout|wideouts', { pos: 'WR', role: 'rec' }],
    ['te|tes|te1|te1s|tight end|tight ends|tight-end|tight-ends', { pos: 'TE', role: 'rec' }],
]);
const ROLE_WORDS = table<Role>([['passer|passers', 'pass'], ['rusher|rushers|ball carrier|ball carriers', 'rush'], ['receiver|receivers|passing catcher|passing catchers', 'rec']]);
/** "ran for 1,000 yards": the verb says which yards, whoever the player is. */
const ROLE_VERBS = table<Role>([['threw|threw for|throw|throw for|throwing for|passed for|passing for', 'pass'], ['ran|ran for|run for|rushed for|rushed|running for|rushing for', 'rush'], ['caught|catch|catching', 'rec']]);
const ROLE_ADJECTIVES = table<Role>([['passing', 'pass'], ['rushing', 'rush'], ['receiving', 'rec']]);

const LEAGUE_WORDS = table<FinderLeague>([['nfl', 'nfl'], ['cfb|ncaaf|ncaa|fbs|college|college football', 'cfb']]);
const TEAM_ALSO: Record<FinderLeague, Table<string>> = {
    cfb: table([
        ['bama', 'Alabama'], ['uga', 'georgia'], ['pitt', 'Pittsburgh'], ['uconn', 'Connecticut'], ['umass', 'Massachusetts'], ['utsa', 'UT San Antonio'], ['fiu', 'Florida Intl'],
        ['fau', 'Florida Atlantic'], ['usf', 'South Florida'], ['north carolina state', 'NC State'], ['app state', 'Appalachian State'], ['miami ohio|miami of ohio', 'Miami (OH)'], ['central florida', 'UCF'], ['southern california|southern cal', 'USC'], ['louisiana state', 'LSU'], ['brigham young', 'BYU'], ['southern methodist', 'SMU'], ['texas christian', 'TCU'],
        ['penn st', 'Penn State'], ['ohio st', 'Ohio State'], ['florida st', 'Florida State'], ['michigan st', 'Michigan State'], ['texas am', 'Texas A&M'], ['mississippi', 'Ole Miss'],
    ]),
    nfl: table([['niners', 'San Francisco 49ers'], ['bucs', 'Tampa Bay Buccaneers'], ['pats', 'New England Patriots'], ['jags', 'Jacksonville Jaguars']]),
};
const CONFERENCE_ALSO: Record<string, string> = {
    b1g: 'big-ten', 'big 10': 'big-ten', 'big xii': 'big-12', 'pac 10': 'pac-12', pac12: 'pac-12', aac: 'american-athletic', american: 'american-athletic', mac: 'mid-american', mwc: 'mountain-west',
    cusa: 'conference-usa', independents: 'fbs-independents', independent: 'fbs-independents', wac: 'western-athletic',
};
/** Before a team, conference or position, these ask for everyone else or for the opponent, which the finder cannot do. */
const NEGATIONS = new Set(['not', 'didnt', 'doesnt', 'dont', 'never', 'hasnt', 'havent', 'wasnt', 'werent']);
const TURNS_AROUND = new Set(['except', 'excluding', 'not', 'non', 'without', 'outside', 'besides', 'against', 'vs', 'versus', 'facing', 'beat', 'beating', 'no', 'but', 'than']);

type Op = 'min' | 'max' | 'over' | 'under' | 'better' | 'worse' | 'exact';
/** `lead`: the number is usually its next stat's ("at least 200 carries"), not the last one's ("EPA over 0.2"). */
const COMPARE = table<{ op: Op; lead: boolean }>([
    ['at least|no less than|no fewer than|not less than|no lower than|not under|not below|minimum|minimum of|min|min of', { op: 'min', lead: true }],
    ['at most|no more than|not more than|no higher than|no greater than|not over|not above|maximum|maximum of|max|up to', { op: 'max', lead: true }],
    ['>=', { op: 'min', lead: false }], ['<=', { op: 'max', lead: false }],
    ['over|more than|greater than|higher than|above|>|exceeding|topping|north of|upwards of', { op: 'over', lead: false }],
    ['under|but not|less than|fewer than|lower than|below|<|south of', { op: 'under', lead: false }],
    ['better than', { op: 'better', lead: false }], ['worse than', { op: 'worse', lead: false }],
    ['exactly', { op: 'exact', lead: true }],
]);
const AFTER_NUMBER = table<Op>([['or more|or higher|or greater|or above|and up|plus', 'min'], ['or less|or fewer|or lower|or below|or under', 'max'], ['or better', 'better'], ['or worse', 'worse']]);

const LEADS = ['leading', 'leader', 'leaders', 'led', 'lead'];
type End = 'best' | 'worst' | 'high' | 'low';
const SUPERLATIVES = table<End>([
    ['top|best|leading|leaders|leader|elite|led|lead|best first|most efficient', 'best'], ['worst|bottom|worst first|least efficient', 'worst'],
    ['most|highest|biggest|largest|greatest', 'high'], ['fewest|lowest|least|smallest', 'low'],
    ['sorted by|ranked by|ordered by|sort by|rank by|order by', 'best'],
]);

/** The phrase of `t` at `i` over words no rule has used; the longest wins. */
function at<T>(toks: Tok[], i: number, t: Table<T>): { end: number; value: T } | null {
    let best: { end: number; value: T } | null = null;
    for (const [words, value] of t) {
        const end = i + words.length;
        if (words.length === 0 || end > toks.length || (best && end <= best.end)) continue;
        if (words.every((w, k) => !toks[i + k].used && toks[i + k].w === w)) best = { end, value };
    }
    return best;
}
const has = (toks: Tok[], ...words: string[]) => toks.some((t) => words.includes(t.w));

/** Players or teams: what the words name, else whose stats they name, else the page's. */
function kindOf(toks: Tok[], page: FinderKind): FinderKind {
    const names = (t: Table<unknown>) => toks.some((_, i) => at(toks, i, t));
    const team = has(toks, 'team', 'offense', 'defense', 'program', 'programs', 'school', 'schools', 'luckiest', 'unluckiest');
    const player = has(toks, 'player', 'players') || names(POSITION_WORDS) || names(ROLE_WORDS);
    if (team !== player) return team ? 'team' : 'player';
    const words = (...ts: Table<string>[]) => { let n = 0; for (let i = 0; i < toks.length;) { const end = Math.max(i, ...ts.map((t) => at(toks, i, t)?.end ?? i)); n += end - i; i = Math.max(end, i + 1); } return n; };
    const p = words(PLAYER_ALIASES, HALVES), t = words(TEAM_ALIASES, SIDED);
    return p === t ? page : p > t ? 'player' : 'team';
}

type Setup = (kind: FinderKind, league: FinderLeague) => AskSetup;
/** Each league's names are fixed for a deploy, so they are split into words once. */
const kept = <T>(make: (league: FinderLeague, teams: AskSetup['teams']) => Table<T>) => {
    const made: Partial<Record<FinderLeague, Table<T>>> = {};
    return (league: FinderLeague, teams: AskSetup['teams'] = []) => (made[league] ??= make(league, teams));
};
const teamTable = kept((league, teams): Table<number> => {
    const id = (name: string) => teams.find((t) => t.name.toLowerCase() === name.toLowerCase())?.id;
    return [
        ...teams.map((t) => [phrase(t.name), t.id] as const),
        // an NFL nickname names its team, and so does a city with one team (New York and Los Angeles have two)
        ...(league === 'nfl' ? teams.flatMap((t) => {
            const words = phrase(t.name), city = words.slice(0, -1);
            return [[words.slice(-1), t.id] as const, ...(teams.filter((o) => phrase(o.name).slice(0, -1).join() === city.join()).length === 1 ? [[city, t.id] as const] : [])];
        }) : []),
        ...TEAM_ALSO[league].flatMap(([words, name]) => { const found = id(name); return found === undefined ? [] : [[words, found] as const]; }),
    ];
});
const conferenceTable = kept((league): Table<string> => {
    const list = finderConferences(league);
    return [...list.map((c) => [phrase(c.name).filter((w) => w !== '-'), c.slug] as const), ...list.map((c) => [phrase(c.name), c.slug] as const),
        ...(league === 'cfb' ? Object.entries(CONFERENCE_ALSO).map(([k, slug]) => [phrase(k), slug] as const) : [])];
});

/** A team or conference by any name the rules know it by, for the AI reader (read.ts). */
export const teamNamed = (name: string, league: FinderLeague, teams: AskSetup['teams']): number | null => named(teamTable(league, teams), name);
export const conferenceNamed = (name: string, league: FinderLeague): string | null => named(conferenceTable(league), name);
const named = <T>(t: Table<T>, name: string): T | null => { const w = phrase(name).join(' '); return (w && t.find(([words]) => words.join(' ') === w)?.[1]) || null; };
/** "receivers", "passers": a player by what they do, which is no position. */
export const namesRole = (question: string): boolean => { const toks = tokenize(question.slice(0, ASK_MAX)); return toks.some((_, i) => at(toks, i, ROLE_WORDS)); };
/** A place with more than one team, said without which: "Carolina" on a college page, "New York" and "Los Angeles" on an NFL one. */
const SHARED: Record<FinderLeague, [RegExp, RegExp][]> = {
    cfb: [[/\bcarolina\b/i, /\b(north|south|east|west|western|coastal|[nse]\.?)\s+carolina|\b(gamecocks|tar ?heels|panthers|nfl|nfc)\b/i]],
    nfl: [[/\bnew york\b/i, /\b(giants|jets)\b/i], [/\b(los angeles|la)\b/i, /\b(rams|chargers|raiders|tech)\b/i]],
};
export const sharedPlace = (question: string, league: FinderLeague): string | null => SHARED[league].flatMap(([place, which]) => (which.test(question) ? [] : place.exec(question)?.[0] ?? []))[0] ?? null;
const SCALE: Record<string, number> = { hundred: 100, thousand: 1000 };
/** Every number in `question`, however it is written: "4,000", "4k", "4000yds", "twelve", "a thousand", "three thousand five hundred", "single digit" (9). */
export function numbersIn(question: string): number[] {
    const out: number[] = [];
    let before: number | null = null, thousands: number | null = null, tens: number | null = null; // the number the last word was, and the "three thousand" just before it
    const toks = tokenize(question.slice(0, ASK_MAX));
    for (const t of toks) {
        if (Object.hasOwn(SCALE, t.w)) {
            if (before !== null) out.pop();
            const n: number = (before ?? 1) * SCALE[t.w];
            out.push(n);
            if (thousands !== null && t.w === 'hundred') out.push(thousands + n);
            thousands = t.w === 'thousand' ? n : null;
            before = tens = null;
            continue;
        }
        const unit = /^(\d[\d,]*(?:\.\d+)?)(?:yds?|yards?|tds?|ints?)$/i.exec(t.raw);
        if (t.w === '-' && tens !== null) continue;
        const word = /^\p{L}/u.test(t.raw);
        before = t.num ?? (Object.hasOwn(WRITTEN_TOO, t.w) ? WRITTEN_TOO[t.w] : unit ? Number(unit[1].replace(/,/g, '')) : null);
        // "thirty-five" is one number, "thirty touchdowns and five interceptions" two
        if (tens !== null && word && before !== null && before < 10) { out.pop(); before += tens; }
        tens = word && before !== null && before >= 20 && before % 10 === 0 ? before : null;
        if (before !== null) out.push(before);
        else thousands = null;
    }
    return out;
}

interface Mention { key: string; from: number; to: number; bound: boolean }

/** `question` as asked on the `page`'s finder; `setup` gives each finder's seasons and teams (route.ts finderSetup). */
export function askSeasonFinder(question: string, page: { kind: FinderKind; league: FinderLeague }, setup: Setup): SeasonAsk {
    const text = question.slice(0, ASK_MAX);
    const toks = tokenize(text);
    const use = (from: number, to: number) => { for (let i = from; i < to; i++) toks[i].used = true; };
    const each = <T>(t: Table<T>, f: (value: T, from: number, to: number) => void) => { for (let i = 0; i < toks.length; i++) { const hit = at(toks, i, t); if (hit) { f(hit.value, i, hit.end); i = hit.end - 1; } } };
    const before = (i: number) => { let j = i - 1; while (j >= 0 && ['the', 'a', 'an', '-', 'in', 'from', 'of', 'for', 'any'].includes(toks[j].w)) j--; return toks[j]?.w ?? ''; };

    // the league: named, or named by a team or conference only the other one has
    const kind = kindOf(toks, page.kind);
    let league: FinderLeague | null = null;
    // "Jerry Rice" is not the school: a capitalized word no rule knows, right before a one-word name
    const known = (i: number) => FILLER.has(toks[i].w) || [POSITION_WORDS, ROLE_WORDS, ROLE_ADJECTIVES, SUPERLATIVES, COMPARE, LEAGUE_WORDS, PLAYER_ALIASES, HALVES, SIDED, TEAM_ALIASES].some((t: Table<unknown>) => at(toks, i, t)) || ['offense', 'defense', 'team'].includes(toks[i].w);
    const surname = (from: number, to: number) => to === from + 1 && from > 0 && /^\p{Lu}\p{Ll}+$/u.test(toks[from - 1].raw) && !toks[from - 1].used && !known(from - 1);
    const nameTables = (lg: FinderLeague): Table<string | number>[] => [teamTable(lg, setup(kind, lg).teams), conferenceTable(lg)];
    // on a college page "Carolina" is as likely North or South Carolina
    const nameEnd = (lg: FinderLeague, i: number) => (lg !== page.league && (toks[i].w === 'carolina' || surname(i, i + 1)) ? i : Math.max(i, ...nameTables(lg).map((t) => at(toks, i, t)?.end ?? i)));
    // the "College" of Boston College is not the league
    const inName = new Set(toks.flatMap((_, i) => { const end = nameEnd('cfb', i); return end > i + 1 ? toks.slice(i, end) : []; }));
    each(LEAGUE_WORDS, (value, from, to) => { if (!inName.has(toks[from]) && (league === null || league === value)) { league = value; use(from, to); } });
    if (league === null) {
        // the longer name wins (Miami Dolphins over Miami, Arizona State over Arizona); a name both have is the page's
        const other: FinderLeague = page.league === 'nfl' ? 'cfb' : 'nfl';
        const longest = (lg: FinderLeague) => Math.max(0, ...toks.map((_, i) => nameEnd(lg, i) - i));
        league = longest(other) > longest(page.league) ? other : page.league;
    }
    if (toks.some((t) => t.w === 'defensive')) return { kind, league, filter: parseSeasonFinder(new URLSearchParams(), setup(kind, league).options), understood: false, ignored: [text.trim()], refused: true, never: true };
    const { options, teams, current } = setup(kind, league);
    const stats = finderStats(kind, league);
    const seasons = options.seasons;
    const q = new URLSearchParams();

    // team, conference, position, and whose stats "yards" are
    each(teamTable(league, teams), (id, from, to) => { if (!q.has('team') && !TURNS_AROUND.has(before(from)) && !surname(from, to) && !(toks[to]?.w === 'high' && toks[to + 1]?.w === 'school')) { q.set('team', String(id)); use(from, to); } });
    each(conferenceTable(league), (slug, from, to) => { if (!q.has('conference') && !TURNS_AROUND.has(before(from)) && !(toks[from].w === 'american' && (['-', 'all'].includes(toks[from - 1]?.w) || toks[to]?.w === 'born'))) { q.set('conference', slug); use(from, to); } });
    let role: Role | null = null, roleNoun = false, ofRole = false;
    if (kind === 'player') {
        each(POSITION_WORDS, (p, from, to) => { if (!q.has('pos') && !TURNS_AROUND.has(before(from))) { q.set('pos', p.pos); role ??= p.role; use(from, to); } });
        each(ROLE_WORDS, (r, from, to) => { if (role === null || role === r) { role = r; roleNoun = true; use(from, to); } });
        // "rushers on the 2019 LSU team"
        if (q.has('team')) for (const t of toks) if (t.w === 'team') t.used = true;
    }

    // the seasons. A bare number in range is a season unless it is being compared ("over 2010 yards")
    let from = 0, to = 0;
    const upTo = (i: number) => toks[i - 1]?.w === 'to' && toks[i - 2]?.w === 'up';
    const isYear = (i: number) => {
        const t = toks[i];
        // "2010 yards", "with 2010 rushing yards"
        if (t && toks[i + 1] && kind === 'player' && (at(toks, i + 1, HALVES) || (['with', 'had'].includes(toks[i - 1]?.w) && at(toks, i + 1, PLAYER_ALIASES)))) return false;
        return !!t && !t.used && t.num !== null && /^(19|20)\d\d$/.test(t.raw) && !(toks[i - 1]?.w !== 'from' && !upTo(i) && COMPARE.some(([w]) => w.length <= i && w.every((x, k) => toks[i - w.length + k].w === x)));
    };
    const clampFrom = (y: number) => Math.max(y, seasons[0]), clampTo = (y: number) => Math.min(y, seasons[seasons.length - 1]);
    const span = (a: number, b: number, i: number, end: number, decade = false) => {
        if (from || a > b || b < seasons[0] || a > seasons[seasons.length - 1]) return false;
        from = clampFrom(a); to = clampTo(b);
        // "since 1995" is every season there is, and the words stay unused so the page says it did not go back that far
        if (a >= seasons[0] || a === -Infinity || decade) use(i, end);
        return true;
    };
    for (let i = 0; i < toks.length; i++) {
        const decade = !toks[i].used && /^((?:19|20)\d0)s$/.exec(toks[i].w);
        if (decade) { span(Number(decade[1]), Number(decade[1]) + 9, i, i + 1, true); continue; }
        if (['last', 'past', 'previous'].includes(toks[i].w) && !toks[i].used) {
            const n = toks[i + 1]?.num;
            if (n && Number.isInteger(n) && n > 0 && toks[i + 2]?.w === 'seasons') span(current - n + 1, current, i, i + 3);
            else if (toks[i + 1]?.w === 'decade') span(current - 9, current, i, i + 2);
            else if (toks[i + 1]?.w === 'season') span(current - 1, current - 1, i, i + 2);
            continue;
        }
        if (['this', 'current'].includes(toks[i].w) && toks[i + 1]?.w === 'season') { span(current, current, i, i + 2); continue; }
        if (!isYear(i) || TURNS_AROUND.has(before(i))) continue;
        const y = toks[i].num!;
        // "since the 2015 season"
        let p = i - 1;
        while (p > 0 && ['the', 'start', 'beginning', 'end', 'of'].includes(toks[p].w)) p--;
        const w = p < 0 || toks[p].used ? '' : toks[p].w;
        const short = toks[i + 2]?.num;
        if (toks[i + 1]?.w === '-' && short != null && (short === (y + 1) % 100 || (short === y + 1 && toks[i + 3]?.w === 'season'))) { span(y, y, i, i + 3); i += 2; } // "the 2019-20 season"
        else if (['to', 'through', 'thru', 'and', '-', 'until'].includes(toks[i + 1]?.w) && isYear(i + 2) && (toks[i + 1].w !== 'and' || w === 'between')) {
            span(y, toks[i + 2].num!, w === 'between' || w === 'from' ? p : i, i + 3);
            i += 2;
        } else if (toks[i + 1]?.w === 'or' && isYear(i + 2) && toks[i + 2].num === y + 1 && !['since', 'after', 'before', 'until', 'through', 'thru'].includes(w)) {
            // "in 2019 or 2020" is both. Two years further apart would add the ones between them, which nobody asked for
            span(y, y + 1, i, i + 3);
            i += 2;
        } else if (['to', 'through', '-', 'until'].includes(toks[i + 1]?.w) && toks[i + 2]?.w === 'now') span(y, current, w === 'from' ? p : i, i + 3);
        else if (w === 'since') span(toks.slice(p, i).some((x) => x.w === 'end') ? y + 1 : y, current, p, i + 1);
        else if (['in', 'with', 'from'].includes(w) && ['starting', 'beginning'].includes(toks[p - 1]?.w)) span(y, current, p - 1, i + 1);
        else if (w === 'to' && toks[p - 1]?.w === 'prior') span(-Infinity, y - 1, p - 1, i + 1);
        else if (w === 'after') span(y + 1, current, p, i + 1);
        else if (w === 'before') span(-Infinity, y - 1, p, i + 1);
        else if (w === 'until' || w === 'through' || w === 'thru') span(-Infinity, y, p, i + 1);
        else if (upTo(i)) span(-Infinity, y, i - 2, i + 1);
        else if (['on', 'onward', 'onwards', 'forward'].includes(toks[i + 1]?.w)) span(y, current, i, i + 2);
        else if (['or', 'and'].includes(toks[i + 1]?.w) && ['later', 'after', 'newer', 'beyond'].includes(toks[i + 2]?.w)) span(y, current, i, i + 3);
        else span(y, y, i, i + 1);
    }

    // the stats named
    const mentions: Mention[] = [];
    const sideAt = (i: number, end: number, base: string): Side => {
        // what an offense allows is havoc and stuffed runs; everything else is the defense's
        const allowed: Side = DEFENSE_STATS.has(base) ? 'off' : 'def';
        const side = (w: string): Side | null => (w === 'offense' ? 'off' : w === 'defense' ? 'def' : w === 'allowed' ? allowed : null);
        const stop = (t: Tok | undefined) => !t || ['and', ',', ';', 'but', 'while'].includes(t.w);
        // "yards per play allowed" and "success rate on defense" say it after the stat, "defense with a ..." before it
        for (let k = end; k < toks.length && !stop(toks[k]) && k < end + 6; k++) { if (toks[k].w === 'allowed' || (side(toks[k].w) && ['on', 'by', 'for'].includes(toks[k - 1].w)) || (k === end && side(toks[k].w))) return side(toks[k].w)!; }
        for (let k = i - 1; k >= 0; k--) { const s = side(toks[k].w); if (s) return s; if (toks[k].w === ';' || toks[k].w === 'but') break; }
        return DEFENSE_STATS.has(base) ? 'def' : 'off';
    };
    // "pass defense": its EPA and success rate are the ones on passes. It has no other stat of its own, so any other goes unused
    const throughAts = kind === 'team' ? toks.flatMap((t, i) => (!t.used && ['passing', 'rushing', 'run'].includes(t.w) && ['offense', 'defense'].includes(toks[i + 1]?.w) ? [i] : [])) : [];
    /** the one a stat at `i` is about: the last before it, else the first after */
    const throughAt = (i: number) => throughAts.filter((t) => t < i).at(-1) ?? throughAts[0] ?? -1;
    const onlyThrough = (base: string, i: number) => {
        const t = throughAt(i);
        // "passing offenses over 0.3 EPA per dropback" says it twice
        if (t >= 0 && base.startsWith(toks[t].w === 'passing' ? 'pass_' : 'rush_')) toks[t].used = true;
        if (t < 0 || (base !== 'epa_play' && base !== 'success')) return base;
        const kindOfPlay = toks[t].w === 'passing' ? 'pass' : 'rush';
        toks[t].used = true;
        return base === 'success' ? `${kindOfPlay}_success` : `${kindOfPlay}_epa`;
    };
    const halves: (Mention & { half: string })[] = [];
    /** a stat was named that the finder does not have: nothing stands in for it */
    let refused = false;
    for (let i = 0; i < toks.length; i++) {
        const exact = at(toks, i, kind === 'player' ? PLAYER_ALIASES : TEAM_ALIASES);
        const part = at(toks, i, kind === 'player' ? HALVES : SIDED);
        const hit = part && (!exact || part.end > exact.end) ? part : exact;
        if (!hit) continue;
        const next = toks[hit.end], end = hit.end;
        // "yards per attempt", "yards after contact", "touchdown rate", "last 5 games": another stat, so its words stay unused
        const other = (next && !next.used && ((next.w === 'per' && kind === 'player') || (kind === 'player' && next.w === 'a' && ['carry', 'catch', 'attempt', 'target', 'game', 'reception', 'play'].includes(toks[end + 1]?.w)) || (next.w === 'per' && toks[end + 1]?.w !== 'game')
            || (next.w === 'after' && ['contact', 'catch', 'the'].includes(toks[end + 1]?.w ?? '') && ['contact', 'catch'].includes(toks[toks[end + 1].w === 'the' ? end + 2 : end + 1]?.w ?? '')) || (kind === 'player' && ['rate', 'percent', 'percentage', '%', 'share', 'rank'].includes(next.w)) || next.w === 'rank'))
            // a team's "rushing yards per game" is not its yards per game
            || (kind === 'team' && ['passing', 'rushing', 'receiving', 'run'].includes(toks[i - 1]?.w) && !toks[i - 1].used)
            || (kind === 'team' && throughAts.length > 0 && hit === part && !['epa_play', 'success'].includes(hit.value) && !/^(pass|rush)_/.test(hit.value))
            // "300-yard games", "40-yard touchdown passes"
            || (kind === 'player' && /yards$/.test(hit.value) && ['games', 'game', 'touchdowns', 'runs', 'plays', 'gains'].includes(next?.w ?? ''))
            || (hit.value === 'games' && ['last', 'past', 'first', 'final'].includes(toks[i - 2]?.w ?? ''));
        if (other) refused = true;
        else {
            if (hit === part && kind === 'player') halves.push({ key: '', half: hit.value, from: i, to: end, bound: false });
            else {
                // "forced the most turnovers"
                const forced = hit === part && hit.value === 'turnovers' ? toks.findIndex((t, k) => k < i && !t.used && t.w === 'forced') : -1;
                if (forced >= 0) toks[forced].used = true;
                const key = forced >= 0 ? 'def_turnovers' : hit === part ? `${sideAt(i, end, hit.value)}_${onlyThrough(hit.value, i)}` : hit.value;
                if (Object.hasOwn(stats, key)) mentions.push({ key, from: i, to: end, bound: false });
            }
        }
        i = other && ['games', 'game'].includes(next?.w ?? '') ? end : end - 1;
    }
    // "caught 100 passes" is receptions, and so is "80 rec"
    if (kind === 'player') {
        let verb: Role | null = null;
        for (let i = 0; i < toks.length; i++) {
            verb = at(toks, i, ROLE_VERBS)?.value ?? verb;
            const mention = mentions.find((m) => m.from === i);
            if (!mention && mentions.some((m) => i > m.from && i < m.to)) continue;
            if (toks[i].w === 'catch' && (toks[i - 1]?.num != null || (toks[i - 1]?.w === '-' && toks[i - 2]?.num != null))) mentions.push({ key: 'rec', from: i, to: i + 1, bound: false });
            // "completed 400 passes", "attempted 700 passes"
            else if (mention?.key === 'pass_att' && toks[i].w === 'passes' && toks.slice(Math.max(0, i - 4), i).some((t) => t.w === 'completed' || t.w === 'attempted')) {
                const said = toks.slice(Math.max(0, i - 4), i).findLast((t) => t.w === 'completed' || t.w === 'attempted')!;
                if (said.w === 'completed') mention.key = 'pass_cmp';
                said.used = true;
            }
            else if (verb === 'rec' && (toks[i].w === 'balls' || toks[i].w === 'passes')) { if (mention) mention.key = 'rec'; else mentions.push({ key: 'rec', from: i, to: i + 1, bound: false }); }
            // "caught 10 touchdown passes", "the most touchdown passes caught", "a tight end with 10 touchdown passes"
            else if (mention?.key === 'pass_td' && toks[mention.to - 1].w === 'passes' && (verb === 'rec' || role === 'rec' || toks[mention.to]?.w === 'caught')) mention.key = 'rec_td';
            else if (/^rec$/i.test(toks[i].raw) && !toks[i].used && !mention && toks[i - 1]?.num != null && !at(toks, i + 1, HALVES)) mentions.push({ key: 'rec', from: i, to: i + 1, bound: false });
        }
    }
    // "4,000 passing and 500 rushing yards": the first number is yards too
    if (kind === 'player') each(ROLE_ADJECTIVES, (r, i, end) => {
        const inside = [...mentions, ...halves].some((m) => i >= m.from && i < m.to);
        if (!inside && toks[i - 1]?.num !== null && toks[i - 1] && ['and', ',', '-', undefined].includes(toks[end]?.w)) {
            // "20 passing and 10 rushing touchdowns": what it counts is said once, at the end
            const last = mentions.filter((m) => m.from > i && roleOf(m.key)).sort((a, b) => a.from - b.from)[0];
            const joined = last && toks.slice(end, last.from).every((t) => t.num !== null || ['and', ',', '-', 'passing', 'rushing', 'receiving'].includes(t.w));
            const half = joined && Object.keys(HALF_OF[r]).find((k) => HALF_OF[roleOf(last.key)!][k] === last.key);
            // "20 rushing and receiving touchdowns": one number for the two together
            const both = joined && last.from <= end + 1 && toks.slice(end, last.from).every((t) => t.num === null);
            if (both) {
                const scrimmage = r !== 'pass' && roleOf(last.key) !== 'pass' && roleOf(last.key) !== r && (half === 'yards' || half === 'td');
                mentions.splice(mentions.indexOf(last), 1);
                if (scrimmage) mentions.push({ key: `scrimmage_${half}`, from: i, to: last.to, bound: false });
                else refused = true;
            } else mentions.push({ key: HALF_OF[r][half === 'td' && toks[i - 1].num! > 100 ? 'yards' : half || 'yards'], from: i, to: end, bound: false }); // nobody has 3,000 touchdowns
        }
        else if (!inside && (role === null || role === r)) { role = r; ofRole = true; use(i, end); }
    });
    // a half-named stat is the last named one's kind, else the player's, else the next named one's
    const named = mentions.flatMap((m) => { const r = roleOf(m.key); return r ? [{ at: m.from, role: r }] : []; }).sort((a, b) => a.at - b.at);
    const verbs: { at: number; role: Role }[] = [];
    if (kind === 'player') each(ROLE_VERBS, (r, i, end) => { verbs.push({ at: i, role: r }); use(i, end); });
    const kinds = new Set(named.map((m) => m.role));
    for (const h of halves) {
        // a runner's or receiver's total is scrimmage, and so is one with no one named; a passer's would add passing, which no stat here does
        const total = toks[h.from - 1]?.w === 'total' || toks[h.from - 1]?.w === 'combined';
        if (total) {
            if (role !== 'pass' && ['yards', 'td'].includes(h.half) && (role || !kinds.size)) mentions.push({ ...h, from: h.from - 1, key: `scrimmage_${h.half}` });
            continue;
        }
        const verb = verbs.filter((v) => v.at < h.from).at(-1);
        const near = named.filter((m) => m.at < h.from).at(-1);
        // "4,000 passing yards, 500 rushing yards and 40 touchdowns": a quarterback's are passing; anyone else's could be either
        const r = verb && verb.at > (near?.at ?? -1) ? verb.role : kinds.size > 1 ? (role === 'pass' ? role : null) : near?.role ?? role ?? named.find((m) => m.at > h.from)?.role;
        const key = r && HALF_OF[r][h.half];
        if (key && Object.hasOwn(stats, key)) mentions.push({ ...h, key });
    }
    // "ran for 1,000 yards and threw for 3,000", "35 touchdowns and ran for 10": the verb and the size of the number say which stat
    for (const v of verbs) {
        let end = v.at + 1;
        if (toks[end]?.w === 'for') end++;
        const n = at(toks, end, COMPARE)?.end ?? end, value = toks[n]?.num;
        if (value == null || toks[n].used || toks[n].pct || !Number.isInteger(value)) continue;
        let k = n + 1;
        while (toks[k] && !toks[k].used && BETWEEN.has(toks[k].w)) k++;
        if ([...mentions, ...halves].some((m) => m.from <= k && m.to > n)) continue;
        // what follows is a word no rule knows ("threw for 3,000 feet"), or a stat the finder does not have
        if (toks[n + 1] && !toks[n + 1].used && !FILLER.has(toks[n + 1].w) && !at(toks, n + 1, AFTER_NUMBER)) continue;
        const touchdowns = value <= 60 && v.role !== 'rec' && [...mentions, ...halves].some((m) => m.from < v.at && (/_td$/.test(m.key) || ('half' in m && m.half === 'td')));
        if (touchdowns || value >= 300) mentions.push({ key: HALF_OF[v.role][touchdowns ? 'td' : 'yards'], from: v.at, to: end, bound: false });
    }
    mentions.sort((a, b) => a.from - b.from);

    // "top 10 ..." is how the list is sorted, not a value
    const conditions: FinderCondition[] = [];
    // "with a top 5 defense" is a rank, which overall EPA has; "with a top 10 success rate" is one the finder has not
    if (kind === 'team') for (let i = 1; i < toks.length - 2; i++) {
        const n = toks[i + 1].num, p = toks[i - 1].w;
        if (toks[i].w !== 'top' || toks[i].used || n === null || !['a', 'an', 'with', 'had', 'has', 'have', 'team', 'and'].includes(p)) continue;
        const at0 = toks[i + 2].w === 'in' ? i + 3 : i + 2;
        const second = toks[at0 + 1]?.w === 'and' && ['offense', 'defense'].includes(toks[at0 + 2]?.w) ? at0 + 2 : -1;
        const sides = [at0, second].filter((k) => k >= 0 && ['offense', 'defense'].includes(toks[k]?.w));
        if (!sides.length || !['offense', 'defense'].includes(toks[at0]?.w)) { if (p !== 'team' && p !== 'and') { refused = true; toks[i].num = null; mentions.length = 0; } continue; }
        for (const k of sides) if (!conditions.some((c) => c.stat === `${toks[k].w === 'offense' ? 'off' : 'def'}_epa_rank`)) conditions.push({ stat: `${toks[k].w === 'offense' ? 'off' : 'def'}_epa_rank`, op: 'max', value: n });
        use(i, i + 2);
    }
    // "4000/40 quarterbacks" is yards and touchdowns, "3000/1000 quarterbacks" passing and rushing yards, "1000/1000 backs" rushing and receiving
    if (role) for (let i = 1; i < toks.length - 1; i++) {
        const [a, b] = [toks[i - 1], toks[i + 1]];
        if (toks[i].raw !== '/' || a.used || b.used || a.num === null || b.num === null || a.num < 1000 || a.pct || b.pct || toks[i + 2]?.raw === '/' || at(toks, i + 2, HALVES) || at(toks, i + 2, PLAYER_ALIASES)) continue;
        const own = HALF_OF[role as Role], also = b.num >= 500 ? (role === 'rush' ? 'rec_yards' : 'rush_yards') : b.num >= 10 && b.num <= 70 ? own.td : null;
        if (!also || conditions.length + 2 > FINDER_CONDITIONS) continue;
        conditions.push({ stat: own.yards, op: 'min', value: a.num }, { stat: also, op: 'min', value: b.num });
        use(i - 1, i + 2);
    }
    // a player's EPA here is a season's total, which says how much, not how efficiently; a team's is per play
    if (kind === 'player') for (const [i, t] of toks.entries()) if (t.w === 'efficient' && ['most', 'least'].includes(toks[i - 1]?.w)) { refused = true; t.w = 'efficiently'; }
    let superlative: { end: End; at: number; word: string } | null = null;
    for (let i = 0; i < toks.length && !superlative; i++) {
        const s = refused && toks[i].w === 'top' ? null : at(toks, i, SUPERLATIVES);
        if (!s || (['least', 'most'].includes(toks[i].w) && toks[i - 1]?.w === 'at')) continue;
        superlative = { end: s.value, at: s.end - 1, word: toks[i].w };
        use(i, s.end);
        const n = toks[s.end];
        if (n && ['top', 'bottom', 'best', 'worst'].includes(toks[i].w) && n.num !== null && Number.isInteger(n.num) && !n.pct && !n.plus && !n.used && n.num <= 100) n.used = true;
        // "10 best offenses", "the 5 best quarterbacks"
        const count = toks[i - 1];
        if (count && count.num !== null && Number.isInteger(count.num) && count.num <= 100 && !count.pct && !count.plus && !COMPARE.some(([w]) => w.at(-1) === toks[i - 2]?.w)) count.used = true;
    }

    // the values
    const spans: [number, number][] = [];
    /** interceptions given as a bare small number, which beside another stat are a ceiling */
    let few: FinderCondition | null = null;
    const add = (m: Mention, op: Op, value: number, pct: boolean): boolean => {
        const s = stats[m.key];
        if (pct && !s.pct) return false;
        // 0.45 is 45% on a rate
        const v = s.pct && !pct && value !== 0 && Math.abs(value) <= 1 ? Number((value * 100).toPrecision(12)) : value;
        const step = s.int && Number.isInteger(v) ? 1 : 0;
        const set: ['min' | 'max', number][] = op === 'exact' ? [['min', v], ['max', v]]
            : op === 'over' ? [['min', v + step]] : op === 'under' ? [['max', v - step]]
            : op === 'better' || op === 'worse' ? [[(op === 'better') === !s.low ? 'min' : 'max', v]] : [[op, v]];
        if (conditions.length + set.length > FINDER_CONDITIONS || set.some(([o]) => conditions.some((c) => c.stat === m.key && c.op === o))) return false;
        for (const [o, x] of set) conditions.push({ stat: m.key, op: o, value: x });
        m.bound = true;
        use(m.from, m.to);
        return true;
    };
    const statAfter = (i: number) => { for (;; i++) { const m = mentions.find((x) => x.from === i && !x.bound); if (m || !toks[i] || toks[i].used || !(BETWEEN.has(toks[i].w) || (kind === 'team' && ['on', 'in', 'the'].includes(toks[i].w)))) return m; } };
    const statBefore = (i: number) => { let j = i - 1; while (j >= 0 && BETWEEN_AFTER.has(toks[j].w) && !toks[j].used) j--; return mentions.find((m) => m.to === j + 1 && !m.bound); };
    /** "rushing touchdowns, 2005 through 2010, at least 25": the last stat with no number yet, over the seasons and nothing else; "interception-prone QBs: 18 or more" */
    const statFurtherBefore = (i: number) => { let j = i - 1; while (j >= 0 && (toks[j].used || [',', '-', 'prone'].includes(toks[j].w)) && !mentions.some((m) => m.to === j + 1)) j--; return mentions.find((m) => m.to === j + 1 && !m.bound); };
    for (let i = 0; i < toks.length; i++) {
        if (toks[i].used) continue;
        const cmp = at(toks, i, COMPARE);
        // "a negative EPA", "a positive EPA margin"
        if (toks[i].w === 'negative' || toks[i].w === 'positive') {
            const m = statAfter(i + 1);
            if (m && /epa|margin|luck/.test(m.key) && !/rank/.test(m.key) && add(m, toks[i].w === 'negative' ? 'under' : 'over', 0, false)) use(i, m.from);
            continue;
        }
        // "no interceptions"
        if (!cmp && (toks[i].w === 'no' || toks[i].w === 'without')) {
            const m = statAfter(i + 1);
            if (m && stats[m.key].int && add(m, 'max', 0, false)) use(i, m.from);
            continue;
        }
        // "between 5 and 10 interceptions", "5 to 10 interceptions"
        const a = toks[i].w === 'between' ? i + 1 : i;
        const lo = toks[a], hi = toks[a + 2];
        if (lo && hi && lo.num !== null && hi.num !== null && !lo.used && !hi.used && lo.num < hi.num && (a > i ? ['and', '-', 'to'] : ['to', '-']).includes(toks[a + 1].w)) {
            const m = statAfter(a + 3) ?? statBefore(i);
            const pct = lo.pct || hi.pct;
            if (m && !conditions.some((c) => c.stat === m.key) && conditions.length + 2 <= FINDER_CONDITIONS && add(m, 'min', lo.num, pct)) { add(m, 'max', hi.num, pct); use(i, Math.max(a + 3, m.from > i ? m.from : 0)); i = a + 2; }
            continue;
        }
        let n = cmp ? cmp.end : i;
        while (cmp && toks[n] && ['a', 'an', 'of'].includes(toks[n].w)) n++;
        const t = toks[n];
        if (!t || t.num === null || t.used) continue;
        let end = n + 1;
        const percent = t.pct || toks[end]?.w === '%' || toks[end]?.w === 'percent';
        if (percent && !t.pct) end++;
        const post = cmp ? null : at(toks, end, AFTER_NUMBER);
        if (post) end = post.end;
        const lead = cmp ? cmp.value.lead : true;
        const next = statAfter(end), last = statBefore(i);
        // "yards at least 4500 interceptions at most 10": the next stat has a number of its own
        const own = next && last && at(toks, next.to, COMPARE);
        // "most receiving yards under 10 touchdowns": the first is the order
        const ordered = !!next && !!last && superlative?.at === last.from - 1;
        let m = ((lead && !own) || ordered ? next ?? last : last ?? next) ?? (cmp || post || t.plus ? statFurtherBefore(i) : undefined);
        // "tight ends who went over 1,000": only yards come in thousands
        const yards = kind === 'player' && role ? HALF_OF[role as Role].yards : null;
        if (!m && yards && (cmp || post || t.plus) && t.num >= 1000 && (!toks[end] || toks[end].used || FILLER.has(toks[end].w)) && !mentions.some((x) => x.key === yards)) {
            m = { key: yards, from: n, to: n + 1, bound: false };
            mentions.push(m);
        }
        // "average 6 yards per play and allow less than 5": the same stat, on defense
        if (!m && kind === 'team' && cmp && toks[i - 1]?.w === 'allowed') {
            const twin = mentions.findLast((x) => x.bound && x.to < i && x.key.startsWith('off_') && !DEFENSE_STATS.has(x.key.slice(4)));
            if (twin && Object.hasOwn(stats, `def_${twin.key.slice(4)}`)) mentions.push(m = { key: `def_${twin.key.slice(4)}`, from: n, to: n + 1, bound: false });
        }
        if (!m) continue;
        const tail = cmp || post ? null : at(toks, m.to, AFTER_NUMBER);
        const s = stats[m.key];
        // "averaged 300 passing yards" is per game, which a season's total is not
        if (kind === 'player' && toks.slice(Math.max(0, i - 2), i).some((x) => AVERAGE.has(x.w))) { m.bound = true; continue; }
        // A number alone is a floor. Not for "only 5 interceptions", "20 touchdowns to 5 interceptions" or "1,000 yards in 8 games",
        // nor a small count of interceptions beside another stat, nor a rate where low is good ("defenses at -0.1 EPA per play")
        const prior = toks[i - 1]?.w;
        // a season's takeaways are not takeaways per game, which is what the finder has
        if (/_turnovers$/.test(m.key) && t.num > 5 && !toks.slice(m.from, m.to).some((x) => x.w === 'game')) { m.bound = true; continue; }
        const ceiling = toks.slice(Math.max(0, i - 3), i).some((x, k, a) => (x.w === 'only' || x.w === 'just') && a.slice(k + 1).every((y) => FILLER.has(y.w) || y.used))
            || (m.key === 'games' && prior === 'in') || (s.low && s.int && prior === 'to');
        // nearly every team gives it away less than three times a game, so nobody asks for that as a ceiling
        const floor = m.key === 'off_turnovers' && t.num > 2;
        let op: Op = cmp?.value.op ?? post?.value ?? tail?.value ?? (t.plus ? 'min' : ceiling || (t.num === 0 && s.int) || (s.low && !s.int && !floor) ? 'max' : 'min');
        const bare = !cmp && !post && !tail && !t.plus;
        // "didn't throw more than 5 interceptions"
        let not = i - 1;
        while (not >= 0 && i - not <= 6 && !NEGATIONS.has(toks[not].w) && ['a', 'an', 'the', 'throw', 'have', 'had', 'has', 'allowed', 'commit', 'rushing', 'run', 'catch', 'give', 'up', 'even'].includes(toks[not].w)) not--;
        const negated = not >= 0 && NEGATIONS.has(toks[not].w) && !toks[not].used;
        if (negated) op = ({ over: 'max', under: 'min', min: 'under', max: 'over' } as Partial<Record<Op, Op>>)[op] ?? op;
        if (add(m, op, t.num, percent)) {
            use(i, Math.max(end, m.from > i ? m.from : 0));
            if (negated) toks[not].used = true;
            spans.push([Math.min(i, m.from), Math.max(end, m.to)]);
            if (bare && !negated && op === 'min' && s.low && s.int && t.num <= 12) few = conditions.at(-1)!;
            if (toks[m.to]?.w === 'total') toks[m.to].used = true;
            if (kind === 'team' && AVERAGE.has(prior ?? '')) toks[i - 1].used = true;
            // "offenses scoring 3 points per drive"
            if (['scoring', 'gaining'].includes(prior ?? '')) toks[i - 1].used = true;
            if (tail) use(m.to, tail.end);
            // "12% of rushes"
            if (percent && toks[end]?.w === 'of' && ['carries', 'plays', 'passes', 'drives', 'runs'].includes(toks[end + 1]?.w)) use(end, end + 2);
            i = end - 1;
        }
    }
    if (few && conditions.length > 1 && superlative?.end !== 'worst' && !conditions.some((c) => c !== few && c.stat === few!.stat)) (few as FinderCondition).op = 'max';
    conditions.forEach((c, i) => { q.set(`stat${i + 1}`, c.stat); q.set(`op${i + 1}`, c.op); q.set(`val${i + 1}`, String(c.value)); });

    /** what is asked for is not one list the finder can make, however much of it was read */
    let unanswerable = false;
    /** it turns on a word or a number no rule knows: nothing to show, but a better reader may know it */
    let lost = false;
    // "more interceptions than touchdowns": one stat against another
    if (mentions.some((m) => !m.bound && ['more', 'fewer', 'less'].includes(toks[m.from - 1]?.w) && toks[m.to]?.w === 'than')) unanswerable = true;
    // "Texas and Oklahoma", "Florida State vs Miami": the finder takes one team
    if (q.has('team')) each(teamTable(league, teams), (id, from, to) => { if (String(id) !== q.get('team') && !surname(from, to)) unanswerable = true; });

    // the order: the superlative's stat, else the first stat named without a value
    const lucky = kind === 'team' ? toks.find((t) => t.w === 'luckiest' || t.w === 'unluckiest') : undefined;
    const order = (key: string, end: End) => { q.set('sort', key); q.set('dir', (end === 'high' || (end === 'best') === !stats[key].low) && end !== 'low' ? 'desc' : 'asc'); };
    if (lucky) { lucky.used = true; order('turnover_luck', lucky.w === 'luckiest' ? 'high' : 'low'); }
    else {
        const best = superlative as { end: End; at: number; word: string } | null;
        const free = mentions.filter((m) => !m.bound);
        // "highest paid quarterbacks" is about a word the finder does not know, not about the best of them
        const next = best && toks.find((t, i) => i > best.at && !t.used);
        // "the worst defenses with 10 deserved wins", "the best quarterbacks with 300 attempts": whose best it is comes right after
        const headed = (i: number) => ['offense', 'defense', 'team'].includes(toks[i + 1]?.w) || !!toks[i + 1] && [POSITION_WORDS, ROLE_WORDS].some((t: Table<unknown>) => t.some(([w]) => w.every((x, k) => toks[i + 1 + k]?.w === x)));
        const unknown = refused || !!next && !throughAts.some((t) => next === toks[t]) && !FILLER.has(next.w) && next === toks[best.at + 1] && !['offense', 'defense', 'team', 'program', 'programs', 'school', 'schools'].includes(next.w);
        // "pace of play leaders" is about a word the finder does not know
        const lead = best && LEADS.includes(best.word) ? toks[best.at - 1] : undefined;
        if (lead && !lead.used && !FILLER.has(lead.w) && !free.length && !['offense', 'defense', 'team', 'program', 'programs', 'school', 'schools'].includes(lead.w)) lost = true;
        const m = best ? free.find((x) => x.from > best.at) ?? free[0] : free[0];
        // "offenses without a turnover problem" is not a list of the most turnovers
        if (m && toks.slice(Math.max(0, m.from - 2), m.from).some((t, i, near) => !t.used && ['without', 'no', 'not'].includes(t.w) && near.slice(i + 1).every((x) => BETWEEN.has(x.w)))) unanswerable = true;
        // "interception leaders" have the most of them
        const leads = !!best && LEADS.includes(best.word);
        if (m) { order(m.key, leads && stats[m.key].int ? 'high' : best?.end ?? 'best'); use(m.from, m.to); if (toks[m.to]?.w === 'total') toks[m.to].used = true; }
        else if (best && !unknown && (!conditions.length || ((best.end === 'best' || best.end === 'worst') && headed(best.at))) && (best.end === 'best' || best.end === 'worst' || role)) {
            const side = has(toks, 'offense') === has(toks, 'defense') ? null : has(toks, 'offense') ? 'off' : 'def';
            const yards = ((roleNoun || ofRole) && best.word === 'top') || best.end === 'high' || best.end === 'low' || leads;
            const key = kind === 'team' ? (has(toks, 'offense') && has(toks, 'defense') ? null : side ? `${side}_${onlyThrough('epa_play', best.at)}` : 'net_adj_epa') : role ? HALF_OF[role as Role][yards ? 'yards' : 'epa'] : null;
            if (key) order(key, best.end); else toks[best.at].used = false;
        } else if (best && conditions.length === 1 && best.end !== 'best') order(conditions[0].stat, best.end);
        else if (best && !conditions.length) toks[best.at].used = false;
        // "Dolphins passing offense", "Georgia defense since 2017"
        else if (!best && !refused && !conditions.length && kind === 'team' && has(toks, 'offense') !== has(toks, 'defense')) order(`${has(toks, 'defense') ? 'def' : 'off'}_${onlyThrough('epa_play', 0)}`, 'best');
        else if (!best && !refused && !conditions.length && ofRole && role) order(HALF_OF[role as Role].yards, 'best');
    }

    if (from) { q.set('from', String(from)); q.set('to', String(to)); }
    if (kind === 'team') for (const t of toks) if (['team', 'offense', 'defense', 'allowed', 'program', 'programs', 'school', 'schools'].includes(t.w)) t.used = true;

    const ignored: string[] = [];
    let run: Tok[] = [];
    const flush = () => {
        while (run.length && FILLER.has(run[run.length - 1].w)) run.pop();
        if (run.length) ignored.push(text.slice(run[0].start, run[run.length - 1].end));
        run = [];
    };
    toks.forEach((t, i) => {
        // "the leader each season" asks for one row a season, which the list is not
        const each = (t.w === 'each' || t.w === 'every') && toks[i + 1]?.w === 'season';
        if (t.used || [',', ';'].includes(t.w)) flush();
        else if (run.length || each || !FILLER.has(t.w)) run.push(t);
        if (each) { if (run.length) { run.push(toks[i + 1]); ignored.push(text.slice(run[0].start, toks[i + 1].end)); run = []; } toks[i + 1].used = true; }
    });
    flush();
    // "Jerry Rice receiving yards": the finder has no player's name, and everyone's yards are not the answer
    // in "Most Passing Yards By A Left Handed Quarterback" a capital says nothing
    const words = toks.filter((t) => /^\p{L}/u.test(t.raw)), titled = words.length > 3 && words.filter((t) => /^\p{Lu}/u.test(t.raw)).length >= words.length * 0.8;
    const nameWord = (t: Tok | undefined) => !!t && !t.used && /^\p{Lu}\p{Ll}/u.test(t.raw) && !FILLER.has(t.w);
    const person = kind === 'player' && !conditions.length && toks.some((t, i) => nameWord(t) && nameWord(toks[i + 1]));
    if (person && !titled) unanswerable = true;
    // one game or a whole career is no season's total: "200 rushing yards in a game", "10,000 career rushing yards"
    if (kind === 'player' && toks.some((t, i) => !t.used && (t.w === 'career' || (t.w === 'game' && ['a', 'one', 'single', '1'].includes(toks[i - 1]?.w))))) unanswerable = true;
    // "since Mahomes", "since Justin Jefferson arrived", "under Sean McVay": the finder does not know when that was
    if (!titled && toks.some((t, i) => ['since', 'before', 'after', 'under'].includes(t.w) && !t.used && nameWord(toks[i + 1]))) unanswerable = true;
    // "a bad defense" says no limit, and best first would be the wrong end of the list
    if (!conditions.length && toks.some((t) => !t.used && (t.w === 'bad' || t.w === 'weak'))) unanswerable = true;
    // a number that went nowhere with no other limit read: "30 point per game offenses"
    if (!conditions.length && toks.some((t, i) => !t.used && t.num !== null && !/^(19|20)\d\d$/.test(t.raw) && !!toks[i + 1] && !toks[i + 1].used && !FILLER.has(toks[i + 1].w))) lost = true;
    // "quarterbacks with a PFF grade over 90": a list of every quarterback would not be an answer
    // "4,000 yards or 40 touchdowns": the finder only knows "and"
    const beside = (i: number, step: 1 | -1) => { while (['offense', 'defense', 'with', 'a', 'an', 'the'].includes(toks[i]?.w)) i += step; return spans.some(([a, b]) => i >= a && i < b); };
    const either = toks.some((t, i) => t.w === 'or' && !t.used && beside(i - 1, -1) && beside(i + 1, 1));
    const answered = either || unanswerable || lost || person ? false : conditions.length > 0 || q.has('sort') || (q.size > 0 && ignored.length === 0);
    return { kind, league, filter: parseSeasonFinder(q, options), understood: answered, ignored, refused: refused || either || unanswerable, never: either || unanswerable };
}
