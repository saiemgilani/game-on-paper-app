# Install and notification checks

Use the deployed revision and the same Playwright and Chrome installation as
the visual checks. From `astro`, run `node scripts/check-install-shell.mjs`.
The read-only probe issues one anonymous GET per path from Node and one from
a clean Chromium profile. The browser blocks scripts, subresources and service
workers so the report describes the first response, even if an interactive
browser could subsequently clear a challenge. It does not register a worker,
create a subscription or send a notification.

## Reading the results

Each JSON line includes the path, client and result. For HTTP responses it
also includes status, media type and Cloudflare Ray ID when present. Retain
the timestamp and Ray ID with the operator report. Exit 0 requires every check
to match. A missing browser prevents a valid comparison.

- **Challenge.** Check the Ray ID against Cloudflare events. Repeat the
  navigation on a normal connection and both physical devices. A challenge
  encountered only by automation is still an unverified browser check.
- **Unavailable or missing.** Check the status, route and active deployment.
  A network error has no status. The probe expects the canonical `/offline`,
  avoiding the redirect from `/offline.html`.
- **Wrong type, mismatch or missing root.** Verify the deployed manifest,
  worker and offline page against this revision, accounting for line endings.
  Inspect unexpected injected markup separately. Both leagues' small charts
  (`/charts/league`) and National Trends (`/charts/trends`) must contain
  their own page marker.
- **Wrong canonical.** Each chart must declare exactly one canonical link
  matching the requested path and league. A matching heading alone cannot
  distinguish the NFL and college pages. These checks do not measure hydration
  or speed.

## Device acceptance

For each platform record the tested revision, device, browser, exact OS,
time, public game ID and pass or failure for each step. Use a non-admin
account and an opted-in test recipient. Keep endpoints and secrets out of the
report. Preserve current rollout settings until the owner approves a test.

| Check | Android Chrome | iOS 16.4+ Home Screen |
| --- | --- | --- |
| Install and reopen with the expected icon and start URL | Pending | Pending |
| Read a previously opened settled final offline and verify both scores | Pending | Pending |
| An uncached page shows the offline message and recovers on reconnect | Pending | Pending |
| Deny notifications and confirm no follow, then grant in a fresh test | Pending | Pending |
| Follow one game and receive exactly one alert after repeated final polls | Pending | Pending |
| Open the alert and verify the league and game ID | Pending | Pending |
| Unsubscribe, revoke permission and confirm silence | Pending | Pending |

Never infer device acceptance from a desktop browser or a green shell check.
Before scaling delivery, confirm the subscription scan covers followers above
the current 5,000-subscription limit and exercise duplicate delivery controls.
