/** NBA staging contract. Game clock time excludes stoppages. A minute's closing
 * score does not tell us how long the team led within that minute. */
export interface Minute {
    game_id: string;
    team_id: string;
    minute: number;
    margin: number;
    led_ms: number;
}
export interface Game {
    id: string;
    team: string;
    opponent: string;
    points: number;
    allowed: number;
    overtimes: number;
    leadShare: number;
}
export interface Row extends Game { values: number[] }

export function reconcile(game: Game, minutes: Minute[]): Row {
    const { points, allowed, overtimes, leadShare } = game;
    if (![points, allowed, overtimes].every(n => Number.isSafeInteger(n) && n >= 0) || points === allowed ||
        !Number.isFinite(leadShare) || leadShare < 0 || leadShare > 1 ||
        !game.id || !game.team || !game.opponent || game.team === game.opponent ||
        minutes.length !== 48 + 5 * overtimes) throw new Error('Invalid final or game length');
    let led = 0;
    const values = minutes.map((m, i) => {
        if (m.game_id !== game.id || m.team_id !== game.team || m.minute !== i + 1 ||
            !Number.isSafeInteger(m.margin) || m.margin > points || m.margin < -allowed ||
            !Number.isSafeInteger(m.led_ms) || m.led_ms < 0 || m.led_ms > 60_000) throw new Error('Invalid minute');
        if (i >= 47 && i < minutes.length - 1 && (i - 47) % 5 === 0 && m.margin !== 0) throw new Error('Invalid overtime');
        led += m.led_ms;
        return m.margin;
    });
    if (values.at(-1) !== points - allowed || Math.abs(led / (60_000 * values.length) - leadShare) > 0.00005) {
        throw new Error('Final score or lead share mismatch');
    }
    return { ...game, values };
}

export function averages(rows: Row[]) {
    const sums: number[] = [], counts: number[] = [];
    for (const row of rows) row.values.forEach((v, i) => {
        sums[i] = (sums[i] ?? 0) + v;
        counts[i] = (counts[i] ?? 0) + 1;
    });
    return sums.map((v, i) => ({ value: v / counts[i], count: counts[i] }));
}

export const teams = [
    'Amber', 'Birch', 'Cedar', 'Dawn', 'Elm', 'Flint', 'Grove', 'Harbor', 'Ivory', 'Jade',
    'Kite', 'Larch', 'Maple', 'North', 'Oak', 'Pine', 'Quartz', 'Reed', 'Stone', 'Tide',
    'Umber', 'Vale', 'Willow', 'Yarrow', 'Zephyr', 'Ash', 'Brook', 'Coral', 'Delta', 'Echo',
];

/** Invented eight-round schedule. A team scores at 20 and the other at 45
 * seconds into each minute. No provider, database or archived games. */
export function sampleSeason(): Map<string, Row[]> {
    const season = new Map(teams.map(name => [name, [] as Row[]]));
    const draw = [...teams];
    for (let round = 1; round <= 8; round++) {
        for (let pair = 0; pair < teams.length / 2; pair++) {
            const left = draw[pair], right = draw[draw.length - 1 - pair];
            const id = round + '-' + pair;
            const scores = [0, 0], led = [0, 0];
            const rows: [Minute[], Minute[]] = [[], []];
            let length = 48;
            let seed = 113 * round + 199 * pair;
            function points() {
                seed = (seed * 16807) % 2147483647;
                return [0, 1, 2, 2, 2, 3][seed % 6];
            }
            for (let minute = 1; minute <= length; minute++) {
                const start = scores[0] - scores[1];
                scores[0] += points();
                const mid = scores[0] - scores[1];
                scores[1] += points();
                if (minute === length && scores[0] === scores[1]) {
                    if (length === 48) length += 5;
                    else scores[1]++;
                }
                const end = scores[0] - scores[1];
                for (const side of [0, 1]) {
                    const sign = side ? -1 : 1;
                    const seconds = (start * sign > 0 ? 20 : 0) + (mid * sign > 0 ? 25 : 0) + (end * sign > 0 ? 15 : 0);
                    led[side] += seconds;
                    rows[side].push({ game_id: id, team_id: side ? right : left, minute, margin: sign * end, led_ms: seconds * 1000 });
                }
            }
            for (const side of [0, 1]) {
                const team = side ? right : left;
                season.get(team)!.push(reconcile({
                    id, team, opponent: side ? left : right,
                    points: scores[side], allowed: scores[1 - side], overtimes: Number(length > 48),
                    leadShare: led[side] / (60 * length),
                }, rows[side]));
            }
        }
        draw.splice(1, 0, draw.pop()!);
    }
    return season;
}
