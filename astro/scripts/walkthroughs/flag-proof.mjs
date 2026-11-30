// Throwaway (PR #528, not for merge): element screenshots of each preview flag's panel on the
// evidence build (every 'preview' flag forced on), written beside the clips into $OUT so the
// run's artifact carries them. Opens what a full-page shot cannot show: collapsed panels
// (Scoring Plays' EPA by quarter), the WP lens switch, the Non-garbage toggle, a metric-help popover.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OUT = process.env.OUT ?? 'img/walkthrough';

export default async (page, base) => {
  const dev = page.viewportSize().width >= 768 ? 'desktop' : 'mobile';
  const log = { dev, console: [], pageErrors: [], shots: [], misses: [] };
  page.on('console', (m) => { if (m.type() === 'error') log.console.push(`${page.url().replace(base, '')}: ${m.text().slice(0, 300)}`); });
  page.on('pageerror', (e) => log.pageErrors.push(`${page.url().replace(base, '')}: ${String(e.message).slice(0, 300)}`));

  const go = async (route) => {
    const res = await page.goto(base + route, { waitUntil: 'networkidle', timeout: 90_000 });
    if (res && res.status() >= 400) log.misses.push(`${route}: HTTP ${res.status()}`);
    await page.waitForTimeout(1500);
  };
  // force a collapsed panel body open (the state Bootstrap's collapse leaves behind)
  const open = (ids) => page.evaluate((ids) => {
    for (const id of ids) { const el = document.getElementById(id); if (el) { el.classList.add('show'); el.classList.remove('hide'); } }
  }, ids);
  const shot = async (name, loc) => {
    try {
      const el = loc.first();
      await el.waitFor({ state: 'visible', timeout: 8_000 });
      await el.scrollIntoViewIfNeeded();
      await page.waitForTimeout(500);
      const file = `proof-${name}-${dev}.jpg`;
      await el.screenshot({ path: join(OUT, file), type: 'jpeg', quality: 85 });
      log.shots.push(file);
    } catch (e) {
      log.misses.push(`${name}: ${String(e.message).split('\n')[0].slice(0, 200)}`);
    }
  };
  // a full-width clip from `above` px over the element to `below` px under its top (CSS px)
  const clipShot = async (name, loc, above, below) => {
    try {
      const el = loc.first();
      await el.waitFor({ state: 'visible', timeout: 8_000 });
      await el.scrollIntoViewIfNeeded();
      await page.waitForTimeout(500);
      const b = await el.boundingBox();
      const vw = page.viewportSize().width;
      const y = Math.max(0, b.y - above);
      await page.screenshot({ path: join(OUT, `proof-${name}-${dev}.jpg`), type: 'jpeg', quality: 85, fullPage: true,
        clip: { x: 0, y: y + (await page.evaluate(() => scrollY)), width: vw, height: above + below } });
      log.shots.push(`proof-${name}-${dev}.jpg`);
    } catch (e) {
      log.misses.push(`${name}: ${String(e.message).split('\n')[0].slice(0, 200)}`);
    }
  };
  const panel = (id) => page.locator(`#${id}-panel`);

  // CFB team-season 2026: Schedule Effect, Adjusted Breakdowns, Special Teams, Passing Direction, method note
  await go('/year/2026/team/194');
  await open(['schedule-effect', 'schedule-effect-games', 'adjusted-breakdowns', 'special-teams-phase', 'pass-direction']);
  await page.waitForTimeout(400);
  for (const id of ['schedule-effect', 'adjusted-breakdowns', 'special-teams-phase', 'pass-direction']) await shot(`team2026-${id}`, panel(id));
  const side = page.locator('#pass-direction-side');
  if (await side.count()) {
    await side.selectOption({ index: 1 }).catch(() => {});
    await page.waitForTimeout(500);
    await shot('team2026-pass-direction-defense', panel('pass-direction'));
  }
  await shot('team2026-method-notes', page.locator('.panel-group', { hasText: 'Data shown is from FBS vs FBS games only' }));

  // CFB team-season 2025: the Week 9 coverage caveat on Passing Direction
  await go('/year/2025/team/194');
  await open(['pass-direction']);
  await shot('team2025-pass-direction', panel('pass-direction'));

  // games: story, WP lens (switched to Score-only), Non-garbage toggle, decision summary, EPA by quarter, final-score chip
  for (const [key, route] of [['cfbgame', '/game/401858540'], ['nflgame', '/nfl/game/401873080'], ['nflfirst', '/nfl/game/401772902']]) {
    await go(route);
    await open(['scoring-plays', 'game-story', 'team-stats', 'decision-summary']);
    await page.waitForTimeout(400);
    const chip = page.getByText(/^First \d+-\d+ final/);
    if (await chip.count()) await clipShot(`${key}-final-score-first`, chip, 220, 300);
    else log.misses.push(`${key}-final-score-first: no chip on ${route}`);
    if (key === 'nflfirst') continue;
    await shot(`${key}-game-story`, panel('game-story'));
    const naive = page.locator('label', { hasText: 'Score-only' });
    if (await naive.count()) {
      await naive.first().click().catch(() => {});
      await page.waitForTimeout(800);
      await clipShot(`${key}-wp-lens`, page.locator('[aria-label="Win probability lens"]'), 160, dev === 'desktop' ? 620 : 520);
    } else log.misses.push(`${key}-wp-lens: no Score-only lens on ${route}`);
    const ng = page.getByRole('button', { name: 'Non-garbage', exact: true });
    if (await ng.count()) {
      await ng.first().click().catch(() => {});
      await page.waitForTimeout(600);
      await clipShot(`${key}-non-garbage`, ng.first(), 60, dev === 'desktop' ? 760 : 1100);
    } else log.misses.push(`${key}-non-garbage: no Non-garbage toggle on ${route}`);
    await shot(`${key}-power-success`, page.locator('table', { hasText: 'Power Success Rate' }));
    await shot(`${key}-decision-summary`, panel('decision-summary'));
    await shot(`${key}-quarter-epa`, page.locator('.table-responsive', { has: page.locator('caption', { hasText: 'by quarter' }) }));
    await shot(`${key}-method-notes`, page.locator('#team-stats-panel h2 abbr'));
  }

  // leaderboard: a metric-help popover open
  await go('/year/2026/players/passing');
  const help = page.locator('.metric-help-btn');
  if (await help.count()) {
    await help.first().click().catch(() => {});
    await page.waitForTimeout(600);
    await shot('board-metric-help-popover', page.locator('.metric-help:popover-open'));
    await shot('board-metric-help-header', page.locator('table thead').first());
  } else log.misses.push('board-metric-help: no help button');

  writeFileSync(join(OUT, `proof-log-${dev}.json`), JSON.stringify(log, null, 2));
};
