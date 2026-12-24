/** Team labels beside the points of a server-drawn scatter. Pure. */
export interface ScatterPoint { id: number; text: string; x: number; y: number }
export interface ScatterLabel { id: number; text: string; end: boolean; left: number; right: number; y: number }

/** Each point's label in the order given, one that would sit on an earlier one left out. Near the right edge it sits left of its point. */
export function scatterLabels(points: readonly ScatterPoint[], right: number): ScatterLabel[] {
    return points.reduce<ScatterLabel[]>((kept, p) => {
        const end = p.x > right - 60, width = p.text.length * 10 + 16;
        const l = { id: p.id, text: p.text, end, left: end ? p.x - width : p.x - 6, right: end ? p.x + 6 : p.x + width, y: p.y };
        return kept.some((k) => l.left < k.right && k.left < l.right && Math.abs(k.y - l.y) < 14) ? kept : [...kept, l];
    }, []);
}
