# Recover reviewer access

Use this procedure only for a verified reviewer and with authorization from the account owner. A reviewer can grant paid access. Verify identity through a known private channel before resetting credentials or sharing an invite. Never ask for the old password.

## Verify the sign-in handoff

When the **Route access** preview is available, a named owner can open `/admin/access?admin_view=preview&handoff=check#handoff`. The check reports whether the Basic authentication pair is present and warns if its password also signs sessions. It never tests a credential or contacts an automation client. If the preview dashboard warns that the shared login is active, pause the handoff and have the deployment owner verify the named account settings first.

Keep the rotation date, responsible owner and client verification in private operational records. The service password also signs preview cookies and links. Confirm each automation client still works through its normal run and account for the effect of rotation on existing previews. A configured pair alone cannot establish that the credentials were rotated or that a reviewer can recover access. Use the verification steps below for the reviewer.

## Identify the account

Sign in directly as a named owner at `/admin`. Do not use a shared login, a simulated entitlement, a preview of another user or a magic link to make account changes. Check the account source and the exact username before proceeding.

- For a reviewer created in **Accounts**, use the owner controls below. The `admin-accounts` flag determines whether the tab is available. Keep the flag state unchanged.
- For a reviewer managed in `ADMIN_ACCOUNTS`, use the original provisioning machine and the [owner setup procedure](../README.md#admin-accounts). The secret takes precedence over a same-name KV entry. Creating a second account cannot recover the first.
- If no named owner can sign in, stop and escalate to the authorized owner of the Worker and account inventory. Preserve the original machine’s local account records. A missing local inventory, unexpected owner or conflicting username requires investigation before any upload. Never rebuild the whole list or switch to a shared password to recover a reviewer.

## Accounts tab

1. For a lost session on an otherwise trusted account, choose **End sessions**. The reviewer can sign in again with their existing password. For a lost password, expired invite or suspected exposure, use **Reset password**. A reset invalidates the earlier credentials and sessions.
2. Send the one-time display of the new invite privately to the verified recipient. Keep it out of issue trackers, screenshots, logs and shared files. If the invite is lost, exposed or older than 14 days, repeat the reset. Do not attempt to recover a stored password.
3. Have the reviewer sign in using a fresh browser session and choose their own password at `/admin/password`. Confirm they can return to `/admin`, sign out and sign in again. Verify the old session no longer opens an authenticated page.
4. Check **Account changes** and **Audit** for the expected action, actor, username and time. If the old session still works or the audit does not match, stop and alert the owner. For offboarding, use **Remove** and verify both the session and sign-in are denied.

## Secret-managed reviewer

With explicit approval, use `pwsh astro/scripts/admin-accounts.ps1 -ResetPassword <username>` from the original provisioning machine. Use `-Remove <username>` for offboarding. These commands update shared state. Verify the intended Worker, account and reviewer inventory first.

If interrupted, follow the [provisioning instructions](../README.md#admin-accounts) and rerun the script without arguments on that machine to resume pending saves and revocations. Do not distribute an invite until the script has completed successfully. Deliver the generated invite privately and delete the delivered invite file from local app data. Preserve the separate account inventory. Verify the new sign-in and rejection of the old session. The UI reviewer’s mandatory password-change step and invite expiry apply to Accounts-tab reviewers.

## Rehearsal

Use a disposable local store and a temporary reviewer, with no production bindings. Exercise initial sign-in, mandatory password change, reset, old session rejection, reauthentication, revocation, removal and the corresponding audit records. Record only the actions, time and outcomes. Never replay credentials or copy a production account into the test.