# Compare route access

Sign in with a named owner account. Open [Admin with preview flags](/admin?admin_view=preview) and choose **Route access**. The preview flag is `admin-access`. Reviewers, shared logins, service credentials and ordinary preview sessions do not qualify.

Choose a plan and any Portal or Dossier add-ons, then apply. Search by route or product. The selected plan appears beside the route. Open a read-only preview and switch plans to compare the same page. Live uses deployed public flags. Preview includes the site's preview flags. Preview + Plus launched also applies the launch rule for basketball depth.

The comparison shows representative inputs to the site’s subscription gates. A plan can pass the gate and still get no page when data is missing. An open game may include paid panels. Hover a column for the decision, or select a plan and see its explanation beside the preview. A missing release, a download limit, a saved board or an entitlement’s expiry cannot be established from this view.

The server accepts only fixed page examples. Never add authentication, billing, mutations, account-specific actions or downloads to the render list. Use policy-only entries for those cases. The response is private and sandboxed with scripts and form submissions disabled. Charts that require hydration need a separate test-customer check. No customer identity is selected, no cookie is minted for a tier and the choice lasts only for the current URL.

## Release check

1. Open the public glossary and a Plus-only page as Guest. Compare Game Finder as Guest and Plus in preview.
2. Compare Agency with Program on teams and PFF reports. Check Portal and Dossier grants independently.
3. Confirm the selected page does not inherit the owner's toolbar, saved account, custom flags or Plus access.
4. Verify a reviewer cannot open either the matrix or a previously copied preview URL. A screenshot of the login page cannot satisfy this check.

## Automated review

The PR comparison runner isolates the owner evidence route, `/admin/access?admin_view=preview`, with `scripts/walkthroughs/admin-access.mjs`. It generates a temporary local owner in the isolated preview manifests, authenticates through the login endpoint on loopback, and checks the Plus glossary snapshot. A production login redirect still requires a named owner to do the checks above. Snapshots keep scripts disabled and may use fallback fonts because the sandbox has an opaque origin.

For `--mode e2e` or `--mode both`, the comparison runner uses Playwright to launch a fresh local browser for each owner measurement and connects Lighthouse to it. Install the same Playwright and Lighthouse tools as the evidence job. Only a successful navigation to the matrix counts. The temporary admin cookie stays in the local browser profile and is scoped to `/admin`. The profile is discarded after each measurement.

## Football board checks

From `astro`, run `npx vitest run test/adminAccess.test.ts test/adminAccessSources.test.ts test/plusCacheRules.test.ts test/pwa.test.ts`. The matrix covers six plans, three surfaces and four add-on combinations. The owner walkthrough checks the rendered plan columns in both leagues. It verifies the program board response for Guest, Plus, Pro and Guest again, then opens the glossary in the recorded frame.

Use a named owner to compare the following views with preview flags. Repeat with the launch setting. On live, confirm that any unreleased route shows **Off**.

| View | Guest | Plus and Pro plans |
| --- | --- | --- |
| Teams or special teams, 2025 | Open | Open |
| Teams or special teams, all seasons | Teaser | Open |
| Programs or franchises | Teaser | Open |
| Coach careers or 2025 coaches | Open | Open |
| Coach seasons, all years | Teaser | Open |

Choose **Preview + Plus launched** on the two college player examples. The page is open for all plans. Verify that Guest sees the subscription card without WAR values and a subscriber sees the Value section. In preview before launch, the section is available without a subscription when the flag is enabled.

Open a populated board in the frame and switch from Guest to Plus, Pro and back to Guest. Check that the guest response contains only teaser rows for the paid views. Check both the response body and the visible rows. Verify the snapshot response is private, has no session cookie or offline-final marker, and cannot be opened in a clean guest session. A missing document needs a separate data check.

## Checking a launch

As a named owner, open the [preview matrix](https://gameonpaper.com/admin/access?admin_view=preview) and select **Check report sources**. Only this opt-in GET or the private access-sources endpoint runs the fixed checks. Neither returns report contents. Source checks are independent of the simulated plan. A successful check alone cannot establish that a page renders or that we can redistribute data.

| Source | What to verify |
| --- | --- |
| Brooklyn cap sheet | For **Not configured**, check the read-only token binding. For **Missing**, check the team key in the release. **Fallback copy** means a refresh failed and a previously readable copy is still within its 24-hour limit. Retry after recovery. Resolve unknown private fields before testing redaction. If a sheet is readable, the value check applies the subscriber redaction rules first. It checks input eligibility only. Confirm the actual WAR season, player match and rendered value separately. |
| Odds and MBB | These are metadata reads. Confirm a nonempty odds file and inspect both player and roster years. Missing current MBB data can fall back one season. Do not dismiss a failed read or an empty file just because a previous report exists. Verify the rendered season and denied downloads. |
| NFL props | The Pro panel reader checks Carolina at Tampa Bay (2026, game 401873094), including its normal cache. A 404 can mean the endpoint or sample is missing. Check both. An empty game, denied read, transport error and malformed result have separate labels. Check player IDs against rosters, duplicate player/stat pairs, supported stats and missing lines. **Multiple books reported** means every returned line claims at least two books. Obtain distinct book identities and timestamped closing lines from the licensed publisher before sign-off. Confirm the panel is absent for Guest and Plus and visible to eligible Pro viewers. |

Record the deployed revision, time, plan, add-ons, visible season, expected restrictions and observed statuses. Keep raw files, signed links and customer data out of evidence.

Exercise Guest, Plus, Analyst, Pro, Program and Agency on live, preview and launch settings. Check both add-ons separately and together. Verify that the account and reviewer boundaries survive a switch back to Guest. Keep all changes to accounts, invites and entitlements outside the preview. Test reviewer creation, first password change, reset, session revocation, removal and audit history only on a disposable local store unless an authorized test account is explicitly designated.

See [Recover reviewer access](reviewer-recovery.md) for expired invites, lost credentials, revocation and interrupted account changes.

Before a paid rollout, record who approved pricing, renewal terms, plan entitlements, cancellation and refunds. Use an authorized test environment to verify checkout, cancellation, revocation and protected downloads. Check teaser indexing and rollback on the chosen cache tags. Require a separate NGS rights decision even when the data check passes.

For offline and push checks, use consenting test devices on iOS and Android, confirm only public finals are cached and test expiration, duplicates and unsubscribe. Keep delivery disabled until a real final and the follow-list capacity limit have been verified.

## Review plan descriptions locally

From `astro/`, run `node scripts/plan-catalog.mjs` for a Markdown review or add `--json` for individual tier decisions. Keep the report outside public assets. The command performs no page requests, reads no customer accounts and changes no entitlements. It uses the fixed examples from `src/admin/accessPolicy.ts`, then checks narrower player and leaderboard sections and subscriber tools with their own gates.

- Check **Professional access by add-on** against the contract. Compare base access, each add-on and the combination. Neither add-on unlocks a roster or licensed PDF for an ineligible tier. A change between Program and Agency starts a separate seat even when the billing name matches. Regrant only the new contract's team and add-ons.
- Review free pregame forecasts separately from market lines and player props. Check college simulation history against the modeled Plus launch. Use a scheduled game with ratings before tip for the forecast and a populated game for the paid panels. A sampled game ID only exercises policy. NFL Next Gen Stats season and week examples both still require licensing review.
- **Public** uses the registry defaults. **Preview** permits preview flags. **Launch** simulates Plus enabled on top of preview. A launch example can still require a separate feature release.
- **Free** means a guest can open that specific item. **Plus** also includes every Pro tier. Named Pro combinations show eligible audiences and individual add-ons. A teaser is partial access. An unavailable source does not imply any entitlement.
- The current card and draft descriptions are separate. The copy check traces the last flag on each Plus example through two calls to `plusCardItems`, once with previews, once with only league namespaces. This catches missed flags despite grouped labels that stop at their first enabled flag. It cannot prove the wording is complete or correct. Review grouped wording and the full matrix before approving a change.

For a new section, add its parent example and narrow gate to `scripts/lib/plan-catalog.ts`, then check a guest and a subscriber against a populated render and a failed read. Run `npx vitest run test/planCatalog.test.ts`. Keep source rights, operational readiness and pricing decisions separate from access checks. The report covers reviewed examples, not every possible query or every statistic on a page.
