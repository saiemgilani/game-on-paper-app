// The draft page and the reader's own board ('bball-draft-board'). The evidence build forces every 'preview' flag on. Read the 2025 class,
// put it in a new order by dragging, with the arrow keys and by typing a rank, reload (the order is still there), then start a board for
// the next draft.
export default async (page, base) => {
  const open = async (href) => { await page.goto(base + href, { waitUntil: 'networkidle', timeout: 90_000 }); };
  const board = page.locator('#draft-board'), ready = () => page.locator('#draft-board[data-ready]').waitFor();
  const names = () => board.locator('tbody th').allInnerTexts();
  const must = (ok, what) => { if (!ok) throw new Error(what); };
  await open('/mbb/draft?season=2025');
  await page.locator('#draft-class tr[data-pick="1"]').waitFor();
  await page.waitForTimeout(1500);
  await Promise.all([page.waitForURL(/view=board/), page.getByRole('link', { name: 'My board' }).click()]);
  await ready();
  const drafted = await names();
  // drag the fifth pick over the second
  const handle = board.locator('.handle').nth(4);
  await handle.evaluate((el) => window.scrollBy({ top: el.getBoundingClientRect().top - window.innerHeight / 2, behavior: 'instant' }));
  const from = await handle.boundingBox(), to = await board.locator('tbody tr').nth(1).boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2, to.y + 6, { steps: 20 });
  await page.waitForTimeout(500);
  await page.mouse.up();
  await page.waitForTimeout(700);
  must((await names())[1] === drafted[4], 'the drag did not land');
  await board.locator('.handle').first().focus();
  await page.keyboard.press('ArrowDown');
  await page.waitForTimeout(700);
  must((await names())[1] === drafted[0], 'the arrow key did not move the row');
  const tenth = (await names())[9];
  await board.locator('input.rank').nth(9).fill('1');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(700);
  must((await names())[0] === tenth, 'the typed rank did not move the row');
  const mine = (await names()).join();
  await page.reload({ waitUntil: 'networkidle' });
  await ready();
  must((await names()).join() === mine, 'the reload lost the order');
  await page.waitForTimeout(1000);
  await page.locator('#draft-reset').click();
  must((await names()).join() === drafted.join(), 'the draft order did not come back');
  await page.waitForTimeout(1000);
  await open('/mbb/draft?view=board');
  await ready();
  // before the next draft the board starts empty and is filled from a search
  if (await page.locator('#draft-add').count()) {
    for (const letters of ['jo', 'da', 'ma']) {
      await page.locator('#draft-add').fill(letters);
      await page.waitForTimeout(400);
      await board.locator('.found').first().click();
    }
    await page.locator('#draft-add').fill('Someone Abroad');
    await board.locator('.found.other').click();
    must((await names()).length === 4, 'four players were added');
    await page.waitForTimeout(1500);
  }
};
