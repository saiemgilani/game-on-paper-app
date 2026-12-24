// Position rooms ('cfb-position-rooms'): every team's ranks by position, then the quarterback rooms.
export default async (page, base) => {
  await page.goto(base + '/rooms?season=2025', { waitUntil: 'networkidle', timeout: 90_000 });
  await page.waitForTimeout(2000);
  await Promise.all([page.waitForURL(/room=qb/), page.locator('#rooms-view').selectOption({ label: 'Quarterbacks' })]);
  await page.locator('#room-table').waitFor();
  await page.waitForTimeout(2000);
};
