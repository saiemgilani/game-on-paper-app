# Design conventions

See the [maintenance guide](README.md) for setup, test commands and captured data.

Why this file exists: between 2026-09-05 and 2026-09-15 the site's design owner
([@akeaswaran](https://github.com/akeaswaran)) reworked most of the features added in
PRs #218–#256, because they did not match the existing site. Almost none of those
reworks were taste calls — they were *a convention already in the tree that the new
code did not use*. This file is that set of conventions, each with the commit or review
comment it comes from, so the next change matches on the first try instead of the third.

The rule underneath all of it: **match the existing site.** Never introduce a new font,
colour, spacing scale, table format, or component when one already exists. When unsure,
open the closest existing page and copy its pattern.

---

## 1. Sources of truth — read these before styling anything

There is no Tailwind config. The site is **Bootstrap 5
(vendored as static CSS) + a small set of hand-written app classes**. The truth lives in:

| File | What it owns |
|---|---|
| `astro/public/assets/css/gop-tokens.css` | the **design tokens** (`--gop-*`): the shared colors, the font stack and the base sizes, light and dark. Write `var(--gop-…)`, never the value. No page links it: each sheet starts with a copy of the tokens it reads, and `test/designTokens.test.ts` holds the copies equal |
| `astro/public/assets/css/base.css` | `@font-face` for Chivo + Fira Mono, `body { font-size: .875rem }`, `header { font-size: 1rem }`, sidebar/feather |
| `astro/public/assets/css/index.css` | the Chivo fallback faces, scoreboard/index styling |
| `astro/public/assets/css/nav-header.css` | `.numeral` (table number font), the **`hulk-*` colour ramp** (`hulk-bg-level-0..9`, `hulk-bg-green`, `hulk-bg-purple`, `hulk-text-level-*`), nav header |
| `astro/public/assets/css/dark-index.css`, `dark-game.css` | the dark-mode halves, under `prefers-color-scheme` |
| `astro/public/assets/css/sticky-table.css`, `championship.css`, `favorite.css` | sticky table columns, championship/favourite accents |
| `astro/public/assets/css/bootstrap*.css` | vendored Bootstrap 5. **Never edit.** Its utility classes are the spacing/layout vocabulary |
| `astro/src/layouts/GenericPage.astro` | the page shell: Header, Footer, Scripts, breadcrumbs, JSON-LD, `heading` (visually-hidden h1) |
| `astro/src/layouts/ContentPage.astro` | prose/content pages |
| `astro/src/layouts/panel/GenericPanel.astro`, `panel/TeamPanel.astro` | the collapsible `[show/hide]` panel — the game page's only container |
| `astro/src/layouts/FilterGroup.astro` | the filter/toggle pill row |
| `astro/src/components/DarkModeLogos.astro` | dark-mode + override logo swapping |
| `astro/src/components/SiteIcons.astro` | the `<head>`'s favicon, home-screen icon and `site.webmanifest` links; every page shell renders it, and a new shell should too |
| `astro/src/components/Header.astro`, `Footer.astro`, `NavScroller.astro` | nav, footer, in-page section nav |
| `astro/src/components/dropdowns/*.svelte` | the metric-switch dropdown pattern |
| `astro/src/utils/misc.ts` | `cleanField`, `cleanAbbreviation`, `cleanName`, `cleanLocation`, `cleanNickname`, `roundNumber`, `generateMarginalString`, `generateColorRampValue`, `generateTeamMetricTitle` |
| `astro/src/utils/constants.ts` | `MEME_LIST`, `MEME_STRING_LIST`, `SPECIAL_IMAGES`, `SPECIAL_IMAGES_DARK`, `NETWORK_MAPPINGS`, season constants |
| `astro/src/utils/playShade.ts` | play-row shading (`table-danger` / `table-success` / `table-warning`) |
| `astro/src/features/flags/states/` | the owner modules — every new thing ships through here (§9) |
| `astro/src/pages/glossary.astro` + `astro/src/components/glossary/*` | where metric explanations go instead of new pages (a page per term is in preview only, `'glossary-term-pages'`: it repeats the entry, and a term with a file in `astro/src/static/glossary-terms/` adds its long text and a benchmark table) |

Reference pages to match, by surface:

| Building a… | Match this |
|---|---|
| game page section | `astro/src/components/game/metrics/TraditionalTeamStats.astro` (table), `PaperIndex.astro` (panel + subtitle) |
| play table | `astro/src/components/game/plays/PlaysTable.astro` + `PlayRow.astro` |
| leaderboard / ranked table | `astro/src/components/leaderboards/CoachLeaderboardTable.astro`, and the team leaderboards |
| team / season page | `astro/src/components/team/**`, `astro/src/layouts/panel/TeamPanel.astro` |
| schedule / scoreboard | `astro/src/components/schedule/SchedulePage.astro` |
| static content page | `astro/src/pages/data-sources.astro` (post-`6e6c422d` form), `glossary.astro` |
| NBA player dashboard | `/nba/players/1629008` (preview), built beside the football player page's header card and panels |
| NBA team page | `/nba/team/1610612751` (preview), the player dashboard's header card over a team, with the roster table on sticky-table.css and `?sort=` headers (the coach leaderboard's pattern) |
| NBA scatter | `/nba/scatter` (preview), a Svelte island around the copied d3 scatter (svg + canvas faces), Bootstrap selects and button groups for its controls |
| NBA leaders | `/nba/leaders` (preview), a Svelte island of window and board button groups over one table with two tbody groups (Nets further down), .numeral cells |

The NBA scatter's `.nba-scatter { isolation: isolate }` rule (nba.css) and inline `z-index: -1` exist because the bundled Bootstrap 5.0.2 has no z-index or isolation utilities.

`PERCENTILE_FEATURE_PROPOSAL.md` at the repo root is an outside contributor's feature
proposal, not design guidance — it is a precedent for *proposing before building*, nothing more.

---

## 2. Typography

- **Two fonts. That is the whole set.** `Chivo` (400 regular, 700 bold) for everything;
  `Fira Mono` (500) only as the fallback in the stack. Both are self-hosted from
  `astro/public/assets/fonts/`. Adding a font — or a Google Fonts `<link>` — is a
  regression. *Why: the stack is one token (`--gop-font-sans`) and the files are vendored.*
- **Do not set font sizes by hand.** `body` is `.875rem`, `header` is `1rem`. Headings use
  Bootstrap's `fs-*` / `h1`–`h6`; small print uses `text-small` and `text-muted`.
  *`895b0d74` "header: return to consistent font size" added `header { font-size: 1rem !important }`
  back to `base.css` after a change had let the header inherit the body size.*
- **Numbers in tables get `class="numeral"`.** That class exists to switch the font for
  numerals only (`nav-header.css:69`). New numeric `<td>`s carry it; some older cells
  (`MatchupView.astro`) still do not, and that is debt to pay when touching them, not a
  pattern to copy.

## 3. Colour

- **Good/bad is green → purple, never green → red.** This is the site's strongest
  convention and the one most often broken by new code.
  - `generateColorRampValue()` (`utils/misc.ts`) returns `hulk-bg-level-0..9`; level 9 is
    green `#34C759`, level 0 is purple `#AF52DE`, levels 4–5 return `null` (no shading).
  - Akshay on #224: *"would rather use green and purple instead of green/red. we are already
    using those colors to mean good/bad"*; on #228: *"Should use green/purple instead of
    green/red to match site conventions"*; on #222 (`RecentForm.astro`): *"these should use
    green/purple to represent good/bad to match site style"*.
- **The one place red is correct is play-row shading**, and it is not a metric judgement:
  `utils/playShade.ts` — yellow = penalty, red = possession lost, green = score. Use the
  shared helper, do not re-derive it (see the football routing note in §9).
- Otherwise use Bootstrap's semantic classes (`text-muted`, `text-success`, `text-danger`,
  `badge bg-danger`) as the existing components use them. **No hex literals in components.**

## 4. Spacing and layout

- Spacing is **Bootstrap utilities only** (`mb-3`, `mb-md-3`, `gap-1`, `gap-2`, `me-2`, `px-md-4`,
  `p-2`). No inline `margin`/`padding`, no new spacing class.
- **Check the responsive infix is real.** `9f70f26c` "game: fix unknown margin class" replaced
  `mb-xs-3` with `mb-3` in the retired game page — Bootstrap has **no `xs` infix**, so
  `mb-xs-3` was dead markup that silently applied no margin.
- **Panels need `mb-md-3`.** Akshay on #224: *"Needs a `mb-md-3` to add margin on smaller screen
  sizes"* — `PaperIndex.astro` now renders `<Panel … class="mb-md-3">`. Read the infix
  literally: Bootstrap's `md-` utilities apply from the `md` breakpoint (≥768px) **up**, so
  `mb-md-3` spaces stacked panels on tablets and desktops; if a phone layout is the one
  missing its gap, that is `mb-3` (next bullet), not a bigger infix.
- **Don't stack redundant responsive margins.** #222 on `RecentForm.astro`: *"Think this just
  needs `mb-3` on mobile, too much whitespace if both are added"*.
- **Vertically align a logo with its text.** Flagged three separate times: #228 *"All of these
  elements are not vertically aligned"*, #222 *"also: the image and text are not properly
  vertically aligned"* and *"Need image/text alignment"*. The working pattern is a flex row
  (`d-flex align-items-center`) or the `img … me-2` + text inline pattern from
  `CoachLeaderboardTable.astro`.
- Mobile-first: real narrow viewports, not scaled desktop. `72cf38e6` "game: only invoke tap
  target height on xs screens" and `c1c106bb` "remove min height for button" both walked back
  tap-target CSS that applied too broadly.

## 5. Components — use the existing one

| Don't build / don't use | Use instead | Evidence |
|---|---|---|
| a Bootstrap **card** on the game page | `GenericPanel` / `Panel` section | #224: *"I don't think this needs to be a card on the game page because we don't use cards at all there. This can just be another GenericPanel section"* |
| `btn-group btn-group-sm` for a filter row | `layouts/FilterGroup.astro` (`d-flex … flex-wrap gap-1`, buttons each `btn btn-sm btn-outline-secondary`) | `c98c9740` "playfilters: match existing standard", `44b98fb4` "situational: match existing standards for tables" |
| a raw `<img>` for a team logo | `DarkModeLogos.astro` (+ `teamLogoUrl`), which also applies `SPECIAL_IMAGES` / `SPECIAL_IMAGES_DARK` overrides | #228: *"This does not handle dark mode images or our flagged image replacements at all"*; #224: *"This doesn't handle the dark mode images or our overrides"*, *"No dark mode support here either"* |
| printing `row.team` / `row.coach` / a location raw | `cleanField(row, field)`, `cleanAbbreviation`, `cleanName`, `cleanLocation`, `cleanNickname` | #228: *"this does not use our cleanLocation function"*; #222: *"it should be subject to our `cleanField` code"*, *"same as above re: cleaning of team abbreviations"*; `a0a15688` |
| a team **name** where the table shows a logo | the logo (dark-mode aware), to match the other tables | #224: *"This needs to be the team logo (accounting for dark mode/overrides) instead to match the other tables"* |
| a long page-anchor list to switch a dimension | the leaderboards' **dropdown** (`components/dropdowns/*.svelte`) | #228: *"A better approach may be to switch polls based on a dropdown (like on the leaderboards)"* and the same for conferences |
| a **new page** for metric explanations | add entries to `glossary.astro` / `components/glossary/*` | #226: *"I would also rather add all of these answers to the glossary rather than building a separate page"* |
| a one-off `extraClass` prop | the `class` prop, aliased to `className` (Astro convention) | #224 on `GenericPanel.astro`: *"where is this extra class coming from? just `class` seems to be enough here"* |
| a bespoke icon set / legend | keep the marker set minimal — only the explosive-play mark survived | `393e6845` "plays: as discussed, keep only explosive play marker", `3025307a`, `5344e605` (legend row deleted from `PlaysTable.astro`) |
| a helper under `src/lib/` | `src/utils/` (shared logic) or `src/resources/` (data access) | `b07e8632` "utils: move a few things around to match project norms" — moved `lib/telemetry`→`utils/telemetry`, `lib/manifest`→`utils/manifest`, `lib/adminAuth`→`resources/admin` |
| game-page logic that other consumers want | a method in `sportsdataverse-py`, called from `python/` | #221: *"I feel like the right place for this logic is in SDV-py so that other consumers can take advantage… We should just be able to run a method from SDV-py"* (twice, on `drive_summary.py` and `situational_stats.py`) |

Also: **Svelte only for real interactivity.** Astro components are the default; the tree's
Svelte islands are the dropdowns, `LocalDate`, and the ported box scores
(`bdd58257` "game: port binion box score to svelte and rig"). Don't reach for `is:inline`
without a reason — #225: *"does this need to be marked as is:inline?"*

## 6. Dark mode

Dark mode is `prefers-color-scheme`, served by `dark-index.css` / `dark-game.css`. Two things
break in it and both were caught in review, not by the author:

1. **Logos.** ESPN's default logo art is unreadable on dark. Always go through
   `DarkModeLogos.astro` — it emits `img.team-logo-<id> { content: url(<dark path>) }` plus the
   `SPECIAL_IMAGES_DARK` overrides. (`eb7c1135` "fix some dark mode images",
   `29d3da16` "darkmodelogos: don't look them up for NFL", `249` for the NFL abbreviation path.)
2. **Any colour you wrote by hand.** If it is not a Bootstrap semantic class or a `hulk-*`
   ramp class, it has no dark half. A `--gop-*` token does not change in dark mode either:
   `var(--gop-ramp-9)` needs a dark rule with `var(--gop-dark-ramp-9)`.

Dark mode must be **emulated**, never faked by toggling a class — see §10.

## 7. Tables and numbers

- **Alignment:** team/coach name column **left** (`text-left text-nowrap`); everything else
  **centered**; a trailing numeric column may be `text-right`. #228: *"these columns should all
  be centered, except for the team name"*, *"This column should be centered"*, *"This should be
  left justified to match our existing style on the team leaderboards"*.
- **Bolding is per-column, not per-row.** The coach/primary name is `<strong>`; a team-name cell
  inside a link is **not**. `066deb43` "hotfix(leaderboards): align bolding" removed the
  `<strong>` from the team cell that the coach cell legitimately has.
- **A secondary metric is its own indented row, not a stacked span in the value cell.** Both
  `44b98fb4` and `e0834ce3` replaced
  ```astro
  <td class="numeral">{rows[i].value}
      <span class="text-muted text-small" style="display: block;">{roundNumber(rows[i].epa, 2, 2)} EPA</span>
  </td>
  ```
  with a following `<tr>` whose label cell is `&emsp;&emsp;EPA` and whose value cells hold the
  bare number. *Why: it keeps one number per cell so columns line up across every table.*
- **Numbers go through `roundNumber(value, power10, fixed)`** (and `generateMarginalString` for
  signed margins) — never `toFixed` inline. `07fb5030` "constants: fix rounding issues in nfl";
  #243 fixed `roundNumber` for zero decimal places.
- **Percentages render as percentages.** #224: *"This should be a %"*.
- **Small screens get the abbreviation**, not the full name. #228: *"This should also use the
  team abbreviation instead of the name if on the smaller screen sizes"*; and use the
  conference abbreviations the chart builder already uses.
- `sticky-table.css` / `5d7cd5d9` "sticky column for team name in team list" — long tables keep
  the name column sticky.
- **Table headers must match the body cell order.** `5344e605` / `3025307a` reordered
  `PlayRow.astro` cells to the canonical `Time · Offense · Play Description · EPA · WP% · WPA`
  and updated `PlaysTable.astro`'s `<thead>` in the same commit.

## 8. Copy tone

Akshay rewrote copy more often than markup. The voice is **short, plain, and non-redundant**.

- **Use the site's canonical metric names.** #224, four comments in a row: *"This needs to be
  `Explosive Play Rate` to match existing convention"*, *"This needs to be Success Rate to match
  existing convention"*, *"Opportunity Conversion Rate"*, *"Havoc Rate"*. `generateTeamMetricTitle`
  and `SDV_BASE_METRIC_TITLES` in `utils/constants.ts` are the register.
- **Delete anything the UI already says.** #228: *"This is already implied by the link and thus
  needs to be removed"*, *"Noting the week is unnecessary when it's at the top of the page"*,
  *"This part of the caption is not needed"*, *"Conference name is not necessary if only one is
  selected"*, *"I think we can safely ditch the poll name given the dropdown"*. #223, twice:
  *"This is duplicating information because these plays are already in their own sections"*,
  *"Yeah this is all duplicated information that is already exposed on the page."*
- **No explanatory essay where a sentence works.** The clearest single example is
  `01cf4514`, whose message is literally **"penalty breakdown: remove claudism"**:

  ```diff
  - Accepted penalties only. A flag on a kick counts as special teams whichever side it fell on;
  - otherwise the unit is whether the penalised team had the ball.
  + Accepted penalties only. Flags on kicks count as special teams, regardless of if the penalized
  + team was offense or defense.
  ```

  Same class, `4bfaa7e8` "PGWE: fix copy" on `PaperIndex.astro`:

  ```diff
  - Who {completed ? "won" : "is winning"} this game on paper: efficiency, explosiveness,
  - finishing drives, field position, havoc, and turnovers — each in its advanced-box form,
  - weighted by how much it decides real games.
  + AKA post-game win expectancy. Inspired by <a href="…">Bill Connelly</a>'s SP+ PGWE models.
  ```

  and `6e6c422d` on `data-sources.astro`, which cut the subtitle to *"Data sources, freshness,
  and limitations"* and deleted the duplicated FAQ block outright (the page still spells it
  "souces" [sic] — a live typo on `data-sources.astro`, unflagged, owed a fix).
  *Tells: em-dash-joined enumerations, hedged sub-clauses ("whichever side it fell on"), British
  spelling ("penalised"), and a sentence that restates the heading. Prefer naming the prior art.*
- **Punctuation:** colons, not dashes — #226: *"use colons instead of dashes"*. No interpunct/dot
  separators — #222: *"replace dot with 'by'"*, *"Use slashes or dashes instead of the dots"*,
  *"Use a dash here instead of a dot"*; #228: *"the dot does not match the rest of our standards"*.
  Titles take a parenthetical: `44b98fb4` changed *"Situational by period"* → *"Situational (by period)"*.
- **Watch for missing whitespace around `<a>` tags** in rendered prose — #226 flagged exactly that.
- **`cleanField`'s lowercase easter egg is intentional.** `MEME_LIST = [61]` and
  `MEME_STRING_LIST = ["Georgia Bulldogs"]` render that team's name lowercase; `a0a15688` had to
  add `formatCoachString` to a brand-new table because it printed `row.coach` directly. Route
  team- and coach-derived strings through the helpers and you get this for free.
- **Structure:** a new footer sentence is its own `<p>` (#228), a new page needs a nav-header link
  (#228 *"We need to add links to these in the nav header"*, `60f17b96` "data: fix spacing + add
  link to header"), a subtitle belongs under the card title (#222), and static content pages set
  `export const prerender = true` (#226).
- **Changelog entries only when the UI is public.** #221: *"This changelog is unnecessary until we
  actually build the UI for all of these views"*; `9ccb96d6` "changelog: remove feature that is
  still behind a feature flag".

---

## 9. Everything that is not a bug fix ships behind a preview flag

**Rule: if the change is not a fix to already-public behaviour, it lands gated.** New pages, new
features, new sections, restyles of public surfaces, new data surfaces — all `'preview'` first.
Only a fix to behaviour the public already sees lands unflagged.

*Why: preview is how the design owner reviews on production data. An ungated new surface makes
the review and the launch the same event, which is exactly what produced the #218–#256 rework pile.*

### The mechanism

Add the declaration in the appropriate [owner module](../astro/src/features/flags/README.md).
Keep its description immediately above the quoted key. The registry combines
the modules into `FLAGS` and rejects duplicate keys.

- **In a component or page:** `isFeatureEnabled('my-flag', Astro.locals) && <NewThing />`.
- **For a whole URL namespace:** gate once in `astro/src/middleware.ts`, which rewrites to `/404`
  for a viewer without the cookie — the pattern `nfl` and `coaches` use. `astro/src/utils/coaches.ts`
  `isCoachBoardPath` is how a namespace declares its paths. A gate, not a route rewrite: the URL
  and the page file stay one-to-one.
- **Existing examples to copy:** `'nfl'` (the whole `pages/nfl/**` tree, the header league switch,
  the sitemap's `/nfl` URLs — PR #238), `'coaches'` (`/coaches/*`, `/year/N/coaches/*` and the `/nfl` twins —
  PR #258), `'scoreboard-compact'`.
- **Sitemap and nav must respect the flag too** — both `nfl` and `coaches` exclude their URLs while
  gated (PRs #255, #258).
- **Every `'preview'` flag has an evidence entry** in `astro/src/features/flags/evidence/`: its sample
  pages (real ids), the Data API tables it reads as `<schema>/<table>`, other sources, gates and the
  flags it needs on too. The flagged part's outermost element carries `data-flag="<flag>"`, rendered
  only with the flag on, so the flag-off page is unchanged. `test/flagEvidence.test.ts` fails a
  preview flag without an entry or a root, and an entry left behind once its flag goes `'on'`.

### Minting a preview view (`astro/src/utils/preview.ts`)

| Route in | How |
|---|---|
| Own browser | `/admin` → the **`Preview: …`** toggle button (`POST /admin/api/preview`) sets the `gop_preview` cookie, TTL `PREVIEW_TTL_S` = 30 days |
| Anyone else, no login | `/admin` → **`Copy preview link`** (`POST /admin/api/preview-link`) mints `?preview_key=<signed token>`, valid `PREVIEW_LINK_TTL_S` = 14 days. One click on any browser sets the 30-day cookie |
| Guaranteed render | the link lands on **`/preview/<path>`** (`PREVIEW_PATH_PREFIX`), which is never cached. A clean URL can be served from a Workers Caching HIT, which never runs middleware and so ignores the cookie |

**Whose view it is.** The amber badge at the bottom left opens a switcher (`components/PreviewBar.astro`,
`utils/viewAs.ts`): browse as a free visitor, a Plus user, a Pro user or an admin, with today's menu or with every
preview page in it. The choice stays while you click through `/preview/`. A link can carry it:
`/preview/?view_as=plus&view_menu=open` (`view_as=off` ends it). A preview link alone opens the free view, an admin
sign-in adds Plus and admin, and the owner's adds Pro. It fills the same `Astro.locals` a real viewer's session fills,
so a lock that asks `isFeatureEnabled`, `hasPlusView` or `isPlusGatedPage` follows it, and one that reads the
`gop_pro` cookie or `FLAGS` itself does not. Nothing is saved, bought or downloaded as Free, Plus or Pro.

Both tokens are HMAC'd with the `ADMIN_PASS` secret. `withPreviewCacheGuard` in `middleware.ts`
forces every preview response uncacheable — a preview variant in Workers Caching would be served
to everyone (the bug reviewed on #213).

### Promoting to public

Promotion is a **separate, reviewed one-line commit**: `'preview'` → `'on'` in `FLAGS`, plus deleting
the flag's entry in the corresponding evidence file, nothing else. `features.ts` says it in the file: *"Ship a feature as 'preview', eyeball it on production
data via the admin panel's Preview toggle, then PROMOTE it with a one-line 'preview' -> 'on'
change -- promotion stays a reviewed commit."* **Akshay and Saiem decide when a flag flips**; the
author's job is to hand them a preview link. Before removing an old implementation,
check every caller, including pregame sections and admin overrides.

### Which football page to check

[GameRoute](../astro/src/components/routes/GameRoute.astro) chooses the view for both CFB and NFL.
It renders [GamePage](../astro/src/components/game/GamePage.astro) for a renderable live or
finished game. [PreGamePage](../astro/src/components/game/PreGamePage.astro) renders Game Essentials, Players
to Watch and Recent Form where the inputs are available. Both views link real competitors
to their team pages and keep unresolved slots as plain text.

The retired `game-links`, `game-page-v2` and `team-record-splits` switches no longer accept
admin overrides. The season team Record panel still requires both home and away schedule rows.
Revert the retirement commit if the overrides need to return.

Check the affected game state in both leagues. When a section is gated, verify the public view
as well as the preview. The PR evidence workflow enables preview flags for both revisions.

---

## 10. How to self-check before opening a PR

1. **Read this file and the §1 files you are about to touch.** Then open the §1 reference page for
   your surface, in the browser, and put your work beside it.
2. **`git log --author=akeaswaran --since=<3 months ago> -- astro/`** — recent corrections are the
   freshest statement of the conventions, and several post-date this file.
3. **Run the [local checks](README.md#local-verification)** for the parts of the app you changed.
4. **Shoot the four-shot matrix** — {desktop 1280×800, mobile 390×844} × {light, dark}:
   ```bash
   cd astro && BASE=https://gameonpaper.com npm run visual-check -- <routes…>
   ```
   `astro/scripts/visual-check.mjs`. Dark mode must be **emulated** (`prefers-color-scheme`), not a
   class toggle; mobile must be a real narrow viewport. Shoot a `/nfl` route together with its `cfb`
   twin — they share components. See the repo `CLAUDE.md` for the full recipe.
5. **Check the flag** (§9): is this a bug fix to public behaviour? If not, it is `'preview'`, and
   the PR includes the preview link you minted. For a public fix, verify the affected route with preview flags off.
6. **Let `.github/workflows/pr-evidence.yml` post the evidence** — the four screenshots plus a
   base-vs-head Lighthouse comparison, in one PR comment. Never paste numbers it didn't measure.
   Run it locally with `astro/scripts/lighthouse-compare.mjs`.
7. **A CSS change that must not show** (a token, a cleanup) is proved with `npm run style-dump`: the computed colors
   and fonts of every element before and after, byte for byte the same (`astro/scripts/style-dump.mjs`). Name routes that
   link the sheets you changed: a title game for `championship.css`, say.

## 11. The review checklist Akshay applies

Read your own diff against this list before he has to.

- [ ] Every logo goes through `DarkModeLogos` — dark mode **and** `SPECIAL_IMAGES` overrides.
- [ ] Every team/coach/location string goes through `cleanField` / `cleanAbbreviation` / `cleanLocation` / `cleanName`.
- [ ] Good/bad shading is **green → purple** (`generateColorRampValue` → `hulk-bg-level-*`), never green/red.
- [ ] Table alignment: name left, the rest centered. Bolding matches the column, not the row.
- [ ] One number per cell; a secondary metric is its own indented row. All numbers via `roundNumber`. Percentages show `%`.
- [ ] `<thead>` order matches the body cells.
- [ ] Logo and text are vertically aligned.
- [ ] Panels, not cards, on the game page; `mb-md-3` spaces stacked panels from `md` (≥768px) up, `mb-3` if the phone layout needs the gap; no stacked redundant margins.
- [ ] Filter pills use `FilterGroup`, buttons `btn btn-sm btn-outline-secondary`.
- [ ] Responsive infixes are real Bootstrap (`sm`/`md`/`lg`/`xl`, **never `xs`**).
- [ ] Small screens show abbreviations, not full names.
- [ ] Dimension switching is a dropdown, like the leaderboards.
- [ ] No new font, no hex literal, no inline margin/padding, no new spacing class. (Shared colors are `--gop-*` tokens. `test/designLint.test.ts` fails on most new ones; named colors and font shorthands are for the reader, and chart code and team colors are exempt.)
- [ ] Copy: canonical metric names; nothing the UI already says; colons not dashes; no dot separators; no em-dash essay.
- [ ] Metric explanations went to the glossary, not a new page. Static pages set `prerender = true`.
- [ ] New page is linked from the nav header; a new footer sentence is its own `<p>`.
- [ ] Changelog entry only if the UI is public.
- [ ] Shared/reusable logic lives in `src/utils/` (or `sportsdataverse-py` for processor logic), not `src/lib/` and not duplicated.
- [ ] Not a public bug fix → behind a `'preview'` flag, with a preview link in the PR. Public fix → verify the public view in each affected league.
- [ ] The four screenshots and the Lighthouse comparison are on the PR.
