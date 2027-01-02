# Research and scouting access rehearsal

Run from `astro/` with `node node_modules/vitest/vitest.mjs run test/researchAccess.synthetic.test.ts`. This simulates a joint Plus and Pro launch using request-local overrides. Checkout stays disabled. The cases describe conditional access, without changing the public feature registry or offering a subscription.

## What a reader would see

| League | Free example | Plus example when enabled | Scouting example |
| --- | --- | --- | --- |
| College football | Portal season totals and five teams by losses | Team portal totals and filters | Player-level portal board requires a Pro-family plan and portal add-on |
| NFL | Season Next Gen Stats boards | Valid individual weeks on those boards, subject to rights approval | Player props require a Pro-family entitlement and a separate feature switch |
| NBA and WNBA | Box plus-minus on the impact board | Current impact and lineup detail | Market panels require Pro-family access when enabled |
| Men's college basketball | Teams leaderboard | Impact board and lineup detail | Player profiles for all Pro plans, roster reports for Pro and Program |
| Women's college basketball | Teams leaderboard | Impact board and lineup detail | Staff workspace for Pro and Program when enabled |

The game finder, saved teams and personal game CSVs cover all six leagues when their respective switches are enabled. The football row limits depend on the board. Examples include five teaser rows, ten on selected talent and draft boards, and 25 on past-season stats boards. Avoid quoting one row limit for every league or promising all columns on free current-season boards.

- My teams keeps up to 40 distinct teams per league. Star sync keeps the newest 200 distinct players per supported basketball league.
- Personal game exports share 100 files per account per UTC day across leagues. Keep these separate from Pro file limits.
- Analyst includes ten PDFs a month. Pro removes that monthly PDF ceiling. The separate Pro file limit of 150 per day still applies.

## Men's college basketball walkthrough

1. With the feature off, confirm the scouting route is hidden even for Pro. With it enabled, Plus alone sees the pricing gate.
2. Open a synthetic player profile and PDF as Analyst. Check that the roster report and its PDF still require Pro or Program. Repeat as Agency.
3. Open the roster as Pro, then Program. Check portal access before and after adding the portal entitlement on each plan.
4. Review this proposed sentence alongside the pricing card before a coordinated release.

> Every Pro plan includes men's college basketball player profiles. Pro and Program include roster reports. The portal add-on covers both football and men's college basketball.

Keep separate decisions for publication, rights clearance and checkout. The offline cases do not establish hosted availability, data accuracy, payment delivery or [Play Finder capacity](play-finder-load-test.md).
