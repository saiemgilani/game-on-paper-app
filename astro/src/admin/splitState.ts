import type { SplitAnswers } from '../utils/splitVotes';

// What the /admin/splits page does with answers in the browser, apart from the page so it can be tested.

const PARTS = ['votes', 'notes', 'levels', 'groups', 'stats', 'past', 'charts', 'open'] as const;
type Part = (typeof PARTS)[number];

export const blank = (): SplitAnswers => ({ votes: {}, notes: {}, levels: {}, groups: {}, stats: {}, past: {}, charts: {}, open: {} });
export const copyOf = (a?: Partial<SplitAnswers> | null): SplitAnswers =>
    ({ votes: { ...a?.votes }, notes: { ...a?.notes }, levels: { ...a?.levels }, groups: { ...a?.groups }, stats: { ...a?.stats }, past: { ...a?.past }, charts: { ...a?.charts }, open: { ...a?.open } });

const split = (f: string) => { const cut = f.indexOf('/'); return [f.slice(0, cut) as Part, f.slice(cut + 1)] as const; };
/** One answer, by its `part/key`. */
export const valueOf = (a: SplitAnswers, f: string): string | undefined => { const [part, key] = split(f); return PARTS.includes(part) ? a[part][key] : undefined; };
export function setValue(a: SplitAnswers, f: string, v: string | undefined) {
    const [part, key] = split(f);
    if (!PARTS.includes(part)) return;
    if (v === undefined) delete a[part][key]; else a[part][key] = v;
}

/** Answers and when each was saved (utils/splitVotes.ts SplitRecord). */
export interface Dated { answers: SplitAnswers; at: Record<string, number> }

/** `here` with every answer that is newer in `there`. The ones in `held` are not saved yet and stay as they are.
 *  `lost`: saved from here before, and missing or older in `there`, so to be sent again. */
export function merge(here: Dated, there: Dated, held: ReadonlySet<string>): Dated & { lost: string[] } {
    const answers = copyOf(here.answers);
    const at = { ...here.at };
    const lost: string[] = [];
    for (const f of new Set([...Object.keys(here.at), ...Object.keys(there.at)])) {
        const [a, b] = [here.at[f] ?? 0, there.at[f] ?? 0];
        // a time moves only with its value: a newer one found while a save is under way must still win once it is answered
        if (held.has(f)) continue;
        if (b > a) { at[f] = b; setValue(answers, f, valueOf(there.answers, f)); }
        else if (a > b) lost.push(f);
    }
    return { answers, at, lost };
}

/** What one tab keeps in the browser: its answers, plus those another tab has stored and not saved yet. `done` was
 *  just saved here, so it is no longer waiting, whoever stored it. */
export interface Draft extends Dated { touched: string[] }
/** A stored draft without what the page no longer asks, which the server would refuse and the page send forever. */
export function prune(d: Draft, asked: (f: string) => boolean): Draft {
    const answers = blank();
    for (const part of PARTS) for (const [k, v] of Object.entries(d.answers[part])) if (asked(`${part}/${k}`)) answers[part][k] = v;
    return { answers, at: Object.fromEntries(Object.entries(d.at).filter(([f]) => asked(f))), touched: d.touched.filter(asked) };
}
export function draftOf(here: Dated, held: ReadonlySet<string>, stored: Draft | null, done: ReadonlySet<string>): Draft {
    if (!stored) return { answers: here.answers, at: here.at, touched: [...held] };
    const { answers, at } = merge(here, stored, held);
    const theirs = stored.touched.filter((f) => !held.has(f) && !done.has(f));
    for (const f of theirs) setValue(answers, f, valueOf(stored.answers, f));
    return { answers, at, touched: [...held, ...theirs] };
}

/** The level one person wants for an item: their vote on the item, else their vote on its group ('as' keeps today's). */
export function wanted(a: SplitAnswers, item: { id: string; level: string; group: string }): string | null {
    const g = a.groups[item.group];
    return a.levels[item.id] ?? (g === 'as' ? item.level : g ?? null);
}

/** What one person wants for past seasons: their own choice for `key`, else for what holds it (`parent`), else the rule they
 *  voted for; null when they have said nothing, so it stays as today. `from` says which of them it is. */
export function pastWanted(a: SplitAnswers, key: string, parent: string | null): { v: string | null; from: 'own' | 'parent' | 'rule' | 'today' } {
    if (a.past[key]) return { v: a.past[key], from: 'own' };
    if (parent && a.past[parent]) return { v: a.past[parent], from: 'parent' };
    const rule = ({ plus: 'p', seasons: 'p', free: 'f' } as Record<string, string>)[a.votes.past];
    return rule ? { v: rule, from: 'rule' } : { v: null, from: 'today' };
}

export interface Cell { k: string; base: string; side: string; cut: string }
export interface LooseEnd { why: string; keys: string[] }
const SIDE = { net: 'net', off: 'offense', def: 'defense' } as Record<string, string>;
const CUT = { all: '', pass: ' on passes', rush: ' on runs' } as Record<string, string>;
/** A number, and the ones it is made of. With one input the two differ only by games played, which everyone knows. */
const MADE_OF: [string, ...string[]][] = [
    ['EPAgame', 'TEPA'], ['yardsgame', 'yards'], ['playsgame', 'plays'], ['drivesgame', 'drives'], ['rushrate', 'passrate'],
    ['TEPA', 'EPAplay', 'plays'], ['EPAplay', 'TEPA', 'plays'], ['EPAdrive', 'TEPA', 'drives'], ['yardsplay', 'yards', 'plays'],
    ['yards', 'yardsplay', 'plays'], ['drives', 'yards', 'yardsdrive'], ['yardsdrive', 'yards', 'drives'], ['playsdrive', 'plays', 'drives'], ['available_yards_pct', 'total_gained_yards', 'total_available_yards'],
];
const PLAYER_MADE_OF: [string, ...string[]][] = [
    ['passing:TEPA', 'passing:EPAplay', 'passing:dropbacks'], ['passing:yardsdropback', 'passing:sack_adj_yards', 'passing:dropbacks'], ['passing:comppct', 'passing:comp', 'passing:comppct_n'],
    ['passing:yards_per_att', 'passing:yards', 'passing:comppct_n'], ['rushing:TEPA', 'rushing:EPAplay', 'rushing:plays'], ['rushing:yardsplay', 'rushing:yards', 'rushing:plays'],
    ['receiving:TEPA', 'receiving:EPAplay', 'receiving:targets'], ['receiving:yardsplay', 'receiving:yards', 'receiving:targets'], ['receiving:catchpct', 'receiving:comp', 'receiving:targets'],
    ['receiving:yards_per_catch', 'receiving:yards', 'receiving:comp'],
];
const SAME_FOR_PLAYERS = ['TEPA', 'EPAplay', 'success', 'boom_rate', 'bust_rate', 'EPAplay_sd', 'EPAplay_p10', 'EPAplay_p90'];
/** A coach column and the team stat it repeats: a coach's number is his team's. */
export const COACH_IS_TEAM: Record<string, string> = {
    'pace:plays_per_game': 'playsgame_off', 'pace:plays_per_drive': 'playsdrive_off', 'pace:drives_per_game': 'drivesgame_off', 'tendencies:pass_rate': 'passrate_off',
    'splits:epa_per_rush': 'EPAplay_off_rush', 'splits:epa_per_pass': 'EPAplay_off_pass', 'splits:success_rate_rush': 'success_off_rush', 'splits:success_rate_pass': 'success_off_pass',
    'splits:ypp_rush': 'yardsplay_off_rush', 'splits:ypp_pass': 'yardsplay_off_pass', 'efficiency:epa_per_play': 'EPAplay_off', 'efficiency:success_rate': 'success_off',
    'efficiency:explosive_rate': 'explosive_off', 'efficiency:explosive_rate_rush': 'explosive_off_rush', 'efficiency:explosive_rate_pass': 'explosive_off_pass', 'efficiency:ypp': 'yardsplay_off',
    'defense:def_epa_per_play': 'EPAplay_def', 'defense:def_success_rate': 'success_def', 'defense:def_explosive_rate': 'explosive_def',
};

export interface Chart { label: string; x: string; y: string; /** Plus already, unless voted free */ plus?: true }
/** A ready-made chart's key in the votes. */
export const chartKey = (c: { x: string; y: string }) => `${c.x}~${c.y}`;
/** Where a chart stands before a vote. */
export const chartStart = (c: Chart) => (c.plus ? 'p' : 'f');
/** The charts one person keeps free: all but those that are Plus already and those they put in Plus or remove. */
export const keptCharts = (a: SplitAnswers, charts: Chart[]) => charts.filter((c) => (a.charts[chartKey(c)] ?? chartStart(c)) === 'f');

/** `start` and the stats of `charts`, with everything else opened that they give away or that would leave one side out, until
 *  nothing contradicts. A coach column goes with the team stat it repeats. */
export function makeFit(start: Iterable<string>, cells: Cell[], name: Record<string, string>, charts: Chart[]): Set<string> {
    const team = new Set(cells.filter((c) => c.side).map((c) => c.k));
    const of = (k: string) => COACH_IS_TEAM[k.replace(/^coach:/, '')] ?? k;
    const free = new Set([...start, ...charts.flatMap((c) => [c.x, c.y])]);
    for (;;) {
        const gaps = looseEnds(cells, (k) => (team.has(of(k)) ? (free.has(of(k)) ? 'f' : 'p') : null), name, charts);
        if (!gaps.length) return free;
        for (const k of gaps.flatMap((g) => g.keys)) free.add(of(k));
    }
}

/** Where one person's Free and Plus don't fit together. `level` is null for a stat nobody has settled, which never counts. */
export function looseEnds(cells: Cell[], level: (k: string) => 'f' | 'p' | null, name: Record<string, string>, charts: Chart[] = []): LooseEnd[] {
    const out: LooseEnd[] = [];
    const at = new Map(cells.map((c) => [`${c.base}|${c.side}|${c.cut}`, c.k]));
    const get = (base: string, side: string, cut: string) => at.get(`${base}|${side}|${cut}`);
    const free = (k?: string) => !!k && level(k) === 'f';
    const plus = (k?: string) => !!k && level(k) === 'p';
    const part = (side: string, cut: string) => `${SIDE[side] ?? side}${CUT[cut]}`;
    const list = (parts: string[]) => (parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : parts.join(''));
    const some = (parts: string[]) => list(parts.length > 4 ? [...parts.slice(0, 3), `${parts.length - 3} more`] : parts);
    const team = cells.filter((c) => c.side);
    const bases = [...new Set(team.map((c) => c.base))];
    for (const b of bases) {
        const cuts = (['all', 'pass', 'rush'] as const).filter((cut) => get(b, 'off', cut) && get(b, 'def', cut));
        const uneven = cuts.filter((cut) => { const [o, d] = [get(b, 'off', cut)!, get(b, 'def', cut)!]; return (free(o) && plus(d)) || (plus(o) && free(d)); });
        if (uneven.length) {
            out.push({
                why: `${name[b]}: offense and defense differ${uneven[0] === 'all' && uneven.length === 1 ? '' : ` (${list(uneven.map((c) => ({ all: 'all plays', pass: 'passes', rush: 'runs' })[c]))})`}.`,
                keys: uneven.flatMap((c) => [get(b, 'off', c)!, get(b, 'def', c)!]),
            });
        }
        const net = cuts.filter((cut) => plus(get(b, 'net', cut)) && free(get(b, 'off', cut)) && free(get(b, 'def', cut)));
        if (net.length) out.push({ why: `${name[b]}: net is Plus, but offense and defense are free, so anyone can subtract.`, keys: net.flatMap((c) => ['net', 'off', 'def'].map((s) => get(b, s, c)!)) });
        const under = ['net', 'off', 'def'].filter((s) => plus(get(b, s, 'all')) && (free(get(b, s, 'pass')) || free(get(b, s, 'rush'))));
        if (under.length) out.push({ why: `${name[b]}: the pass or run split is free while the number for all plays is Plus (${list(under.map((s) => SIDE[s]))}).`, keys: under.flatMap((s) => ['all', 'pass', 'rush'].map((c) => get(b, s, c)).filter((k): k is string => !!k)) });
    }
    for (const [made, ...from] of MADE_OF) {
        const spots = team.filter((c) => c.base === made && plus(c.k) && from.every((f) => free(get(f, c.side, c.cut))));
        if (spots.length) out.push({ why: `${name[made]} is Plus, but follows from ${list(from.map((f) => name[f]))}, which ${from.length > 1 ? 'are' : 'is'} free (${spots.length > 3 ? `${spots.length} places` : list(spots.map((c) => part(c.side, c.cut)))}).`, keys: spots.flatMap((c) => [c.k, ...from.map((f) => get(f, c.side, c.cut)!)]) });
        // the game count is public, so with one input the reverse holds too
        const back = from.length > 1 ? [] : team.filter((c) => c.base === from[0] && plus(c.k) && free(get(made, c.side, c.cut)));
        if (back.length) out.push({ why: `${name[from[0]]} is Plus, but follows from ${name[made]}, which is free (${back.length > 3 ? `${back.length} places` : list(back.map((c) => part(c.side, c.cut)))}).`, keys: back.flatMap((c) => [c.k, get(made, c.side, c.cut)!]) });
    }
    const role = (k: string) => ({ passing: 'Passers', rushing: 'Rushers', receiving: 'Receivers' })[k.split(':')[0]];
    for (const [made, ...from] of PLAYER_MADE_OF) {
        if (plus(made) && from.every(free)) out.push({ why: `${role(made)}: ${name[made]} is Plus, but follows from ${list(from.map((f) => name[f]))}, which are free.`, keys: [made, ...from] });
    }
    for (const s of SAME_FOR_PLAYERS) {
        const keys = ['passing', 'rushing', 'receiving'].map((c) => `${c}:${s}`);
        if (keys.some(free) && keys.some(plus)) out.push({ why: `${name[keys[0]].replace(' per dropback', '')}: free for ${list(keys.filter(free).map((k) => role(k)!.toLowerCase()))}, Plus for ${list(keys.filter(plus).map((k) => role(k)!.toLowerCase()))}.`, keys });
    }
    const same = Object.entries(COACH_IS_TEAM).filter(([c, t]) => (plus(`coach:${c}`) && free(t)) || (free(`coach:${c}`) && plus(t)));
    if (same.length) out.push({ why: `${same.length} coach column${same.length > 1 ? 's repeat team stats' : ' repeats a team stat'} at another level: ${some(same.map(([c]) => name[`coach:${c}`]))}.`, keys: same.flatMap(([c, t]) => [`coach:${c}`, t]) });
    const shut = charts.filter((p) => plus(p.x) || plus(p.y));
    if (shut.length) out.push({ why: `${shut.length} of the ${charts.length} ready-made charts kept free would need Plus: ${some(shut.map((p) => p.label))}.`, keys: [...new Set(shut.flatMap((p) => [p.x, p.y]))] });
    return out;
}
