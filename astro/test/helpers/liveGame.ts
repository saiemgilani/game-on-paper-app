// A real final /process payload replayed as a live one: cut after play `lastIndex`, with ESPN's in-progress status.
export function liveAt(game: any, lastIndex: number) {
    const g = structuredClone(game);
    g.plays = g.plays.slice(0, lastIndex + 1);
    const last = g.plays.at(-1);
    g.header.competitions[0].status = {
        ...g.header.competitions[0].status,
        clock: 0, displayClock: last.clock?.displayValue ?? '0:00', period: last.period ?? 1,
        type: { id: '2', name: 'STATUS_IN_PROGRESS', state: 'in', completed: false, description: 'In Progress', detail: `${last.clock?.displayValue ?? ''} - ${last.period ?? 1}st`, shortDetail: 'In Progress' },
    };
    return g;
}
