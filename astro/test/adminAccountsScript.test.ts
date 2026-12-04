import { spawnSync } from 'node:child_process';
import { mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// scripts/admin-accounts.ps1 saves everything a retry needs before it uploads, with the reviewer
// list written last as the commit point. These runs interrupt each write in turn (through
// test/helpers/adminAccountsHarness.ps1, which lifts the script's own functions; no Cloudflare
// call) and check what a re-run finds. They need PowerShell 7 (`pwsh`), which GitHub's runners have.
const hasPwsh = spawnSync('pwsh', ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], { encoding: 'utf8' }).status === 0;
const HARNESS = join(__dirname, 'helpers', 'adminAccountsHarness.ps1');
const OLD = 'oldpassword-aaaa1';
const NEW = 'newpassword-bbbb2';

type State = {
    interrupted: string | null; storeUsers: string[]; storeHash: string | null; revokeFile: string | null;
    revoke: string[]; invites: string[]; invitePassword: string | null; waiting: string[];
};
let dir = '';
function run(phase: string, stopAt = '', revokeFile = ''): State {
    const args = ['-NoProfile', '-File', HARNESS, '-Dir', dir, '-Phase', phase, '-OldPassword', OLD, '-NewPassword', revokeFile || NEW];
    if (stopAt) args.push('-StopAt', stopAt);
    const r = spawnSync('pwsh', args, { encoding: 'utf8', timeout: 60_000 });
    if (r.status !== 0) throw new Error(`harness ${phase} failed: ${r.stderr}`);
    return JSON.parse(r.stdout.trim().split('\n').at(-1)!) as State;
}

describe.skipIf(!hasPwsh)('admin-accounts.ps1: an interrupted save', { timeout: 120_000 }, () => {
    let seeded: State;
    beforeEach(() => {
        dir = mkdtempSync(join(tmpdir(), 'gop-admin-test-'));
        seeded = run('seed');
    });
    afterEach(() => rmSync(dir, { recursive: true, force: true }));

    it('a finished save holds the new hash, the session revocation and a live invite', () => {
        const s = run('save');
        expect(s.interrupted).toBeNull();
        expect(s.storeHash).not.toBe(seeded.storeHash);
        expect(s.revoke).toEqual(['jack']);
        expect(s.revokeFile).toBe('["jack"]');
        expect(s.invites).toEqual(['jack.txt']);
        expect(s.invitePassword).toBe(NEW);
        // a re-run with no arguments signs in and reopens an invite still in the folder
        const again = run('resume');
        expect(again.invites).toEqual(['jack.txt']);
        expect(again.waiting).toEqual(['jack']);
    });

    it.each(['jack.txt.pending', 'pending-revoke.json', 'owner.json', 'reviewers.json'])(
        'stopped before writing %s: the old list stays and a re-run drops the invite', (stopAt) => {
            const s = run('save', stopAt);
            expect(s.interrupted).toContain(stopAt);
            expect(s.storeHash).toBe(seeded.storeHash);          // nothing a retry would upload changed
            expect(s.invites).not.toContain('jack.txt');           // no live invite for an unsaved password
            const after = run('resume');
            expect(after.invites).toEqual([]);                     // the pending one never matched the list
            expect(after.storeHash).toBe(seeded.storeHash);
        });

    it('the session revocation is saved before the new hash', () => {
        // stopped at the commit point: the revocation is already recorded, so the retry that
        // uploads ends jack's old sessions even though this run never got to
        expect(run('save', 'reviewers.json').revoke).toEqual(['jack']);
    });

    it('stopped after the list but before the invite went live: a re-run keeps the invite', () => {
        run('save');
        renameSync(join(dir, 'invites', 'jack.txt'), join(dir, 'invites', 'jack.txt.pending'));
        const s = run('resume');
        expect(s.invites).toEqual(['jack.txt']);
        expect(s.invitePassword).toBe(NEW);
    });

    it('a failed password check keeps the invite and stops; a working re-run recovers it', () => {
        run('save');
        renameSync(join(dir, 'invites', 'jack.txt'), join(dir, 'invites', 'jack.txt.pending'));
        const failed = run('resume', 'node');
        expect(failed.interrupted).toContain('could not check');
        expect(failed.invites).toEqual(['jack.txt.pending']);
        const s = run('resume');
        expect(s.interrupted).toBeNull();
        expect(s.invites).toEqual(['jack.txt']);
        expect(s.invitePassword).toBe(NEW);
    });

    it('an invite whose password was since replaced is deleted, not reopened', () => {
        run('save');
        run('seed');   // the saved list now holds a different password for jack
        const s = run('resume');
        expect(s.invites).toEqual([]);
        expect(s.waiting).toEqual([]);
    });

    it.each([
        ['[["jack","akshay"]]', ['jack', 'akshay']],
        ['[[]]', []],
        ['["jack"]', ['jack']],
        ['[""]', []],
    ])('reads the revocation list %s (including the nested form earlier versions wrote)', (file, users) => {
        expect(run('legacy', '', file).revoke).toEqual(users);
    });
});
