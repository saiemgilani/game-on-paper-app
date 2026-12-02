// A real scheduled scoreboard slate with some games put in progress: ESPN's in-progress status and a situation block
// (who has the ball, the down-and-distance, ESPN's home win probability, the red-zone flag) as the live scoreboard
// carries them (resources/espn.ts ESPNGameSituation).
export type LiveSpec = { homeWp: number, ball: 'home' | 'away', text: string, redZone: boolean, period?: number, clock?: string };

export function liveSlate(events: any[], live: Record<string, LiveSpec>): any[] {
    return events.map((e) => {
        const spec = live[String(e.id)];
        if (!spec) return e;
        const g = structuredClone(e);
        const comp = g.competitions[0];
        const team = comp.competitors.find((c: any) => c.homeAway === spec.ball);
        const status = {
            clock: 0, displayClock: spec.clock ?? '8:32', period: spec.period ?? 3,
            type: { id: '2', name: 'STATUS_IN_PROGRESS', state: 'in', completed: false, description: 'In Progress', detail: `${spec.clock ?? '8:32'} - 3rd`, shortDetail: `${spec.clock ?? '8:32'} - 3rd` },
        };
        g.status = status;
        comp.status = status;
        comp.situation = {
            downDistanceText: spec.text, isRedZone: spec.redZone,
            lastPlay: { text: 'Rush for 4 yards.', probability: { homeWinPercentage: spec.homeWp, awayWinPercentage: 1 - spec.homeWp }, end: { team: { id: team.id } } },
        };
        for (const c of comp.competitors) c.score = c.homeAway === 'home' ? '17' : '14';
        return g;
    });
}
