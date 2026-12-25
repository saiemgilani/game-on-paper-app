// A real final /process payload replayed as a live one: cut after play `lastIndex`, with ESPN's in-progress status.
export function liveAt(game: any, lastIndex: number) {
    const g = structuredClone(game);
    g.plays = g.plays.slice(0, lastIndex + 1);
    const last = g.plays.at(-1);
    g.header.competitions[0].status = {
        ...g.header.competitions[0].status,
        clock: 0, displayClock: last.clock?.displayValue ?? '0:00', period: last.period ?? 1,
        type: { id: '2', name: 'STATUS_IN_PROGRESS', state: 'in', completed: false, description: 'In Progress', detail: `${last.clock?.displayValue ?? ''} - Q${last.period ?? 1}`, shortDetail: 'In Progress' },
    };
    return g;
}

/** the fixtures' own `scoringPlays` are ESPN's bare rows; the page prints the processed ones */
export const scoringPlays = (g: any) => g.plays.filter((p: any) => p.scoringPlay);

/** `liveAt` for the whole page: the drives, scoring plays and period boxes a render that far into the game would carry. */
export function livePageAt(game: any, lastIndex: number) {
    const g = liveAt(game, lastIndex);
    // by drive id: a college play id is past what a JSON number holds, so ids can't be compared
    const seen = new Set(g.plays.map((p: any) => String(p['drive.id'])));
    const started = (game.drives.previous as any[]).filter((d) => seen.has(String(d.id)));
    const under = started.pop();
    g.drives = { ...game.drives, previous: started, ...(under ? { current: { ...under, result: undefined, displayResult: undefined } } : {}) };
    g.scoringPlays = scoringPlays(g);
    const period = g.plays.at(-1).period;
    const keep = [...Array.from({ length: Math.min(period, 4) }, (_, i) => `q${i + 1}`), 'h1', ...(period > 2 ? ['h2'] : [])];
    g.advBoxScoreSpans = Object.fromEntries(Object.entries(game.advBoxScoreSpans ?? {}).filter(([k]) => keep.includes(k)));
    if (period < 3) g.advBoxScore = game.advBoxScoreSpans.h1;
    return g;
}
