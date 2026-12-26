# Search engines and the Plus pages

What a crawler gets from the pages Game on Paper Plus gates, and what to do on the day `gop-plus` turns `on`
(ACC-2026-0181). The gate itself is `isPlusGatedPage` and `plusTeaserPage` in
[`astro/src/utils/plus.ts`](../astro/src/utils/plus.ts), applied in [`astro/src/middleware.ts`](../astro/src/middleware.ts).

## What a crawler gets

A crawler is a reader without Plus. Nothing on the site looks at the user agent to choose what to show, so what Google
reads is what a visitor reads.

| Page | With `plus-teasers` on | In the sitemap |
| --- | --- | --- |
| Plus team boards, all-time player boards, the team and special teams leaders, Usage and Form (this season, default view) | 200: the first five rows and the Plus card | Yes, each with its own flag |
| The rankings views and the coaches' seasons view (`?view=`) | 200: the first five rows and the Plus card | No: the free page each belongs to is listed instead |
| Usage and Form for an earlier season or another view | 302 to the default view | No |
| Season Search, the game and team season finders, the live games page, builder charts of Plus stats, Next Gen Stats weeks, basketball Plus pages without a teaser | 302 to `/pricing#plus` | No |
| `/plus/**` | 302 to `/pricing#plus`; `/plus/api/**` answers 401 | No |
| `/account`, `/billing/**`, the sign-in pages | A sign-in form or a redirect, with `X-Robots-Tag: noindex` | No |
| `/pricing` | 200 with its own description; each league's copy names it as the canonical | Yes, once Plus or Pro is on sale |
| Free pages with a locked Plus section (player, compare, game) | 200, the section replaced by its card | Yes, as before |

- **Markup.** A teaser says `isAccessibleForFree: false` and names the card's block as the part held back
  (`plusTeaserJsonLd`). It is typed `Dataset` and `CreativeWork`, because
  [Google's paywalled content guide](https://developers.google.com/search/docs/appearance/structured-data/paywalled-content)
  lists the types it reads and `Dataset` is not one of them.
- **Free pages with a locked section stay marked free.** The page and the data its markup describes are open; the card is
  an addition. Marking the whole page as paid would understate it.
- **Nothing is hidden in the page.** The rows held back are never sent, so there is no text in the source that a reader
  can't see.

`astro/test/sitemapPlus.test.ts` renders the sitemap with every flag on and fails when a gated page is listed that a
crawler would be redirected from. `astro/test/plusTeasers.render.test.ts` covers the teasers.

## Before the launch

1. In Search Console, export clicks, impressions and position for the last 28 days for the gated boards that are public
   today: `/year/*/teams/{drive-efficiency,deserved-wins,position-defense}`, `/all-time/players/*` and
   `/search/seasons`, and the same paths under `/nfl` where they exist. The export can't be made later, so do it first.
   After the launch the boards show five rows and `/search/seasons` redirects to `/pricing#plus`, so some places will be lost.
2. Read the list of gated pages in `plusGatedPageNames` once more. Anything that brings in many readers and few
   subscribers is a candidate to stay free. That is the owner's choice.

## The launch pull request

1. Turn `plus-teasers` `on` in the same change as `gop-plus`, never after it. With `gop-plus` alone every gated board
   redirects and leaves the sitemap, and the pages have to earn their place again.
2. Set `PLUS_ON_SALE_SINCE` in `utils/plus.ts` to the launch day. Finished seasons' boards carry a `lastmod` from years
   ago so crawlers leave them alone; this date tells them those boards changed. A test fails if it is missing.

## After the deploy

1. When the rollout reaches 100%, purge the page cache once: the `purge-game-cache` workflow with `tags=league-flip`,
   which clears every cached page (NM-0071). Free pages cached before the flip lack the Plus links.
2. Open one teaser of each kind in Google's [Rich Results Test](https://search.google.com/test/rich-results): the five
   rows are in the rendered page and the markup has no error. Do the same for `/pricing`.
3. Resubmit `https://gameonpaper.com/sitemap-index.xml` in Search Console, and request indexing for `/pricing` and the
   current season's Plus boards.
4. Compare with the baseline after 2, 4 and 8 weeks. Look for gated boards reported as "Soft 404", "Page with redirect"
   or "Crawled, currently not indexed", and for a manual action on structured data.

If a board loses most of its clicks and brings no subscribers, the smallest change is to raise `PLUS_TEASER_ROWS` or
take that board out of Plus.

## Rolling back

Set both flags back to `preview`, set `PLUS_ON_SALE_SINCE` to `null` and purge the same way: cached pages link to `/pricing`, which is a 404 again.
Resubmit the sitemap index so the full boards are read again.
