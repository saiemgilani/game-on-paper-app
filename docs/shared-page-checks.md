# Shared page verification

The public glossary uses one canonical URL, `/glossary/`. Its NFL mirror has an NFL title, social title and heading. The about and pricing pages share the site's canonical URLs and use the current league's navigation. Keep preview routes out of the public smoke list until promotion.

1. Run `npm test -- siteMirrors glossaryBySport smokeChecks` in `astro/`. The render checks cover guest → authenticated admin → guest on both leagues. Only a real admin receives the administrative feedback form. A preview cookie alone does not grant access. Eligible subscribers use the separate account endpoint.
2. After deployment, check the public smoke job for both glossary routes. Open each as a guest, then as an authenticated administrator and again as a guest. Compare the document title, H1, home link, canonical URL, feedback availability and app version in the footer. Verify a fresh signed-in response from the new build before attributing a difference to caching. Never paste a viewer cookie into a ticket.
3. The glossary has a one-day fresh lifetime and one day of stale revalidation. A public copy can lag a deployment. If it is stale, verify the expected route and Worker version. With owner approval, purge only the `glossary` tag for the affected zone, then check both public URLs twice. Do not purge unrelated tags or the entire zone. If a guest receives an admin form, treat it as a cache isolation failure and inspect middleware and Worker bypass handling before any rollout.
4. On a phone, check landscape, zoom, 320 CSS pixels, tab order and the brand link's accessible name. A single responsive viewport must allow zoom. The decorative shield is silent, including the Plus variant.

The weekly glossary link check reports blocked destinations separately. A 403 does not establish a broken citation. Confirm redirects and the final article before replacing it.

## Basketball shot filters

Use `/preview/nba/game/401909088` and `/preview/wbb/game/401919954?garbage=out` with authorized preview access. The full charts are server-rendered. Scroll to the shot chart or navigate to its anchor, select a team, verify the URL includes `shot_team` and check that the team and players match the box. On a narrow screen, check both themes. The initial page should not load the filter island while the section is far below the viewport.
