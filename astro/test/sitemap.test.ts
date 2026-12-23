import { describe, expect, test } from 'vitest';
import { GET } from '../src/pages/sitemap.xml';
import { CURRENT_YEAR, METRIC_YEAR } from '../src/utils/constants';

const xml: string = await ((GET as any)({} as any) as Response).text();

describe('sitemap.xml', () => {
  test('is well-formed and non-trivial', () => {
    expect(xml.startsWith('<?xml version="1.0"')).toBe(true);
    expect(xml).toContain('<urlset');
    expect(xml.trimEnd().endsWith('</urlset>')).toBe(true);
    expect((xml.match(/<url>/g) ?? []).length).toBeGreaterThan(500);
  });

  test('every loc is an absolute gameonpaper.com URL', () => {
    for (const loc of xml.match(/<loc>([^<]+)<\/loc>/g) ?? []) {
      expect(loc).toMatch(/<loc>https:\/\/gameonpaper\.com\//);
    }
  });

  // Advertising a URL that 307s wastes exactly the crawl budget this file exists
  // to protect. These three prerender and redirect to their slashed form.
  test('prerendered routes carry their trailing slash', () => {
    for (const p of ['/teams/', '/glossary/', '/changelog/']) {
      expect(xml).toContain(`<loc>https://gameonpaper.com${p}</loc>`);
    }
    expect(xml).not.toContain('<loc>https://gameonpaper.com/teams</loc>');
    expect(xml).not.toContain('<loc>https://gameonpaper.com/glossary</loc>');
  });

  test('the About page stays out while its flag is not public', () => {
    expect(xml).not.toContain('gameonpaper.com/about');
  });

  test('finished seasons are pinned to a past lastmod so Google stops re-crawling', () => {
    const m = xml.match(/<loc>https:\/\/gameonpaper\.com\/year\/2015<\/loc><lastmod>([^<]+)</);
    expect(m?.[1]).toBe('2016-01-15');
    expect(xml).toContain('<changefreq>yearly</changefreq>');
  });

  // The per-category leaderboards are the pages meant to rank; SSR routes, no slash.
  test('lists every team and player leaderboard category per season', () => {
    for (const c of ['differential', 'offensive', 'defensive']) {
      expect(xml).toContain(`<loc>https://gameonpaper.com/year/2025/teams/${c}</loc>`);
    }
    for (const c of ['passing', 'rushing', 'receiving']) {
      expect(xml).toContain(`<loc>https://gameonpaper.com/year/2025/players/${c}</loc>`);
    }
    expect(xml).not.toContain('/teams/differential/</loc>');
    // CURRENT_YEAR leaderboards redirect to LAST_YEAR; never list a redirect
    if (METRIC_YEAR != CURRENT_YEAR) {
      expect(xml).not.toContain(`/year/${CURRENT_YEAR}/teams`);
      expect(xml).not.toContain(`/year/${CURRENT_YEAR}/players`);
    } else {
      expect(xml).toContain(`/year/${CURRENT_YEAR}/teams`);
      expect(xml).toContain(`/year/${CURRENT_YEAR}/players`);
    }
  });

  test('coach board URLs exist with coaches flag now live', () => {
    expect(xml).toContain('/coaches/');
  });

  test('lists the /nfl URLs now the nfl flag is public', () => {
    expect(xml).toContain('<loc>https://gameonpaper.com/nfl</loc>');
  });

  test('no /nba URL but The Daily while the nba flag is not public (a gated route answers 404)', () => {
    expect(xml.match(/gameonpaper\.com\/w?nba[^<]*/g)).toEqual(['gameonpaper.com/nba/daily']);
  });

  test('no doubled slashes or undefined leaked into a URL', () => {
    expect(xml).not.toMatch(/gameonpaper\.com\/\//);
    expect(xml).not.toContain('undefined');
  });
});
