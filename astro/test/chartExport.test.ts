import { describe, expect, test } from 'vitest';
import { exportStyleOf, exportTime, stampExportStyle, wpExportFooter, wpExportTitle } from '../src/utils/chartExport';
import { cleanLocation } from '../src/utils/misc';
import { gameTitleText } from '../src/utils/gameTitle';
import { loadGzJson } from './helpers/tables';

const g = loadGzJson('usage-cfb-400869270.json.gz');   // CMU 30 at OKST 27, final
const [home, away] = g.header.competitions[0].competitors; // ESPN lists home first
const url = 'https://gameonpaper.com/game/400869270';

describe('WP chart export text', () => {
    test('the title is the header line, then the chart and its state', () => {
        expect(wpExportTitle(away, home, 'Final'))
            .toBe(`${cleanLocation(away.team)} 30 @ ${cleanLocation(home.team)} 27: Win Probability (Final)`);
    });

    test('the title starts from the h1 helper, which drops scores it is not given', () => {
        expect(wpExportTitle(away, home, 'Final')).toBe(`${gameTitleText(away.team, home.team, 30, 27)}: Win Probability (Final)`);
        expect(gameTitleText(away.team, home.team)).toBe(`${cleanLocation(away.team)} @ ${cleanLocation(home.team)}`);
    });

    test('a final game carries its URL; a live one also carries its data time', () => {
        const iso = '2026-09-26T18:00:00Z';
        expect(wpExportFooter({ title: '', url, completed: true, updatedAt: iso }, () => 'never')).toBe(url);
        expect(wpExportFooter({ title: '', url, completed: false, updatedAt: iso }, (t) => t.slice(11, 16)))
            .toBe(`${url} | Updated 18:00`);
        expect(wpExportFooter({ title: '', url, completed: false, updatedAt: null }, () => 'never')).toBe(url);
    });

    test('the footer time names its zone, so a shared image is not ambiguous', () => {
        // \s: newer ICU puts a narrow no-break space before AM/PM
        expect(exportTime('2026-09-26T18:00:00Z', { locale: 'en-US', timeZone: 'America/New_York' })).toMatch(/^Sep 26, 2:00\sPM EDT$/);
        expect(exportTime('2026-09-26T18:00:00Z', { locale: 'en-US', timeZone: 'America/Los_Angeles' })).toMatch(/^Sep 26, 11:00\sAM PDT$/);
    });
});

describe('print-export colors: the ones each chart drew with', () => {
    const dark = { backgroundColor: 'rgb(33, 37, 41)', color: 'rgb(222, 226, 230)', fontFamily: 'Inter' };
    const light = { backgroundColor: 'rgb(255, 255, 255)', color: 'rgb(33, 37, 41)', fontFamily: 'Inter' };
    const canvas = () => ({ dataset: {} as Record<string, string> }) as unknown as HTMLCanvasElement;

    test('drawn dark, then the page turns light: the export keeps the dark colors', () => {
        const c = canvas();
        stampExportStyle(c, dark);
        expect(exportStyleOf(c, light)).toEqual(dark);
    });

    test('redrawn after the theme change (a new season on the radar): the export follows the redraw', () => {
        const c = canvas();
        stampExportStyle(c, dark);
        stampExportStyle(c, light);
        expect(exportStyleOf(c, dark)).toEqual(light);
    });

    test('a chart that never stamps exports in the fallback colors', () => {
        expect(exportStyleOf(canvas(), light)).toEqual(light);
    });
});
