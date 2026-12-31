import { leaguePath, type League } from './league';
import { siteMenu } from './siteMenu';

// The clicks to a page on /admin/splits, from the regrouped menu itself, so a moved page moves here too.

const NAME: Record<League, string> = { cfb: 'College football', nfl: 'NFL', nba: 'NBA', wnba: 'WNBA', mbb: 'Men’s college', wbb: 'Women’s college' };
const places = new Map<string, string[]>();
for (const league of Object.keys(NAME) as League[]) {
    for (const s of siteMenu(league, { listed: () => true, cupWindow: true, opens: () => true })) {
        for (const h of s.hubs) for (const t of h.tabs) {
            const at = leaguePath(league, t.path);
            if (!places.has(at)) places.set(at, [NAME[league], s.label, h.label, ...(h.tabs.length > 1 && t.label !== h.label ? [t.label] : [])]);
        }
    }
}
/** `go` is written by hand for a page the menu doesn't list ("cfb > Teams > ..."); without it the menu's own place for `path`. */
export function splitSteps(go: string, path: string): string[] {
    if (go.startsWith('no menu link: ')) return ['no menu link', go.slice(14)];
    if (go) { const [first, ...rest] = go.split(' > '); return [NAME[first as League] ?? first, ...rest]; }
    const bare = path.split('?')[0];
    const year = [...places.keys()].find((k) => k.replace(/\/year\/\d+/, '/year/0') === bare.replace(/\/year\/\d+/, '/year/0'));
    return places.get(path) ?? places.get(bare) ?? (year ? places.get(year)! : []);
}
