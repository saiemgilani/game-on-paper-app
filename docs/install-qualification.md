# Install and notification checks

Use the deployed revision and the same Playwright and Chrome installation as
the visual checks. From `astro`, run `node scripts/check-install-shell.mjs`.
The read-only probe issues one anonymous GET per path from Node and one from
a clean Chromium profile. The browser blocks scripts, subresources and service
workers so the report describes the first response, even if an interactive
browser could subsequently clear a challenge. It does not register a worker,
create a subscription or send a notification.

Check all four manifest icons in both clients, including the 192px icon
precached alongside the offline page. Each PNG must match the checked-in
bytes. A working service worker script alone cannot prove that installation
can fetch its dependencies. A successful probe still requires physical
device checks before signoff.

## Reading the results

Each JSON line includes the path, client and result. For HTTP responses it
also includes status, media type and Cloudflare Ray ID when present. Retain
the timestamp and Ray ID with the operator report. Exit 0 requires every check
to match. A missing browser prevents a valid comparison.

The final summary on stderr groups the same checks by path. Keep stdout as
JSON Lines for the individual request times and Ray IDs. `challengedBoth`
calls for comparing the two events with the edge owner. For `challengedOne`,
use the other client as a control. Check `content` and `incomplete` independently.
A blocked client can coincide with a different failure in the other client.
A missing summary, a duplicate or absent client, or a network error leaves the
comparison incomplete. Never infer that an observed challenge also blocks
ordinary users. Record the [owner review](production-evidence.md#owner-review)
separately.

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
- **Policy drift.** A verified file or page must serve the same anonymous
  Content Security Policy header and value as the wildcard rule in the deployed
  revision's `public/_headers`. Missing headers, a changed policy or simultaneous
  enforcement and report-only headers fail the check. Compare `policyDrift`
  with the deployed revision and edge rules before device testing. The probe
  omits raw policy values and skips policy comparisons on challenges. A match
  cannot establish report delivery or authorize enforcement.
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

## Recovery and browser evidence

The API host owner can run `bash scripts/api-host/gop-api-smoke.sh --recovery` from the reviewed checkout after maintenance. This needs Python 3. The normal deploy check can skip the processor during an ESPN outage. Recovery instead exits 2 on a skip and 1 on a failed check. Keep the hold in both cases. Check the reported full SDK SHA against the intended release, confirm the uncached local heavy-pool process request returned the requested final, and verify the public game, external health and private alert delivery separately before recording the all-clear. Matching pools alone cannot establish the intended release. Supply the approved full lowercase SDK commit as a second argument to enforce it, for example `bash scripts/api-host/gop-api-smoke.sh --recovery "$EXPECTED_SDK_SHA"`. Both pools must return that commit. Record the slot, deployment, SDK, time and alert acknowledgement with the maintenance owner.

Recovery checks both pools and verifies the serving slot again before
requesting a final. A failed health or SDK check or a changed slot stops
the run before processing can append diagnostics. Resolve that failure
before retrying. The slot is checked again after processing.

Compare the last play's home and away scores with
the completed competition. The recovery check requires both sides and
matches by designation even if ESPN changes their order. If a scoring
correction or a missing terminal play causes a mismatch, keep the hold
and reconcile the two feeds before repeating the check.

For each verified shell response, `csp` reports header presence and whether either policy names the app report path. Null means there was no verified app response. Check the reporting sink and seven days of violations separately, including checkout returns, previews and charts. These observations authorize no policy changes. Repeat install, offline navigation, opt-in, single delivery, deep link, revocation and silence checks on real devices with the owner.

## Account and device checks

Run `npx vitest run followAlertsClient followAlerts.routes accountData` from
`astro` before a device trial. The tests use local account and browser doubles.
They never register a real device or send a notification.

- Delay the browser lookup past three seconds. Account choices should still
  load. The device control should reflect the saved endpoint once it arrives.
- If Plus access ends during an edit, clear the visible choices, lock the
  controls and discard queued changes. Reload after signing in again.
- Switch between two active Plus accounts during a busy retry. Each control
  keeps an opaque revision from its initial read in memory. A mismatched
  revision must return 412 before any edit, clear the choices and discard
  the queue. Reload to start a new edit. Keep revisions out of logs.
- During a mixed rollout, a stale tab without a revision gets 412. Check
  the reverse direction too. New tabs send edits inside an `edit` field,
  so a rolled-back server finds no top-level action and refuses the write.
- When the browser still returns a saved subscription, confirm it can be
  removed from the account even after notification permission is denied or
  signing keys are unavailable. Removal must not request new permission.
- If the browser has already discarded the endpoint, this control cannot
  identify it. Check the account-side revocation and delivery logs with
  the owner. Do not collect a raw push endpoint or subscription keys.

A device removed from follow alerts can still have a separate single-game
subscription. Test both controls separately and confirm the expected silence
after revocation before signing off on delivery.

## Checking a saved game

Use a clean browser profile and load the same final again after the Worker
takes control. When the server marks the page as a final, verify that the
saved response is HTML for that exact game. Disconnect and reopen it. An
unmarked game in a clean profile should show the offline page. Redirects and
private responses must never replace a previously saved final.

For a device trial, check notification clicks with both an open tab and a
closed tab. Verify a valid game or follow link and the home fallback for a
private destination. Keep live delivery and CSP enforcement with their owners.
