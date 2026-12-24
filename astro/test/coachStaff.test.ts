// Coaching staffs ('bball-coach-staff', ACC-2026-0540) on the public NBA staff file of 2025-26 and one assistant's 24 rows (fixtures/README.md: coach-staff-nba.json.gz).
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import { loadRenderers } from 'astro:container';
import { getContainerRenderer as svelteRenderer } from '@astrojs/svelte/container-renderer';
import { beforeAll, beforeEach, expect, test, vi } from 'vitest';

const FILE = JSON.parse(gunzipSync(readFileSync(new URL('./fixtures/coach-staff-nba.json.gz', import.meta.url))).toString());
const sdv = vi.hoisted(() => ({ rows: vi.fn() }));
vi.mock('../src/resources/sdv', async (orig) => ({ ...(await orig<typeof import('../src/resources/sdv')>()), retrieveRowsFrom: (...a: unknown[]) => sdv.rows(...a) }));
import { isCoach, jobsOf, staffs } from '../src/utils/coachStaff';
import { withoutRoot } from './helpers/astroRoot';
import { bballOnly } from './helpers/flags';

let container: AstroContainer;
beforeAll(async () => { container = await AstroContainer.create({ renderers: await loadRenderers([svelteRenderer()]) }); });
beforeEach(() => { sdv.rows.mockReset().mockImplementation(async (_s: unknown, _t: string, q: Record<string, string>) => (q.coach_id ? FILE.coach2166.filter(() => q.coach_id === '2166') : FILE.staff2026)); });
const page = async (query = '', flags = bballOnly('bball-coach-staff')) => {
    const { default: Page } = await import('../src/pages/nba/coaches/staff.astro');
    return container.renderToResponse(Page, { request: new Request(`https://gameonpaper.com/nba/coaches/staff${query}`), locals: { preview: true, flagOverrides: flags } as any });
};

test('head coaches and assistants, without the trainers', () => {
    const s = staffs(FILE.staff2026), count = (re: RegExp) => FILE.staff2026.filter((r: any) => re.test(r.coach_type)).length;
    expect(s.reduce((n, t) => n + t.head.length, 0)).toBe(count(/^(Interim )?Head Coach$/));
    expect(s.reduce((n, t) => n + t.head.length + t.assistants.length, 0)).toBe(count(/Coach/) - count(/^Strength and Conditioning Coach$/));
    expect(['Trainer', 'Assistant Trainer', 'Strength and Conditioning Coach', 'Director of Athletic Development'].map(isCoach)).toEqual([false, false, false, false]);
    expect(['Assistant Coach for Player Development', 'Associate Head Coach', 'Lead Assistant Coach', 'Interim Head Coach', 'Assistant Head Coach', 'Advance Scout/Assistant Coach'].every(isCoach)).toBe(true);
    const jobs = jobsOf(FILE.coach2166);
    expect(jobs).toHaveLength(24);
    expect([jobs[0].season, jobs.at(-1)!.season]).toEqual([2027, 2000]);
});
test('the season lists every team, a name opens the coach, and a coach\'s page says where each season was', async () => {
    const html = await (await page('?season=2026')).text();
    expect(html.match(/data-team="/g)).toHaveLength(staffs(FILE.staff2026).length);
    expect(html).toContain('href="/nba/coaches/staff?coach=2166"');
    const row = (team: number) => html.split(`data-team="${team}"`)[1].split('</tr>')[0];
    for (const r of FILE.staff2026.filter((x: any) => /Head Coach$|^Assistant Coach$/.test(x.coach_type))) expect(row(r.team_id), r.coach_name).toContain(`?coach=${r.coach_id}"`);
    expect(row(1610612737)).toMatch(/Quin Snyder[\s\S]*Igor Kokoskov/);
    expect(html).toContain('Not listed'); // a team without a head coach on the list
    const coach = await (await page('?coach=2166')).text();
    expect(coach.match(/data-season="/g)).toHaveLength(24);
    expect(coach).toContain('Igor Kokoskov, coaching jobs');
    expect(coach).toContain('Phoenix Suns');
    for (const h of [html, coach]) expect(withoutRoot(h)).not.toMatch(/NaN|undefined/);
});
test('the NBA\'s first list, a season before the site\'s: on the page, with no link to a team page that would open the latest season', async () => {
    sdv.rows.mockImplementation(async () => [{ team_id: 1610612760, season: 1997, coach_id: 1, coach_name: 'A Coach', coach_type: 'Head Coach', sub_sort_sequence: 1 }]);
    const html = await (await page('?season=1997')).text();
    expect(sdv.rows.mock.calls[0][2].season).toBe('1997');
    expect(html).toContain('Seattle SuperSonics');
    expect(html).toContain('>SEA</span>');
    expect(html).not.toContain('/nba/team/1610612760');
});
test('an unknown or mistyped coach is a 404, the second without a read; a failed read is a 503; off, no read', async () => {
    // the container can't serve the rewrite target; that the page asks for /404 is the check
    await expect(page('?coach=999')).rejects.toThrow('/404');
    sdv.rows.mockClear();
    await expect(page('?coach=abc')).rejects.toThrow('/404');
    await expect(page('', bballOnly())).rejects.toThrow('/404');
    expect(sdv.rows).not.toHaveBeenCalled();
    sdv.rows.mockRejectedValue(new Error('503'));
    expect((await page()).status).toBe(503);
});
