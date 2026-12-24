/**
 * The written answer above a season finder's table ('season-finder-answers', ACC-2026-0457): a sentence or two saying what the top of
 * the table shows, for a question asked in words. The site writes it from the rows by fixed patterns, so every number, name and
 * "most" in it is the table's. No AI writes it: a model can only be held to the numbers, not to what it says about them.
 */
import { cleanTextForTeam } from '../../utils/misc';
import { groupCount } from '../../utils/statDisplay';
import { roundNumber } from '../../utils/numberDisplay';
import { finderStats, type FinderKind, type FinderLeague, type FinderStat, type SeasonFinderFilter } from './filters';
import type { FinderResult, FinderRow } from './data';

/** A stat's value as the page prints it. */
export function statText(s: FinderStat, v: number | null): string {
    if (v === null) return '—';
    if (s.pct) return `${roundNumber(v * 100, s.digits, s.digits)}%`;
    return s.int ? groupCount(roundNumber(v, 0, 0), true) : roundNumber(v, s.digits, s.digits);
}

/** Stats whose title is not what a sentence calls them. The rest are the title in lower case, its side of the ball put into words. */
const SAID: Record<string, string> = {
    pass_epa: 'passing EPA', rush_epa: 'rushing EPA', rec_epa: 'receiving EPA', pass_int: 'interceptions', scrimmage_yards: 'scrimmage yards', scrimmage_td: 'scrimmage touchdowns',
    games: 'games', net_adj_epa: 'net adjusted EPA per play', epa_margin: 'EPA per play margin', success_margin: 'success rate margin', deserved_wins: 'deserved wins',
    turnover_luck: 'points per game of turnover luck', off_start_position: 'yards from the end zone on the average drive', def_start_position: 'yards from the end zone on opponents\' average drive',
    off_stuffed: 'of rushes stuffed', def_stuffed: 'of opponent rushes stuffed', def_havoc: 'havoc rate on defense', off_havoc: 'havoc rate allowed',
    off_avail_yards: 'of available yards gained', def_avail_yards: 'of available yards allowed', off_turnovers: 'giveaways per game', def_turnovers: 'takeaways per game',
};
/** "5,967 passing yards", "a 34.0% success rate allowed", "No. 3 in EPA per play on offense". */
export function saidStat(key: string, s: FinderStat, v: number): string {
    const value = statText(s, v);
    if (key.endsWith('_rank')) return `the No. ${value} ${key === 'epa_margin_rank' ? 'EPA per play margin' : key === 'off_epa_rank' ? 'offense by EPA per play' : 'defense by EPA per play'}`;
    const title = s.title.charAt(0).toLowerCase() + s.title.slice(1);
    const noun = SAID[key] ?? title.replace(/^ePA/, 'EPA').replace(/success rate on (pass plays|rushes), offense$/, 'success rate on $1').replace(/, offense$/, '').replace(/, allowed by the defense$/, ' allowed');
    if (s.int && Math.abs(v) === 1) return `${value} ${noun.replace(/ies$/, 'y').replace(/s$/, '')}`;
    // a count or an amount stands alone; one rate takes an article
    const amount = s.int || /^(of|yards from|points per game of)\b/.test(noun) || /^(passing|rushing|receiving) EPA$|wins$|(giveaways|takeaways) per game$|^(yards|points|line yards) per /.test(noun);
    return `${amount ? '' : /^(8|11|18)(?!\d{2,}[^.])/.test(value) ? 'an ' : 'a '}${value} ${noun}`;
}

export interface AnswerPart { text: string; href?: string }
/** `ongoing`: the season still being played, whose numbers are "so far"; null between seasons. */
export interface AnswerContext { kind: FinderKind; league: FinderLeague; filter: SeasonFinderFilter; result: FinderResult; ongoing: number | null }
/** The newest season's games run into February (the Super Bowl); after that it is finished until the next one has numbers. */
export const ongoingSeason = (newest: number, now = new Date()): number | null => (now.getTime() < Date.UTC(newest + 1, 1, 16) ? newest : null);

const list = (items: string[]) => (items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}` : items[0] ?? '');
/** How many of the table's first rows "has 4 of the top 10" is about, and how many make it worth saying. */
const TOP = 10, REPEATED = 3;

/** null: nothing to say (no rows, or an order that is not a stat). `href` is the row's page, null for no link. */
export function writeAnswer({ kind, league, filter, result, ongoing }: AnswerContext, href: (row: FinderRow) => string | null): AnswerPart[] | null {
    const stats = finderStats(kind, league);
    const { rows } = result;
    if (!rows.length || filter.sort === 'season') return null;
    const sort = stats[filter.sort], of = (r: FinderRow) => (filter.sort === 'games' ? r.games : r.values[filter.sort] ?? null);
    if (of(rows[0]) === null) return null;
    // "The Detroit Lions had", "Next were the Detroit Lions": an NFL team is plural, a player or a school is not
    const club = kind === 'team' && league === 'nfl';
    const label = (r: FinderRow, start = false) => `${club ? (start ? 'The ' : 'the ') : ''}${cleanTextForTeam(r.name, kind === 'team' ? r.teamId ?? 0 : 0)}`;
    const name = (r: FinderRow, start = false): AnswerPart => { const to = href(r), text = label(r, start); return to ? { text, href: to } : { text }; };
    const soFar = (r: FinderRow) => (r.season === ongoing ? ' so far' : '');
    const where = (r: FinderRow) => `${kind === 'player' && r.teamAbbr ? ` for ${cleanTextForTeam(r.teamAbbr, r.teamId ?? 0)}` : ''} in ${r.season}${soFar(r)}`;
    // the sorted stat, then the others the question set, as the table has them
    const also = [...new Set(filter.conditions.map((c) => c.stat))].filter((key) => key !== filter.sort);
    const figures = (r: FinderRow) => list([filter.sort, ...also].slice(0, 3).flatMap((key) => {
        const v = key === 'games' ? r.games : r.values[key] ?? null;
        return v === null ? [] : [saidStat(key, stats[key], v)];
    }));
    // ties are judged on what the page prints
    const shown = (r: FinderRow) => { const v = of(r); return v === null ? null : statText(sort, v); };
    const end = filter.dir === 'desc' ? (sort.int ? 'most' : 'highest') : sort.int ? 'fewest' : 'lowest';
    const best = shown(rows[0]);
    const level = rows.filter((r) => shown(r) === best), tied = level.length;
    // row i is the last with its value: the next one differs, or there is no next one anywhere (the rows can stop short of the list)
    const lastOfItsValue = (i: number) => (rows[i + 1] ? shown(rows[i + 1]) !== shown(rows[i]) : result.total === rows.length);
    if (level.some((r) => r.name === 'Unknown')) return null;
    if (result.total === 1) return [name(rows[0], true), { text: ` ${club ? 'are' : 'is'} the only match: ${figures(rows[0])}${where(rows[0])}.` }];
    // the only row there is, of a list that may go on
    if (tied === 1 && !lastOfItsValue(0)) return null;
    // "between 3,000 and 4,000 yards": the search itself cut off everyone past the top row, so it is not "the most"
    if (filter.conditions.some((c) => c.stat === filter.sort && c.op === (filter.dir === 'desc' ? 'max' : 'min'))) return null;
    // one team's seasons are compared with each other, so the season is the answer (unless another stat left some of them out)
    if (kind === 'team' && filter.team !== null && !also.length && rows.length > 1 && tied === 1 && !filter.sort.endsWith('_rank')) {
        const whose = label(rows[0], true), season = (r: FinderRow): AnswerPart => { const to = href(r), text = String(r.season); return to ? { text, href: to } : { text }; };
        const runner = of(rows[1]) !== null && lastOfItsValue(1) ? rows[1] : null;
        return [{ text: `${whose}${whose.endsWith('s') ? "'" : "'s"} ${end} was in ` }, season(rows[0]), { text: `: ${figures(rows[0])}${soFar(rows[0])}.` }, ...(runner ? [{ text: ' Next was ' }, season(runner), { text: ` with ${figures(runner)}${soFar(runner)}.` }] : [])];
    }
    const parts: AnswerPart[] = [];
    let after: number;
    if (tied === 1) {
        parts.push(name(rows[0], true), { text: filter.sort.endsWith('_rank') ? ` had ${figures(rows[0])}${where(rows[0])}.` : ` had the ${end}: ${figures(rows[0])}${where(rows[0])}.` });
        after = 1;
    } else if (filter.sort.endsWith('_rank')) {
        // every season has its own No. 1
        parts.push({ text: `${tied === rows.length && result.total !== tied ? 'At least ' : ''}${tied} seasons had ${saidStat(filter.sort, sort, of(rows[0])!)}.` });
        after = tied;
    } else if (tied === 2 && !(rows.length === 2 && result.total !== 2)) {
        parts.push(name(rows[0], true), { text: `${where(rows[0])} and ` }, name(rows[1]), { text: `${where(rows[1])} share the ${end}: ${saidStat(filter.sort, sort, of(rows[0])!)}.` });
        after = 2;
    } else {
        // the list stops at its page: past it, more may be tied
        parts.push({ text: `${tied === rows.length && result.total !== tied ? 'At least ' : ''}${tied} seasons share the ${end}: ${saidStat(filter.sort, sort, of(rows[0])!)}.` });
        after = tied;
    }
    const next = tied <= 2 && !filter.sort.endsWith('_rank') && rows[after]?.name !== 'Unknown' ? rows[after] : undefined;
    // the runner-up is named only when it is one season
    if (next && of(next) !== null && lastOfItsValue(after)) parts.push({ text: club ? ' Next were ' : ' Next was ' }, name(next), { text: ` with ${figures(next)}${where(next)}.` });
    // "Travis Kelce has 4 of the top 10." The worst ten are the first 10, not the top.
    const top = rows.slice(0, TOP), id = (r: FinderRow) => (kind === 'player' ? r.playerId ?? r.name : String(r.teamId ?? r.name));
    if (filter.team === null && top.length === TOP && lastOfItsValue(TOP - 1)) {
        const counts = new Map<string, number>();
        for (const r of top) if (r.name !== 'Unknown' && (kind === 'player' ? r.playerId !== null : r.teamId !== null)) counts.set(id(r), (counts.get(id(r)) ?? 0) + 1);
        const [who, n] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? ['', 0];
        const second = [...counts.values()].filter((c) => c === n).length;
        if (n >= REPEATED && second === 1) parts.push({ text: ' ' }, { text: label(top.find((r) => id(r) === who)!, true) }, { text: ` ${club ? 'have' : 'has'} ${n} of the ${(filter.dir === 'asc') === !!sort.low ? 'top' : 'first'} ${TOP}.` });
    }
    return parts;
}
