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

As a named owner, open the preview matrix and select **Check report sources**. This runs the same fixed probes as the private access-sources endpoint. Normal matrix requests skip the probes. The six labels cover the Brooklyn cap sheet, odds and both seasons of the two college report examples. A positive object size does not establish that a report renders. Verify the actual season shown, stripped fields, correct report and denied plan next. A failed read or an empty file needs investigation even if the previous season exists.

Exercise Guest, Plus, Analyst, Pro, Program and Agency on live, preview and launch settings. Check both add-ons separately and together. Verify that the account and reviewer boundaries survive a switch back to Guest. Keep all changes to accounts, invites and entitlements outside the preview. Test reviewer creation, first password change, reset, session revocation, removal and audit history only on a disposable local store unless an authorized test account is explicitly designated.

See [Recover reviewer access](reviewer-recovery.md) for expired invites, lost credentials, revocation and interrupted account changes.

Before a paid rollout, record the product and licensing decisions separately from source status. Check teaser content and indexing, prices, file permissions and rollback on the chosen cache tags. Do not infer NGS licensing from a successful request. For offline and push checks, use consenting test devices on iOS and Android, confirm only public finals are cached and test expiration, duplicates and unsubscribe. Keep delivery disabled until a real final and the follow-list capacity limit have been verified.
