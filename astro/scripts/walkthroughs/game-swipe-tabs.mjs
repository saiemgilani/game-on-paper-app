// Swipe tabs (flag game-swipe-tabs, NM-0238) on a CFB final at 375 px: Team Stats swiped left through Box Score ->
// Advanced -> Drives -> Special Teams and back once, then the player sections swiped from the away team to the home
// team. Phone only (the strips are hidden from 768 px up), so the desktop pass just loads the page. Touches are
// synthetic TouchEvents, the way the Intake Register's swipe was checked. The evidence build forces every 'preview'
// flag on. Throws when a swipe does not land, so a broken gesture fails the recording instead of filming nothing.
export default async (page, base) => {
  const phone = (page.viewportSize()?.width ?? 1280) < 768;
  if (phone) await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(base + '/game/401856682', { waitUntil: 'networkidle', timeout: 90_000 });
  if (!phone) return;
  if (!(await page.locator('#gp-tab-advanced').isVisible())) throw new Error('no phone tab strip: is game-phone-layout on?');

  // a finger drag of dx px over the surface, in 10 moves over ~160 ms, from the first point under its strip whose
  // element does not scroll sideways itself (the swipe leaves those to the table)
  const swipe = (surface, dx) => page.evaluate(async ([sel, dx]) => {
    const el = document.querySelector(sel);
    const strip = el.querySelector('.gp-tabs, .gp-teams').getBoundingClientRect();
    const x = innerWidth / 2 - dx / 2;
    const scrolls = (t) => {
      for (let n = t; n && n !== el; n = n.parentElement) {
        const ox = getComputedStyle(n).overflowX;
        if ((ox === 'auto' || ox === 'scroll') && n.scrollWidth > n.clientWidth) return true;
      }
      return false;
    };
    let target = null, y = strip.bottom + 12;
    for (; y < innerHeight - 20; y += 16) {
      const t = document.elementFromPoint(x, y);
      if (t && el.contains(t) && !scrolls(t)) { target = t; break; }
    }
    if (!target) throw new Error(`${sel}: no point to swipe from`);
    const touch = (cx) => new Touch({ identifier: 1, target, clientX: cx, clientY: y });
    const fire = (type, cx) => target.dispatchEvent(new TouchEvent(type, {
      bubbles: true, cancelable: true, touches: type === 'touchend' ? [] : [touch(cx)], changedTouches: [touch(cx)],
    }));
    fire('touchstart', x);
    for (let i = 1; i <= 10; i++) {
      await new Promise((ok) => setTimeout(ok, 16));
      fire('touchmove', x + (dx * i) / 10);
    }
    fire('touchend', x + dx);
  }, [surface, dx]);
  const expectState = async (attr, want) => {
    const got = await page.locator('[data-gp-phone]').getAttribute(attr);
    if (got !== want) throw new Error(`after the swipe ${attr} is ${got}, expected ${want}`);
  };

  await page.locator('#team-stats-panel').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  for (const [dx, tab] of [[-160, 'advanced'], [-160, 'drives'], [-160, 'st'], [160, 'drives']]) {
    await swipe('#team-stats', dx);
    await page.waitForTimeout(1200);
    await expectState('data-tab', tab);
  }
  await page.locator('#player-stats').scrollIntoViewIfNeeded();
  await page.waitForTimeout(1500);
  await swipe('#player-stats', -160);
  await page.waitForTimeout(2000);
  await expectState('data-team', 'home');
};
